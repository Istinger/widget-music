//! Descargas en segundo plano con progreso consultable.
//!
//! `POST /api/jobs` crea un trabajo; el cliente consulta `GET /api/jobs/{id}` para ver el avance,
//! recoge el archivo con `GET /api/jobs/{id}/file` y lo libera con `DELETE /api/jobs/{id}`.

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde::Serialize;
use tempfile::TempDir;
use tokio::{sync::Semaphore, task::AbortHandle};

use crate::ytdlp::{self, Progress};

const MAX_JOBS: usize = 20;

/// YouTube pide "confirma que no eres un bot" si la misma sesión (cookies) descarga dos cosas a
/// la vez. Por eso las descargas de YouTube van de una en una; SoundCloud no tiene ese límite.
static YT_TURN: Semaphore = Semaphore::const_new(1);

fn is_youtube(url: &str) -> bool {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|h| h == "youtu.be" || h == "youtube.com" || h.ends_with(".youtube.com"))
}
const JOB_TTL: Duration = Duration::from_secs(15 * 60);

#[derive(Clone, Serialize)]
pub struct Status {
    /// queued | downloading | converting | ready | error
    pub state: &'static str,
    pub done: u64,
    pub total: Option<u64>,
    /// Avance de la descarga en el servidor, 0–100 (nunca retrocede).
    pub percent: f32,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub size: Option<u64>,
    pub error: Option<String>,
}

struct Job {
    status: Status,
    file: Option<PathBuf>,
    _dir: Option<TempDir>,
    created: Instant,
    task: Option<AbortHandle>,
}

impl Drop for Job {
    fn drop(&mut self) {
        if let Some(t) = &self.task {
            t.abort();
        }
    }
}

pub struct ReadyFile {
    pub path: PathBuf,
    pub title: String,
    pub artist: Option<String>,
}

#[derive(Default)]
pub struct Jobs {
    map: Mutex<HashMap<String, Job>>,
}

impl Jobs {
    pub fn start(
        self: &Arc<Self>,
        url: String,
        limit: Arc<Semaphore>,
    ) -> Result<String, &'static str> {
        let id = uuid::Uuid::new_v4().simple().to_string();
        {
            let mut map = self.map.lock().unwrap();
            map.retain(|_, j| j.created.elapsed() < JOB_TTL);
            if map.len() >= MAX_JOBS {
                return Err("demasiadas descargas pendientes, espera un momento");
            }
            map.insert(
                id.clone(),
                Job {
                    status: Status {
                        state: "queued",
                        done: 0,
                        total: None,
                        percent: 0.0,
                        title: None,
                        artist: None,
                        album: None,
                        size: None,
                        error: None,
                    },
                    file: None,
                    _dir: None,
                    created: Instant::now(),
                    task: None,
                },
            );
        }

        let jobs = self.clone();
        let job_id = id.clone();
        let handle = tokio::spawn(async move {
            // Primero el turno de YouTube y después el cupo general, para que una canción que
            // espera turno no le quite el cupo a una de SoundCloud.
            let _turn = if is_youtube(&url) {
                YT_TURN.acquire().await.ok()
            } else {
                None
            };
            let _permit = limit.acquire_owned().await;
            let dir = match tempfile::tempdir() {
                Ok(d) => d,
                Err(e) => return jobs.fail(&job_id, e.to_string()),
            };
            jobs.update(&job_id, |s| s.state = "downloading");
            let on_progress = |p: Progress| {
                jobs.update(&job_id, |s| match p {
                    Progress::Downloading { done, total } => {
                        s.done = done;
                        s.total = total;
                        if let Some(t) = total {
                            let pct = (done as f32 / t as f32 * 100.0).min(100.0);
                            s.percent = s.percent.max(pct);
                        }
                    }
                    Progress::Converting => {
                        s.state = "converting";
                        s.percent = 100.0;
                    }
                })
            };
            let mut result = ytdlp::download(&url, dir.path(), &on_progress, true).await;
            // Si YouTube pide "confirma que no eres un bot": cuando hay cookies suele ser porque
            // YouTube las invalidó (las rota), así que se prueba al momento sin ellas; si no hay
            // cookies, se espera un poco y se reintenta una vez.
            if result.as_ref().err().is_some_and(ytdlp::is_bot_check) {
                let cookies = ytdlp::has_cookies();
                if cookies {
                    eprintln!("YouTube rechazó las cookies: reintento sin cookies");
                } else {
                    tokio::time::sleep(Duration::from_secs(8)).await;
                }
                result = ytdlp::download(&url, dir.path(), &on_progress, !cookies).await;
            }
            match result {
                Ok(d) => {
                    let mut map = jobs.map.lock().unwrap();
                    if let Some(j) = map.get_mut(&job_id) {
                        j.status.state = "ready";
                        j.status.percent = 100.0;
                        j.status.title = Some(d.title);
                        j.status.artist = d.artist;
                        j.status.album = d.album;
                        j.status.size = Some(d.size);
                        j.file = Some(d.path);
                        j._dir = Some(dir);
                    }
                }
                Err(ytdlp::Error::BadInput(m)) => jobs.fail(&job_id, m.into()),
                Err(ytdlp::Error::Failed(m)) => jobs.fail(&job_id, m),
            }
            // Una pausa breve entre canciones de YouTube: muchas seguidas sin respiro hacen que
            // pida la verificación anti-bots.
            drop(_permit);
            if _turn.is_some() {
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
        });

        if let Some(j) = self.map.lock().unwrap().get_mut(&id) {
            j.task = Some(handle.abort_handle());
        }
        Ok(id)
    }

    fn update(&self, id: &str, f: impl FnOnce(&mut Status)) {
        if let Some(j) = self.map.lock().unwrap().get_mut(id) {
            f(&mut j.status);
        }
    }

    fn fail(&self, id: &str, msg: String) {
        self.update(id, |s| {
            s.state = "error";
            s.error = Some(msg);
        });
    }

    pub fn status(&self, id: &str) -> Option<Status> {
        self.map.lock().unwrap().get(id).map(|j| j.status.clone())
    }

    pub fn ready_file(&self, id: &str) -> Option<ReadyFile> {
        let map = self.map.lock().unwrap();
        let j = map.get(id)?;
        Some(ReadyFile {
            path: j.file.clone()?,
            title: j.status.title.clone().unwrap_or_default(),
            artist: j.status.artist.clone(),
        })
    }

    /// Cancela si sigue en curso y borra los archivos temporales.
    pub fn remove(&self, id: &str) -> bool {
        self.map.lock().unwrap().remove(id).is_some()
    }
}

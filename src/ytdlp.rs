use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};

const ALLOWED_HOSTS: &[&str] = &["youtube.com", "youtu.be", "soundcloud.com"];
const SEARCH_TIMEOUT: Duration = Duration::from_secs(45);
pub const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_QUERY_LEN: usize = 200;
const BOT_CHECK_MSG: &str = "YouTube pidió verificación anti-bots para este video. Configura cookies (WM_COOKIES, ver README) o prueba otro resultado.";

#[derive(Debug)]
pub enum Error {
    BadInput(&'static str),
    Failed(String),
}

#[derive(Serialize)]
pub struct SearchResult {
    pub title: String,
    pub artist: Option<String>,
    pub duration: Option<f64>,
    pub thumbnail: Option<String>,
    pub url: String,
}

pub struct Download {
    pub path: PathBuf,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub size: u64,
}

/// Avance que yt-dlp va informando durante una descarga.
pub enum Progress {
    Downloading { done: u64, total: Option<u64> },
    Converting,
}

/// Solo http(s) a YouTube / YT Music / SoundCloud (y sus subdominios).
pub fn validate_url(raw: &str) -> Result<String, Error> {
    let url = url::Url::parse(raw.trim()).map_err(|_| Error::BadInput("URL inválida"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(Error::BadInput("solo se permiten URLs http(s)"));
    }
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    let allowed = ALLOWED_HOSTS
        .iter()
        .any(|h| host == *h || host.ends_with(&format!(".{h}")));
    if !allowed {
        return Err(Error::BadInput(
            "solo se permiten enlaces de YouTube o SoundCloud",
        ));
    }
    Ok(url.to_string())
}

fn spawn(args: &[&str]) -> Result<tokio::process::Child, Error> {
    Command::new("yt-dlp")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| Error::Failed(format!("no se pudo ejecutar yt-dlp: {e}")))
}

/// ¿Falló porque YouTube pidió "confirma que no eres un bot"?
pub fn is_bot_check(e: &Error) -> bool {
    matches!(e, Error::Failed(m) if m == BOT_CHECK_MSG)
}

/// ¿Hay archivo de cookies configurado?
pub fn has_cookies() -> bool {
    std::env::var("WM_COOKIES").is_ok_and(|p| !p.is_empty() && Path::new(&p).exists())
}

fn failure(stderr: &str) -> Error {
    eprintln!("yt-dlp falló: {stderr}");
    if stderr.contains("confirm you") && stderr.contains("not a bot") {
        return Error::Failed(BOT_CHECK_MSG.into());
    }
    let last = stderr
        .lines()
        .rev()
        .find(|l| !l.trim().is_empty() && !l.starts_with("WMPP"))
        .unwrap_or("error desconocido");
    Error::Failed(last.chars().take(300).collect())
}

#[derive(Deserialize)]
struct Playlist {
    title: Option<String>,
    webpage_url: Option<String>,
    #[serde(default)]
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    title: Option<String>,
    url: Option<String>,
    webpage_url: Option<String>,
    uploader: Option<String>,
    channel: Option<String>,
    duration: Option<f64>,
    #[serde(default)]
    thumbnails: Vec<Thumb>,
    thumbnail: Option<String>,
}

#[derive(Deserialize)]
struct Thumb {
    url: String,
}

pub async fn search(query: &str, source: &str) -> Result<Vec<SearchResult>, Error> {
    let query = query.trim();
    if query.is_empty() || query.len() > MAX_QUERY_LEN {
        return Err(Error::BadInput("búsqueda vacía o demasiado larga"));
    }
    let prefix = match source {
        "sc" => "scsearch10",
        _ => "ytsearch10",
    };
    let target = format!("{prefix}:{query}");
    let list = flat(&target, None).await?;
    Ok(list
        .entries
        .into_iter()
        .filter_map(Entry::into_result)
        .collect())
}

/// Lista plana de yt-dlp (`--flat-playlist -J`): búsquedas, álbumes, listas.
async fn flat(target: &str, items: Option<&str>) -> Result<Playlist, Error> {
    let mut args = vec!["--flat-playlist", "-J", "--no-warnings", "--ignore-config"];
    if let Some(range) = items {
        args.extend(["-I", range]);
    }
    args.extend(["--", target]);
    let out = tokio::time::timeout(SEARCH_TIMEOUT, spawn(&args)?.wait_with_output())
        .await
        .map_err(|_| Error::Failed("yt-dlp tardó demasiado".into()))?
        .map_err(|e| Error::Failed(e.to_string()))?;
    if !out.status.success() {
        return Err(failure(&String::from_utf8_lossy(&out.stderr)));
    }
    serde_json::from_slice(&out.stdout)
        .map_err(|e| Error::Failed(format!("respuesta inesperada: {e}")))
}

impl Entry {
    fn into_result(self) -> Option<SearchResult> {
        let url = self.webpage_url.or(self.url)?;
        Some(SearchResult {
            title: self.title.unwrap_or_else(|| url.clone()),
            artist: self.uploader.or(self.channel),
            duration: self.duration,
            thumbnail: self
                .thumbnails
                .into_iter()
                .last()
                .map(|t| t.url)
                .or(self.thumbnail)
                .map(small_artwork),
            url,
        })
    }
}

#[derive(Serialize)]
pub struct Album {
    pub title: String,
    /// "Álbum", "EP" o "Sencillo".
    pub kind: &'static str,
    pub artist: Option<String>,
    pub thumbnail: Option<String>,
    pub url: String,
    pub tracks: Vec<SearchResult>,
}

const MAX_ALBUMS: usize = 8;

/// Álbumes oficiales de YouTube Music que coinciden con la búsqueda, con sus canciones.
/// Es solo una búsqueda: no hay recomendaciones ni historial.
pub async fn albums(query: &str) -> Result<Vec<Album>, Error> {
    let query = query.trim();
    if query.is_empty() || query.len() > MAX_QUERY_LEN {
        return Err(Error::BadInput("búsqueda vacía o demasiado larga"));
    }
    let target = format!(
        "https://music.youtube.com/search?q={}#albums",
        urlencoding::encode(query)
    );
    let found = flat(&target, Some(&format!("1:{MAX_ALBUMS}"))).await?;
    let ids: Vec<String> = found
        .entries
        .into_iter()
        .filter_map(|e| e.url.or(e.webpage_url))
        .filter(|u| u.starts_with("https://music.youtube.com/browse/MPREb_"))
        .collect();

    // Se abren los álbumes en paralelo (son rápidos) y se respeta el orden de la búsqueda.
    let mut set = tokio::task::JoinSet::new();
    for (i, url) in ids.into_iter().enumerate() {
        set.spawn(async move { (i, flat(&url, None).await) });
    }
    let mut out: Vec<(usize, Album)> = Vec::new();
    while let Some(res) = set.join_next().await {
        let Ok((i, Ok(list))) = res else { continue };
        if let Some(album) = list.into_album() {
            out.push((i, album));
        }
    }
    out.sort_by_key(|(i, _)| *i);
    Ok(out.into_iter().map(|(_, a)| a).collect())
}

impl Playlist {
    fn into_album(self) -> Option<Album> {
        let raw = self.title?;
        let (kind, title) = match raw.split_once(" - ") {
            Some(("Album", t)) => ("Álbum", t),
            Some(("EP", t)) => ("EP", t),
            Some(("Single", t)) => ("Sencillo", t),
            _ => ("Álbum", raw.as_str()),
        };
        let mut tracks: Vec<SearchResult> = self
            .entries
            .into_iter()
            .filter_map(Entry::into_result)
            .collect();
        if tracks.is_empty() {
            return None;
        }
        // La miniatura de cada pista es la portada del álbum: enlace estable, sin firma que caduque.
        for t in &mut tracks {
            t.thumbnail = video_thumb(&t.url).or(t.thumbnail.take());
        }
        // Artista: el canal que más se repite, sin el sufijo " - Topic" ni el genérico "Release - Topic".
        let mut counts: Vec<(String, usize)> = Vec::new();
        for a in tracks.iter().filter_map(|t| t.artist.as_deref()) {
            if a == "Release - Topic" {
                continue;
            }
            let a = a.strip_suffix(" - Topic").unwrap_or(a).to_string();
            match counts.iter_mut().find(|(n, _)| *n == a) {
                Some((_, c)) => *c += 1,
                None => counts.push((a, 1)),
            }
        }
        let artist = counts.into_iter().max_by_key(|(_, c)| *c).map(|(a, _)| a);
        for t in &mut tracks {
            t.artist = match t.artist.take() {
                Some(a) if a == "Release - Topic" => artist.clone(),
                Some(a) => Some(a.strip_suffix(" - Topic").map(str::to_string).unwrap_or(a)),
                None => artist.clone(),
            };
        }
        let kind = if tracks.len() == 1 { "Sencillo" } else { kind };
        Some(Album {
            title: title.to_string(),
            kind,
            artist,
            thumbnail: tracks[0].thumbnail.clone(),
            url: self.webpage_url?,
            tracks,
        })
    }
}

/// `https://i.ytimg.com/vi/<id>/hqdefault.jpg` para un enlace de YouTube / YT Music.
fn video_thumb(url: &str) -> Option<String> {
    let id = url::Url::parse(url)
        .ok()?
        .query_pairs()
        .find(|(k, _)| k == "v")?
        .1
        .into_owned();
    // "#sq" marca la portada cuadrada dentro de la miniatura 4:3 (la web recorta las franjas).
    Some(format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg#sq"))
}

#[derive(Deserialize)]
struct Meta {
    title: Option<String>,
    artist: Option<String>,
    uploader: Option<String>,
    album: Option<String>,
}

/// Parsea `WMP <descargado> <total> <estimado>` (los valores pueden ser "NA").
fn parse_progress(line: &str) -> Option<Progress> {
    let mut it = line.strip_prefix("WMP ")?.split_whitespace();
    let num = |s: Option<&str>| s.and_then(|v| v.parse::<f64>().ok()).map(|v| v as u64);
    let done = num(it.next())?;
    let total = num(it.next()).or(num(it.next())).filter(|t| *t > 0);
    Some(Progress::Downloading { done, total })
}

/// Descarga el audio como .m4a dentro de `dir`, informando el avance con `on_progress`.
pub async fn download(
    raw_url: &str,
    dir: &Path,
    on_progress: impl Fn(Progress),
    use_cookies: bool,
) -> Result<Download, Error> {
    let url = validate_url(raw_url)?;
    let dir_str = dir.to_string_lossy().to_string();

    // Cookies opcionales (archivo Netscape). yt-dlp reescribe el archivo, así que se usa una copia
    // temporal y el original puede montarse en solo lectura.
    let mut cookie_args: Vec<String> = Vec::new();
    if use_cookies
        && let Ok(src) = std::env::var("WM_COOKIES")
        && !src.is_empty()
        && tokio::fs::try_exists(&src).await.unwrap_or(false)
    {
        let copy = dir.join("cookies.txt");
        tokio::fs::copy(&src, &copy)
            .await
            .map_err(|e| Error::Failed(format!("cookies: {e}")))?;
        cookie_args = vec!["--cookies".into(), copy.to_string_lossy().into_owned()];
    }

    let mut args: Vec<&str> = cookie_args.iter().map(String::as_str).collect();
    args.extend_from_slice(&[
        "--ignore-config",
        "--no-playlist",
        "--no-warnings",
        "-f",
        "bestaudio[ext=m4a]/bestaudio",
        "-x",
        "--audio-format",
        "m4a",
        "--embed-metadata",
        "--max-filesize",
        "200M",
        "-P",
        &dir_str,
        "-o",
        "%(id)s.%(ext)s",
        "--newline",
        "--progress",
        "--progress-template",
        "download:WMP %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s",
        "--progress-template",
        "postprocess:WMPP %(progress.status)s",
        "--print",
        "after_move:%(.{title,artist,uploader,album})j",
        "--",
        &url,
    ]);

    let mut child = spawn(&args)?;
    let mut stdout = BufReader::new(child.stdout.take().expect("stdout")).lines();
    let mut stderr = BufReader::new(child.stderr.take().expect("stderr")).lines();

    let work = async {
        let mut meta: Option<Meta> = None;
        let mut err_text = String::new();
        let (mut out_open, mut err_open) = (true, true);
        while out_open || err_open {
            tokio::select! {
                line = stdout.next_line(), if out_open => match line {
                    Ok(Some(l)) => {
                        if let Some(p) = parse_progress(&l) {
                            on_progress(p);
                        } else if let Ok(m) = serde_json::from_str::<Meta>(&l) {
                            meta = Some(m);
                        }
                    }
                    _ => out_open = false,
                },
                line = stderr.next_line(), if err_open => match line {
                    Ok(Some(l)) => {
                        if l.starts_with("WMPP started") {
                            on_progress(Progress::Converting);
                        } else if !l.starts_with("WMPP") {
                            err_text.push_str(&l);
                            err_text.push('\n');
                        }
                    }
                    _ => err_open = false,
                },
            }
        }
        let status = child
            .wait()
            .await
            .map_err(|e| Error::Failed(e.to_string()))?;
        if !status.success() {
            return Err(failure(&err_text));
        }
        Ok(meta)
    };

    let meta = tokio::time::timeout(DOWNLOAD_TIMEOUT, work)
        .await
        .map_err(|_| Error::Failed("yt-dlp tardó demasiado".into()))??;

    let path = find_m4a(dir.to_path_buf()).await.ok_or_else(|| {
        Error::Failed("yt-dlp no produjo un .m4a (¿está ffmpeg instalado?)".into())
    })?;
    let size = tokio::fs::metadata(&path)
        .await
        .map_err(|e| Error::Failed(e.to_string()))?
        .len();

    let (title, artist, album) = match meta {
        Some(m) => (
            m.title.unwrap_or_else(|| "Sin título".into()),
            m.artist.or(m.uploader),
            m.album.filter(|a| !a.trim().is_empty()),
        ),
        None => ("Sin título".into(), None, None),
    };
    Ok(Download {
        path,
        title,
        artist,
        album,
        size,
    })
}

async fn find_m4a(dir: PathBuf) -> Option<PathBuf> {
    let mut rd = tokio::fs::read_dir(dir).await.ok()?;
    while let Ok(Some(entry)) = rd.next_entry().await {
        let p = entry.path();
        if p.extension().is_some_and(|e| e == "m4a") {
            return Some(p);
        }
    }
    None
}

/// SoundCloud da la portada "original" (hasta ~7 MB). Para la lista basta la de 500 px (~30 KB).
fn small_artwork(url: String) -> String {
    if url.contains(".sndcdn.com/") {
        url.replacen("-original.", "-t500x500.", 1)
    } else {
        url
    }
}

#[cfg(test)]
mod tests {
    use super::{Progress, parse_progress, validate_url, video_thumb};

    #[test]
    fn album_track_thumbnail_is_stable() {
        assert_eq!(
            video_thumb("https://music.youtube.com/watch?v=yPFZu_-PbyM").as_deref(),
            Some("https://i.ytimg.com/vi/yPFZu_-PbyM/hqdefault.jpg#sq")
        );
        assert_eq!(video_thumb("https://soundcloud.com/a/b"), None);
    }

    #[test]
    fn allows_known_hosts() {
        for u in [
            "https://www.youtube.com/watch?v=abc",
            "https://youtu.be/abc",
            "https://music.youtube.com/watch?v=abc",
            "https://soundcloud.com/a/b",
            "https://on.soundcloud.com/xyz",
        ] {
            assert!(validate_url(u).is_ok(), "{u}");
        }
    }

    #[test]
    fn rejects_others() {
        for u in [
            "file:///etc/passwd",
            "https://evil.com/youtube.com",
            "https://youtube.com.evil.com/x",
            "https://notyoutube.com/x",
            "--exec rm",
            "ftp://youtube.com/x",
        ] {
            assert!(validate_url(u).is_err(), "{u}");
        }
    }

    #[test]
    fn shrinks_soundcloud_artwork() {
        assert_eq!(
            super::small_artwork("https://i1.sndcdn.com/artworks-abc-0-original.jpg".into()),
            "https://i1.sndcdn.com/artworks-abc-0-t500x500.jpg"
        );
        let yt = "https://i.ytimg.com/vi/x/hq720.jpg".to_string();
        assert_eq!(super::small_artwork(yt.clone()), yt);
    }

    #[test]
    fn parses_progress_lines() {
        let p = |l| match parse_progress(l) {
            Some(Progress::Downloading { done, total }) => Some((done, total)),
            _ => None,
        };
        assert_eq!(p("WMP 761 NA 12937.0"), Some((761, Some(12937))));
        assert_eq!(p("WMP 3290678 3290678 NA"), Some((3290678, Some(3290678))));
        assert_eq!(p("WMP 10 NA NA"), Some((10, None)));
        assert_eq!(p("{\"title\": \"x\"}"), None);
    }
}

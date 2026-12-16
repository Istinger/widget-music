use std::{path::PathBuf, process::Stdio, time::Duration};

use serde::{Deserialize, Serialize};
use tokio::process::Command;

const ALLOWED_HOSTS: &[&str] = &["youtube.com", "youtu.be", "soundcloud.com"];
const SEARCH_TIMEOUT: Duration = Duration::from_secs(45);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_QUERY_LEN: usize = 200;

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
    pub data: Vec<u8>,
    pub title: String,
    pub artist: Option<String>,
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

async fn run(args: &[&str], timeout: Duration) -> Result<Vec<u8>, Error> {
    let child = Command::new("yt-dlp")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| Error::Failed(format!("no se pudo ejecutar yt-dlp: {e}")))?;

    let out = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| Error::Failed("yt-dlp tardó demasiado".into()))?
        .map_err(|e| Error::Failed(e.to_string()))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        eprintln!("yt-dlp falló: {stderr}");
        if stderr.contains("confirm you") && stderr.contains("not a bot") {
            return Err(Error::Failed(
                "YouTube pidió verificación anti-bots para este video. Configura cookies (WM_COOKIES, ver README) o prueba otro resultado."
                    .into(),
            ));
        }
        let last = stderr
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("error desconocido");
        return Err(Error::Failed(last.chars().take(300).collect()));
    }
    Ok(out.stdout)
}

#[derive(Deserialize)]
struct Playlist {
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
    let stdout = run(
        &[
            "--flat-playlist",
            "-J",
            "--no-warnings",
            "--ignore-config",
            "--",
            &target,
        ],
        SEARCH_TIMEOUT,
    )
    .await?;

    let list: Playlist = serde_json::from_slice(&stdout)
        .map_err(|e| Error::Failed(format!("respuesta inesperada: {e}")))?;

    Ok(list
        .entries
        .into_iter()
        .filter_map(|e| {
            let url = e.webpage_url.or(e.url)?;
            Some(SearchResult {
                title: e.title.unwrap_or_else(|| url.clone()),
                artist: e.uploader.or(e.channel),
                duration: e.duration,
                thumbnail: e
                    .thumbnails
                    .into_iter()
                    .last()
                    .map(|t| t.url)
                    .or(e.thumbnail),
                url,
            })
        })
        .collect())
}

#[derive(Deserialize)]
struct Meta {
    title: Option<String>,
    artist: Option<String>,
    uploader: Option<String>,
}

pub async fn download(raw_url: &str) -> Result<Download, Error> {
    let url = validate_url(raw_url)?;
    let dir = tempfile::tempdir().map_err(|e| Error::Failed(e.to_string()))?;
    let dir_str = dir.path().to_string_lossy().to_string();

    // Cookies opcionales (archivo Netscape). yt-dlp reescribe el archivo, así que se usa una copia
    // temporal y el original puede montarse en solo lectura.
    let mut cookie_args: Vec<String> = Vec::new();
    if let Ok(src) = std::env::var("WM_COOKIES")
        && !src.is_empty()
        && tokio::fs::try_exists(&src).await.unwrap_or(false)
    {
        let copy = dir.path().join("cookies.txt");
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
        "--no-progress",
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
        "--print",
        "after_move:%(.{title,artist,uploader})j",
        "--",
        &url,
    ]);
    let stdout = run(&args, DOWNLOAD_TIMEOUT).await?;

    let meta: Option<Meta> = String::from_utf8_lossy(&stdout)
        .lines()
        .rev()
        .find_map(|l| serde_json::from_str(l).ok());

    let file = find_m4a(dir.path().to_path_buf()).await.ok_or_else(|| {
        Error::Failed("yt-dlp no produjo un .m4a (¿está ffmpeg instalado?)".into())
    })?;
    let data = tokio::fs::read(&file)
        .await
        .map_err(|e| Error::Failed(e.to_string()))?;
    // `dir` se borra al salir de la función.

    let (title, artist) = match meta {
        Some(m) => (
            m.title.unwrap_or_else(|| "Sin título".into()),
            m.artist.or(m.uploader),
        ),
        None => ("Sin título".into(), None),
    };
    Ok(Download {
        data,
        title,
        artist,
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

#[cfg(test)]
mod tests {
    use super::validate_url;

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
}

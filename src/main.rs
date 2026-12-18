mod auth;
mod jobs;
mod ytdlp;

use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

use axum::{
    Json, Router,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, Uri, header},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use rust_embed::RustEmbed;
use serde::Deserialize;
use tokio::sync::Semaphore;

#[derive(RustEmbed)]
#[folder = "web/"]
struct Assets;

pub struct AppState {
    pub token: String,
    /// Límite de procesos yt-dlp simultáneos (búsquedas y descargas).
    limit: Arc<Semaphore>,
    /// Búsquedas aparte: no esperan a que terminen las descargas.
    search_limit: Semaphore,
    jobs: Arc<jobs::Jobs>,
}

impl IntoResponse for ytdlp::Error {
    fn into_response(self) -> Response {
        match self {
            ytdlp::Error::BadInput(m) => (StatusCode::BAD_REQUEST, m).into_response(),
            ytdlp::Error::Failed(m) => (StatusCode::BAD_GATEWAY, m).into_response(),
        }
    }
}

#[tokio::main]
async fn main() {
    let token = std::env::var("WM_TOKEN").unwrap_or_default();
    if token.len() < 24 {
        eprintln!(
            "Define WM_TOKEN con al menos 24 caracteres. Ejemplo:\n  export WM_TOKEN=$(openssl rand -hex 24)"
        );
        std::process::exit(1);
    }
    let port: u16 = std::env::var("WM_PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(8787);
    let max_jobs: usize = std::env::var("WM_MAX_JOBS")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(2);

    let state = Arc::new(AppState {
        token,
        limit: Arc::new(Semaphore::new(max_jobs)),
        search_limit: Semaphore::new(3),
        jobs: Arc::new(jobs::Jobs::default()),
    });

    let api = Router::new()
        .route("/search", get(search))
        .route("/albums", get(albums))
        .route("/jobs", post(create_job))
        .route("/jobs/{id}", get(job_status).delete(delete_job))
        .route("/jobs/{id}/file", get(job_file))
        .route("/ping", get(|| async { "ok" }))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            auth::require_token,
        ));

    let app = Router::new()
        .nest("/api", api)
        .fallback(static_file)
        .layer(middleware::map_response(security_headers))
        .with_state(state);

    // Por defecto solo loopback: el acceso remoto se hace con `tailscale serve`, nunca abriendo puertos.
    // En Docker sin Tailscale se usa WM_BIND=0.0.0.0 y el puerto se publica solo en 127.0.0.1 del host.
    let ip: IpAddr = std::env::var("WM_BIND")
        .ok()
        .and_then(|b| b.parse().ok())
        .unwrap_or(IpAddr::from([127, 0, 0, 1]));
    let addr = SocketAddr::new(ip, port);
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("no se pudo abrir el puerto");
    println!("widget-music escuchando en http://{addr}");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
        .unwrap();
}

#[derive(Deserialize)]
struct SearchParams {
    q: String,
    #[serde(default)]
    src: String,
}

async fn search(
    State(state): State<Arc<AppState>>,
    Query(p): Query<SearchParams>,
) -> Result<Json<Vec<ytdlp::SearchResult>>, ytdlp::Error> {
    let _permit = state
        .search_limit
        .acquire()
        .await
        .expect("semaphore closed");
    ytdlp::search(&p.q, &p.src).await.map(Json)
}

async fn albums(
    State(state): State<Arc<AppState>>,
    Query(p): Query<SearchParams>,
) -> Result<Json<Vec<ytdlp::Album>>, ytdlp::Error> {
    let _permit = state
        .search_limit
        .acquire()
        .await
        .expect("semaphore closed");
    ytdlp::albums(&p.q).await.map(Json)
}

#[derive(Deserialize)]
struct JobBody {
    url: String,
}

async fn create_job(
    State(state): State<Arc<AppState>>,
    Json(body): Json<JobBody>,
) -> Result<Response, ytdlp::Error> {
    let url = ytdlp::validate_url(&body.url)?;
    match state.jobs.start(url, state.limit.clone()) {
        Ok(id) => Ok((StatusCode::ACCEPTED, Json(serde_json::json!({ "id": id }))).into_response()),
        Err(msg) => Ok((StatusCode::TOO_MANY_REQUESTS, msg).into_response()),
    }
}

async fn job_status(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    match state.jobs.status(&id) {
        Some(s) => Json(s).into_response(),
        None => (StatusCode::NOT_FOUND, "descarga no encontrada").into_response(),
    }
}

async fn job_file(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    let Some(f) = state.jobs.ready_file(&id) else {
        return (StatusCode::CONFLICT, "la descarga aún no está lista").into_response();
    };
    let data = match tokio::fs::read(&f.path).await {
        Ok(d) => d,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let enc = |s: &str| {
        HeaderValue::from_str(&urlencoding::encode(s)).unwrap_or(HeaderValue::from_static(""))
    };
    let mut resp = data.into_response();
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("audio/mp4"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-title", enc(&f.title));
    if let Some(a) = &f.artist {
        h.insert("x-artist", enc(a));
    }
    resp
}

async fn delete_job(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> StatusCode {
    if state.jobs.remove(&id) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
}

async fn static_file(uri: Uri, headers: HeaderMap) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    let Some(file) = Assets::get(path) else {
        return (StatusCode::NOT_FOUND, "no encontrado").into_response();
    };
    // Siempre se revalida con la huella del contenido: el teléfono nunca mezcla
    // un index.html nuevo con un app.js o style.css viejos.
    let etag: String = file.metadata.sha256_hash()[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let etag = format!("\"{etag}\"");
    let cache = [
        (header::ETAG, etag.clone()),
        (header::CACHE_CONTROL, "no-cache".to_string()),
    ];
    if headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        == Some(etag.as_str())
    {
        return (StatusCode::NOT_MODIFIED, cache).into_response();
    }
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    (
        [(header::CONTENT_TYPE, mime.as_ref().to_string())],
        cache,
        file.data.into_owned(),
    )
        .into_response()
}

async fn security_headers(mut resp: Response) -> Response {
    let h = resp.headers_mut();
    h.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    h.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    h.insert("x-frame-options", HeaderValue::from_static("DENY"));
    h.insert(
        "content-security-policy",
        HeaderValue::from_static(
            "default-src 'self'; img-src 'self' https: data: blob:; media-src 'self' blob:; \
             style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
        ),
    );
    resp
}

mod auth;
mod ytdlp;

use std::{
    net::{IpAddr, SocketAddr},
    sync::Arc,
};

use axum::{
    Json, Router,
    extract::{Query, State},
    http::{HeaderValue, StatusCode, Uri, header},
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
    jobs: Semaphore,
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
        jobs: Semaphore::new(max_jobs),
    });

    let api = Router::new()
        .route("/search", get(search))
        .route("/download", post(download))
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
    let _permit = state.jobs.acquire().await.expect("semaphore closed");
    ytdlp::search(&p.q, &p.src).await.map(Json)
}

#[derive(Deserialize)]
struct DownloadBody {
    url: String,
}

async fn download(
    State(state): State<Arc<AppState>>,
    Json(body): Json<DownloadBody>,
) -> Result<Response, ytdlp::Error> {
    // Validar antes de esperar turno, para rechazar rápido lo que no es válido.
    ytdlp::validate_url(&body.url)?;
    let _permit = state.jobs.acquire().await.expect("semaphore closed");
    let dl = ytdlp::download(&body.url).await?;

    let enc = |s: &str| {
        HeaderValue::from_str(&urlencoding::encode(s)).unwrap_or(HeaderValue::from_static(""))
    };
    let mut resp = dl.data.into_response();
    let h = resp.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("audio/mp4"));
    h.insert("x-title", enc(&dl.title));
    if let Some(a) = &dl.artist {
        h.insert("x-artist", enc(a));
    }
    Ok(resp)
}

async fn static_file(uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    match Assets::get(path) {
        Some(file) => {
            let mime = mime_guess::from_path(path).first_or_octet_stream();
            let cache = if path == "sw.js" || path == "index.html" {
                "no-cache"
            } else {
                "public, max-age=3600"
            };
            (
                [
                    (header::CONTENT_TYPE, mime.as_ref().to_string()),
                    (header::CACHE_CONTROL, cache.to_string()),
                ],
                file.data.into_owned(),
            )
                .into_response()
        }
        None => (StatusCode::NOT_FOUND, "no encontrado").into_response(),
    }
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

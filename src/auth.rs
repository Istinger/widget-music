use std::sync::Arc;

use axum::{
    extract::{Request, State},
    http::{StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Response},
};
use subtle::ConstantTimeEq;

use crate::AppState;

/// Exige `Authorization: Bearer <WM_TOKEN>` en todas las rutas /api.
pub async fn require_token(
    State(state): State<Arc<AppState>>,
    req: Request,
    next: Next,
) -> Response {
    let provided = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or("");

    // Registro mínimo: método, ruta (sin query), estado y duración. Nunca el token.
    let method = req.method().clone();
    let path = req.uri().path().to_owned();
    let start = std::time::Instant::now();
    let res = if bool::from(provided.as_bytes().ct_eq(state.token.as_bytes())) {
        next.run(req).await
    } else {
        (StatusCode::UNAUTHORIZED, "token inválido").into_response()
    };
    eprintln!(
        "{method} {path} → {} ({} ms)",
        res.status().as_u16(),
        start.elapsed().as_millis()
    );
    res
}

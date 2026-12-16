# ---- Compilación: binario estático (musl) ----
FROM rust:1-alpine AS build
RUN apk add --no-cache musl-dev
WORKDIR /src
# Cachea las dependencias aparte del código.
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo 'fn main(){}' > src/main.rs && mkdir web \
 && cargo build --release && rm -rf src
COPY src ./src
COPY web ./web
RUN touch src/main.rs && cargo build --release

# ---- Ejecución: ffmpeg + yt-dlp, usuario sin privilegios ----
FROM python:3-alpine
# deno: runtime JS que yt-dlp necesita para resolver YouTube (yt-dlp[default] trae yt-dlp-ejs).
RUN apk add --no-cache ffmpeg deno \
 && pip install --no-cache-dir --root-user-action=ignore -U "yt-dlp[default]" \
 && adduser -D -H -u 10001 app
COPY --from=build /src/target/release/widget-music /usr/local/bin/widget-music

ENV WM_PORT=8787 \
    XDG_CACHE_HOME=/tmp/cache \
    HOME=/tmp
USER app
EXPOSE 8787
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:8787/manifest.webmanifest >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/widget-music"]

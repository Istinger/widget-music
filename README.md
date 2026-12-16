# Widget Music

App para el teléfono que descarga música de **YouTube / YT Music** y **SoundCloud** en **.m4a** y la reproduce **sin conexión** con su propio reproductor.

- **Servidor:** un binario Rust (axum) de ~1,6 MB que ejecuta `yt-dlp` + `ffmpeg` y sirve la app.
- **App:** una PWA (HTML/CSS/JS, sin frameworks) que se instala en la pantalla de inicio. Las canciones se guardan en el teléfono (IndexedDB). Los controles aparecen en la pantalla de bloqueo y en las notificaciones (Media Session).

```
Teléfono (PWA) ──Tailscale (HTTPS, red privada)──▶ PC: widget-music en 127.0.0.1:8787
                                                    └─ yt-dlp + ffmpeg → .m4a
```

## Seguridad

- El servidor **solo escucha en `127.0.0.1`**. No es accesible ni desde tu red local ni desde Internet.
- El acceso desde el teléfono va por **Tailscale**: una red privada cifrada solo para tus dispositivos. **No se abre ningún puerto en el router.**
- Todas las rutas `/api` exigen un **token** (`WM_TOKEN`, mínimo 24 caracteres), que se compara en tiempo constante.
- Solo se aceptan enlaces de `youtube.com`, `youtu.be`, `music.youtube.com` y `soundcloud.com`. `yt-dlp` se ejecuta sin shell, con `--ignore-config` y con `--` antes de la URL, así que no se le pueden inyectar opciones.
- Las descargas simultáneas están limitadas (`WM_MAX_JOBS`, 2 por defecto), los archivos temporales se borran al enviarse y las cabeceras CSP son estrictas.
- Ejecútalo siempre con tu usuario normal, **nunca como root**.

> ¿Por qué no Netlify o Vercel? Las funciones serverless no traen yt-dlp ni ffmpeg y cortan a los 10–60 s. Además, YouTube bloquea las IPs de centros de datos. La descarga tiene que hacerse desde una IP doméstica, que es tu PC.

## Instalación (en el PC)

```bash
# 1. Dependencias
sudo apt install ffmpeg pipx
pipx install yt-dlp          # actualízalo de vez en cuando: pipx upgrade yt-dlp

# 2. Compilar
cargo build --release

# 3. Generar un token y guardarlo (lo pegarás en la app)
mkdir -p ~/.config/widget-music
echo "WM_TOKEN=$(openssl rand -hex 24)" > ~/.config/widget-music/env
chmod 600 ~/.config/widget-music/env
cat ~/.config/widget-music/env

# 4. Probar
set -a; . ~/.config/widget-music/env; set +a
./target/release/widget-music      # abre http://127.0.0.1:8787
```

Variables de entorno: `WM_TOKEN` (obligatoria), `WM_PORT` (8787 por defecto) y `WM_MAX_JOBS` (2 por defecto).

### Ejecutarlo como servicio (arranca solo con tu sesión)

```bash
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/widget-music.service <<EOF
[Unit]
Description=Widget Music
After=network-online.target

[Service]
EnvironmentFile=%h/.config/widget-music/env
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=$(pwd)/target/release/widget-music
Restart=on-failure
NoNewPrivileges=yes
PrivateTmp=yes

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable --now widget-music
loginctl enable-linger "$USER"   # para que siga corriendo sin sesión abierta
```

## Acceso desde el teléfono con Tailscale

1. Instala Tailscale en el PC (`curl -fsSL https://tailscale.com/install.sh | sh`, luego `sudo tailscale up`) y la app de Tailscale en el teléfono, **con la misma cuenta**.
2. En el panel de Tailscale, activa **MagicDNS** y **HTTPS Certificates** (DNS → HTTPS).
3. Publica el servidor **solo en tu red privada**:
   ```bash
   sudo tailscale serve --bg 8787
   tailscale serve status           # muestra la URL: https://<tu-pc>.<tailnet>.ts.net
   ```
   ⚠️ Usa `serve`, **no `funnel`**. `funnel` lo publicaría en Internet.
4. En el teléfono, con Tailscale conectado, abre esa URL en Chrome (Android) o Safari (iPhone).
5. Pega el token en ⚙ Ajustes.
6. Instala la app: en Chrome, menú ⋮ → **Instalar app**; en Safari, Compartir → **Añadir a pantalla de inicio**.

Para **descargar** necesitas Tailscale conectado y el PC encendido. Para **escuchar** lo ya descargado no necesitas nada: funciona en modo avión.

## Uso

- **Buscar:** escribe el nombre de una canción (o pega un enlace), elige YouTube o SoundCloud y pulsa ⬇.
- **Biblioteca:** toca una canción para reproducirla y ✕ para borrarla.
- **Reproductor:** toca el mini-reproductor para abrirlo. Tiene aleatorio 🔀 y repetición 🔁 (todas o una).

## API

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/search?q=<texto>&src=yt\|sc` | 10 resultados (`title`, `artist`, `duration`, `thumbnail`, `url`) |
| POST | `/api/download` `{"url": "..."}` | Devuelve el `.m4a` (`audio/mp4`); cabeceras `x-title` y `x-artist` codificadas como URL |
| GET | `/api/ping` | Comprueba el token |

Todas requieren `Authorization: Bearer <WM_TOKEN>`.

## Desarrollo

```bash
cargo test     # tests de validación de URLs
cargo clippy
```

En modo debug, `rust-embed` lee `web/` del disco, así que los cambios en la web se ven sin recompilar. En release, la web va dentro del binario.

Descarga solo contenido que tengas derecho a guardar y respeta los términos de cada plataforma.

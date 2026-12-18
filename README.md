# Widget Music

App para el teléfono que descarga música de **YouTube / YT Music** y **SoundCloud** en **.m4a** y la reproduce **sin conexión** con su propio reproductor.

- **Servidor:** un binario Rust (axum) que ejecuta `yt-dlp` + `ffmpeg` y sirve la app. Todo corre en **Docker**: en el PC no hay que instalar nada más.
- **App:** una PWA (HTML/CSS/JS, sin frameworks) que se instala en la pantalla de inicio. Las canciones se guardan en el teléfono (IndexedDB). Los controles aparecen en la pantalla de bloqueo y en las notificaciones (Media Session).

```
Teléfono (PWA + app Tailscale) ──HTTPS, red privada──▶ Docker en tu PC
                                                        ├─ tailscale  (nodo "widget-music", modo usuario)
                                                        └─ app        (127.0.0.1:8787 dentro del contenedor)
                                                             yt-dlp + deno + ffmpeg → .m4a
```

## Requisitos

- **En el PC:** solo Docker con Compose.
- **En el teléfono:** la app de Tailscale (gratis), con la misma cuenta que uses en el panel de Tailscale.

## Puesta en marcha

```bash
git clone git@github.com:Istinger/widget-music.git && cd widget-music
cp .env.example .env
```

Edita `.env`:

1. `WM_TOKEN`: el token que pegarás en la app. Genéralo con `openssl rand -hex 24`.
2. `TS_AUTHKEY`: créala en <https://login.tailscale.com/admin/settings/keys>. Puede ser *reusable* o de un solo uso; el estado se guarda en un volumen, así que solo se usa la primera vez.

En el panel de Tailscale, activa **MagicDNS** y **HTTPS Certificates** (DNS → HTTPS). Después:

```bash
docker compose up -d --build
docker compose logs -f tailscale    # espera a ver que el nodo "widget-music" se ha conectado
```

En el teléfono, con Tailscale conectado:

1. Abre **`https://widget-music.<tu-tailnet>.ts.net`**. El nombre exacto aparece en el panel de Tailscale, en *Machines*. La primera carga puede tardar unos segundos mientras se emite el certificado.
2. Pega el token en ⚙ Ajustes.
3. Instala la app: en Chrome (Android), menú ⋮ → **Instalar app**; en Safari (iPhone), Compartir → **Añadir a pantalla de inicio**.

Para **descargar** necesitas Tailscale conectado y el PC encendido. Para **escuchar** lo ya descargado no necesitas nada: funciona en modo avión.

### Solo en este PC, sin Tailscale

```bash
docker compose --profile local up -d --build app-local
# abre http://127.0.0.1:8787
```

### Mantenimiento

```bash
docker compose build --pull --no-cache && docker compose up -d   # actualizar yt-dlp (hazlo si YouTube empieza a fallar)
docker compose logs -f app                                        # ver errores
docker compose down                                               # parar
```

Los contenedores tienen `restart: unless-stopped`, así que vuelven a arrancar solos cuando se reinicia el PC.

## Seguridad

- **Ningún puerto abierto en el PC.** La app escucha en `127.0.0.1` dentro de la red del contenedor de Tailscale. Solo se llega a ella por HTTPS desde tus dispositivos de la tailnet. Funnel está desactivado explícitamente en [tailscale/serve.json](tailscale/serve.json).
- El modo local publica el puerto solo en `127.0.0.1` del host, así que no es accesible desde tu red.
- Tailscale corre en **modo usuario**: sin `/dev/net/tun`, sin `NET_ADMIN` y sin tocar la red del host.
- El contenedor de la app es de **solo lectura**, corre como usuario sin privilegios (uid 10001), tiene `cap_drop: ALL` y `no-new-privileges`, y límites de memoria y de procesos. Los temporales van a un `tmpfs`.
- Todas las rutas `/api` exigen el **token** (`WM_TOKEN`, mínimo 24 caracteres), que se compara en tiempo constante.
- Solo se aceptan enlaces de `youtube.com`, `youtu.be`, `music.youtube.com` y `soundcloud.com`. `yt-dlp` se ejecuta sin shell, con `--ignore-config` y con `--` antes de la URL, así que no se le pueden inyectar opciones.
- Las descargas simultáneas están limitadas (`WM_MAX_JOBS`, 2 por defecto) y las cabeceras CSP son estrictas.

> ¿Por qué no Netlify o Vercel? Las funciones serverless no traen yt-dlp ni ffmpeg y cortan a los 10–60 s. Además, YouTube bloquea las IPs de centros de datos. La descarga tiene que hacerse desde una IP doméstica, que es tu PC.

## Si YouTube dice "confirm you're not a bot"

YouTube pide esa verificación en algunos videos, según el video y la reputación de tu IP. En las pruebas falló 1 de cada 4. Opciones, de menos a más esfuerzo:

1. Prueba otro resultado de la búsqueda (otra subida de la misma canción).
2. Actualiza yt-dlp (ver Mantenimiento).
3. Usa cookies. Exporta las cookies de YouTube en formato Netscape (ver la [guía de yt-dlp](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies)), guárdalas en `secrets/cookies.txt` y añade `WM_COOKIES=/secrets/cookies.txt` a `.env`. Después ejecuta `docker compose up -d`. **Usa una cuenta secundaria**: YouTube puede marcar las cuentas que descargan mucho.

## Uso

- **Buscar:** escribe una canción o pega un enlace, elige YOUTUBE o SOUNDCLOUD y pulsa la lupa. Cada resultado muestra su duración y un peso aproximado (≈ MB). Las búsquedas recientes quedan como atajos.
- **Descargar:** pulsa ⬇. El botón muestra el **porcentaje**: en cola → descargando en el PC (0–90 %, con KB/MB) → convirtiendo a m4a → copiando al teléfono (90–100 %). Si lo pulsas otra vez antes de 3 s, la descarga se cancela.
- **Guardar en el teléfono:** cada canción se guarda en la app (para escucharla sin conexión) y, si *Ajustes → Copiar también a Descargas* está activado (lo está por defecto), también como archivo `.m4a`: en Android va a la carpeta *Download* y en iPhone a la app *Archivos*. Desde el menú ⋯ de cada canción puedes volver a copiarla o borrarla (con opción de DESHACER).
- **Sin conexión:** la app, la biblioteca y el reproductor funcionan sin red. Si el PC o Tailscale están apagados aparece el aviso *SIN CONEXIÓN CON TU SERVIDOR* y la búsqueda se desactiva. Al abrir la app se retoma la última canción donde la dejaste.
- **"Widget":** instala la PWA en la pantalla de inicio (*Añadir a pantalla de inicio*). Mientras suena, los controles aparecen en la pantalla de bloqueo y en las notificaciones. Los widgets de la app de Claude no sirven para esto: no pueden guardar archivos ni reproducir audio.

## Configuración (`.env`)

| Variable | Por defecto | Descripción |
|---|---|---|
| `WM_TOKEN` | — (obligatoria) | Token de acceso a la API, mínimo 24 caracteres |
| `TS_AUTHKEY` | — | Clave de Tailscale; sin ella, el login aparece en `docker compose logs tailscale` |
| `WM_MAX_JOBS` | `2` | Búsquedas y descargas simultáneas |
| `WM_COOKIES` | — | Ruta dentro del contenedor a un `cookies.txt` (p. ej. `/secrets/cookies.txt`) |
| `WM_PORT` / `WM_BIND` | `8787` / `127.0.0.1` | Puerto y dirección de escucha (no hace falta tocarlos) |

## API

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/search?q=<texto>&src=yt\|sc` | 10 resultados (`title`, `artist`, `duration`, `thumbnail`, `url`) |
| POST | `/api/jobs` `{"url": "..."}` | Empieza una descarga y devuelve `{"id"}` (202) |
| GET | `/api/jobs/{id}` | Estado: `state` (`queued`, `downloading`, `converting`, `ready`, `error`), `done`/`total` en bytes, `percent`, `size`, `title`, `artist`, `error` |
| GET | `/api/jobs/{id}/file` | El `.m4a` (`audio/mp4`); cabeceras `x-title` y `x-artist` codificadas como URL |
| DELETE | `/api/jobs/{id}` | Cancela la descarga o borra el archivo temporal (las descargas caducan a los 15 min) |
| GET | `/api/ping` | Comprueba el token |

Todas requieren `Authorization: Bearer <WM_TOKEN>`.

## Desarrollo (opcional, requiere Rust)

```bash
cargo test && cargo clippy
WM_TOKEN=$(openssl rand -hex 24) cargo run   # necesita yt-dlp, deno y ffmpeg en el PATH
```

En modo debug, `rust-embed` lee `web/` del disco, así que los cambios en la web se ven sin recompilar.

Descarga solo contenido que tengas derecho a guardar y respeta los términos de cada plataforma.

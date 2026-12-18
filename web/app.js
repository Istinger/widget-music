const $ = (s) => document.querySelector(s);
const audio = $('#audio');
const POLL_MS = 500;
const WAVE_BARS = 48;

// ---------- Utilidades ----------
const pad = (n) => String(n).padStart(2, '0');
const fmt = (sec) => {
  if (!isFinite(sec) || sec < 0) return '00:00';
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
};
const mb = (bytes) => {
  if (!bytes) return '0 MB';
  if (bytes < 1048576) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(1) + ' GB';
  return (bytes / 1048576).toFixed(1) + ' MB';
};
// Estimación antes de descargar: audio AAC ≈128 kbps ⇒ 16 KB por segundo.
const estimate = (sec) => (sec ? '≈' + mb(sec * 16000) : '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null) e.append(c);
  return e;
}
function icon(name, cls = '') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', ('i ' + cls).trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
const setIcon = (btn, name) => btn.querySelector('use').setAttribute('href', '#i-' + name);
const light = (src) => (src && src.includes('.sndcdn.com/') ? src.replace('-original.', '-t500x500.') : src);
function cover(src, size = 48) {
  if (!src) return el('span', { className: 'ph' });
  const img = el('img', { alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', width: size, height: size });
  img.src = light(src);
  img.onerror = () => img.replaceWith(el('span', { className: 'ph' }));
  return img;
}

// Título para mostrar: sin el artista repetido al principio ni coletillas tipo "(Official Video)".
// El título original se conserva (se ve completo en el menú ⋯).
const NOISE = /\s*[([](?:official|oficial)?\s*(?:music\s*|hd\s*)?(?:video|vídeo|audio|lyrics?(?:\s*video)?|visuali[sz]er|videoclip|clip|hd|4k)[^)\]]*[)\]]/gi;
const norm = (x) => (x || '').toLowerCase().replace(/vevo$|\s*-\s*topic$/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
function showTitle(title, artist) {
  let t = (title || '').replace(NOISE, '').trim();
  const m = t.match(/^(.+?)\s+[-–—|:]\s+(.+)$/);
  const a = norm(artist), lead = norm(m?.[1]);
  if (m && a && lead && (a.includes(lead) || lead.startsWith(a))) t = m[2].trim();
  t = t.replace(/^["“'«]\s*(.+?)\s*["”'»]$/, '$1');
  return t || title || 'Sin título';
}

// Marquesina: si el texto no cabe en una línea, se desliza despacio hasta el final, se para y vuelve.
function marquee(node, text) {
  node.classList.add('mq');
  node.replaceChildren(el('span', { textContent: text }));
  node.title = text;
  requestAnimationFrame(() => fitMarquee(node));
}
function fitMarquee(node) {
  const inner = node.firstElementChild;
  if (!inner || !node.clientWidth) return;
  const over = inner.scrollWidth - node.clientWidth;
  node.classList.toggle('run', over > 4);
  if (over > 4) {
    node.style.setProperty('--mq-x', -(over + 12) + 'px');
    node.style.setProperty('--mq-t', (6 + over / 25).toFixed(1) + 's');
  }
}
addEventListener('resize', () => document.querySelectorAll('.mq').forEach(fitMarquee));

// Movimiento: corto, suave al final y desactivado si el teléfono pide "reducir movimiento".
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const anim = (node, frames, ms) => (calm.matches || !node?.animate ? null : node.animate(frames, { duration: ms, easing: EASE }));
function replay(node, cls) {
  node.classList.remove(cls);
  void node.offsetWidth;
  node.classList.add(cls);
}

// ---------- Aviso flotante ----------
let toastTimer;
function toast(text, action, ms = 4000, ok = false) {
  const t = $('#toast');
  $('#toast-text').textContent = text;
  $('#toast-ok').hidden = !ok;
  const btn = $('#toast-btn');
  btn.hidden = !action;
  if (action) {
    btn.textContent = action.label;
    btn.onclick = () => { t.hidden = true; action.run(); };
  }
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

// Deslizar para cerrar (avisos y cápsula de descargas). up: también vale hacia arriba.
function swipeAway(node, onGone, { up = false } = {}) {
  let sx = null, sy = 0, dx = 0, dy = 0, moved = false;
  node.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') && e.target.closest('button') !== node) return;
    sx = e.clientX; sy = e.clientY; dx = dy = 0; moved = false;
  });
  node.addEventListener('pointermove', (e) => {
    if (sx === null) return;
    dx = e.clientX - sx; dy = Math.min(0, e.clientY - sy);
    if (!moved && Math.hypot(dx, up ? dy : 0) < 8) return;
    if (!moved) { moved = true; node.setPointerCapture(e.pointerId); }
    const y = up && Math.abs(dy) > Math.abs(dx) ? dy : 0;
    const x = y ? 0 : dx;
    node.style.transform = `translate(${x}px, ${y}px)`;
    node.style.opacity = String(1 - Math.min(Math.hypot(x, y) / 220, 0.8));
  });
  const end = () => {
    if (sx === null) return;
    sx = null;
    if (!moved) return;
    const from = { transform: node.style.transform, opacity: node.style.opacity };
    node.style.transform = node.style.opacity = '';
    const gone = Math.abs(dx) > 70 || (up && dy < -30);
    if (!gone) { anim(node, [from, { transform: 'translate(0, 0)', opacity: 1 }], 160); return; }
    node.hidden = true;
    onGone();
  };
  node.addEventListener('pointerup', end);
  node.addEventListener('pointercancel', end);
  // Un deslizamiento no debe contar como toque.
  node.addEventListener('click', (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
}
swipeAway($('#toast'), () => clearTimeout(toastTimer));

// ---------- Ajustes / token / API ----------
const getToken = () => localStorage.getItem('wm-token') || '';
const autosave = () => localStorage.getItem('wm-autosave') !== '0';

async function openSettings(msg = '') {
  $('#settings-msg').textContent = msg;
  $('#token').value = getToken();
  $('#autosave').checked = autosave();
  if (!$('#settings').open) $('#settings').showModal();
  const est = await navigator.storage?.estimate?.();
  const persisted = await navigator.storage?.persisted?.();
  $('#storage').textContent = est
    ? `Espacio usado por la app: ${mb(est.usage)} de ${mb(est.quota)} disponibles.${persisted ? ' Almacenamiento persistente: sí.' : ''}`
    : '';
}
$('#settings-btn').onclick = () => openSettings();
$('#settings-form').addEventListener('submit', () => {
  localStorage.setItem('wm-token', $('#token').value.trim());
  localStorage.setItem('wm-autosave', $('#autosave').checked ? '1' : '0');
});

async function api(path, opts = {}) {
  let r;
  try {
    r = await fetch('/api' + path, {
      ...opts,
      headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + getToken() },
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    checkServer();
    throw new Error('no se pudo conectar con tu servidor. ¿Están encendidos el PC y Tailscale?');
  }
  if (r.status === 401) {
    openSettings('El token no es válido. Pégalo de nuevo (está en el archivo .env del servidor).');
    throw new Error('token inválido');
  }
  if (!r.ok) throw new Error((await r.text()) || r.statusText);
  return r;
}

// ---------- IndexedDB (canciones guardadas en el teléfono) ----------
const dbp = new Promise((resolve, reject) => {
  const req = indexedDB.open('widget-music', 2);
  req.onupgradeneeded = () => {
    const db = req.result;
    if (!db.objectStoreNames.contains('tracks')) db.createObjectStore('tracks', { keyPath: 'id' });
    if (!db.objectStoreNames.contains('lists')) db.createObjectStore('lists', { keyPath: 'id' });
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function store(mode, fn, name = 'tracks') {
  const db = await dbp;
  return new Promise((resolve, reject) => {
    const t = db.transaction(name, mode);
    const req = fn(t.objectStore(name));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = () => reject(t.error);
  });
}
const allTracks = () => store('readonly', (s) => s.getAll());
const getTrack = (id) => store('readonly', (s) => s.get(id));
const putTrack = (t) => store('readwrite', (s) => s.put(t));
const delTrack = (id) => store('readwrite', (s) => s.delete(id));
const allLists = () => store('readonly', (s) => s.getAll(), 'lists');
const putList = (l) => store('readwrite', (s) => s.put(l), 'lists');
const delList = (id) => store('readwrite', (s) => s.delete(id), 'lists');
navigator.storage?.persist?.();

// Copia el .m4a a Descargas del teléfono (Android: carpeta Download; iPhone: app Archivos).
function fileName(t) {
  const base = [t.artist, t.title].filter(Boolean).join(' - ') || 'cancion';
  return base.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) + '.m4a';
}
// Chrome pregunta "¿descargar varios archivos?" si una página guarda más de uno sin que el usuario toque nada.
// Por eso solo se guarda sola una canción por toque; las demás esperan un toque en GUARDAR.
let gestureFree = true;
addEventListener('pointerdown', () => { gestureFree = true; }, true);
const pendingSaves = [];
async function autoSave(track) {
  if (gestureFree) { await saveToDevice(track); return true; }
  pendingSaves.push(track);
  await renderLibrary();
  return false;
}
function toastPending() {
  const n = pendingSaves.length;
  if (!n) return;
  const t = pendingSaves[0];
  const text = n > 1 ? `${n} canciones listas para guardar en Descargas` : `${showTitle(t.title, t.artist)} · lista para guardar en Descargas`;
  toast(text, { label: n > 1 ? `GUARDAR (${n})` : 'GUARDAR', run: async () => {
    await saveToDevice(pendingSaves.shift());
    if (pendingSaves.length) setTimeout(toastPending, 400);
    else toast('Guardadas en Descargas', null, 2000, true);
  } }, 15000, true);
}

async function saveToDevice(t) {
  const url = URL.createObjectURL(t.blob);
  const a = el('a', { href: url, download: fileName(t) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  gestureFree = false;
  t.savedToDevice = Date.now();
  await putTrack(t);
  await renderLibrary();
}

// ---------- Conexión ----------
// navigator.onLine no sabe si el PC o Tailscale están apagados: se comprueba llegando al servidor.
let reachable = true;
async function checkServer() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const r = await fetch('/api/ping', { cache: 'no-store', headers: { Authorization: 'Bearer ' + getToken() }, signal: ctrl.signal });
    clearTimeout(timer);
    reachable = r.ok || r.status === 401;
  } catch {
    reachable = false;
  }
  renderNet();
}
function renderNet() {
  const on = navigator.onLine && reachable;
  $('#st-net').textContent = on ? 'ON' : 'OFF';
  $('#st-net').classList.toggle('off', !on);
  $('#offline').hidden = on;
  $('#q').disabled = !on;
  document.querySelectorAll('#search-form button').forEach((b) => { b.disabled = !on; });
}
addEventListener('online', checkServer);
addEventListener('offline', renderNet);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkServer(); });

// ---------- Biblioteca: canciones, álbumes, listas, favoritos ----------
let library = [];
let freshId = null; // recién descargada: entra con un brillo que se apaga solo
let lists = [];
const sizeOf = (t) => t.size || t.blob.size;
const albumOf = (t) => (t.album || '').trim();
const totalDur = (ts) => ts.reduce((n, t) => n + (t.duration || 0), 0);
const listTracks = (l) => l.ids.map((id) => library.find((t) => t.id === id)).filter(Boolean);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function trackRow(t, i, ctx) {
  const sub = el('span', { className: 'a' });
  if (t.fav) sub.append(el('b', { className: 'fav', textContent: '♥ ' }));
  sub.append(t.artist || '—');
  const meta = el('button', { className: 'meta', ariaLabel: `Reproducir ${t.title}`, onclick: () => playId(t.id, { queue: ctx.ids }) },
    el('span', { className: 'n', textContent: pad(i + 1) }),
    cover(t.thumbnail),
    el('span', { className: 'tx' }, el('span', { className: 't', textContent: showTitle(t.title, t.artist) }), sub),
    el('span', { className: 'eq', ariaHidden: 'true' }, el('i'), el('i'), el('i')),
    el('span', { className: 'd' }, fmt(t.duration), el('b', { textContent: mb(sizeOf(t)) })));
  const more = el('button', { className: 'more', ariaLabel: `Opciones de ${t.title}`, onclick: () => openSheet(t, ctx) }, icon('more'));
  const li = el('li', { className: 'tr' + (t.id === current?.id ? ' on' : '') + (t.id === freshId ? ' fresh' : '') }, meta, more);
  li.dataset.id = t.id;
  return li;
}
function fillTracks(ul, tracks, ctx) {
  ctx.ids = tracks.map((t) => t.id);
  ul.replaceChildren(...tracks.map((t, i) => trackRow(t, i, ctx)));
}
function playAll(tracks) {
  if (!tracks.length) return;
  const ids = tracks.map((t) => t.id);
  const first = shuffle ? ids[Math.floor(Math.random() * ids.length)] : ids[0];
  playId(first, { queue: ids });
}

async function renderLibrary() {
  library = (await allTracks()).sort((a, b) => b.added - a.added);
  lists = (await allLists()).sort((a, b) => a.created - b.created);
  $('#st-count').textContent = pad(library.length);
  $('#st-size').textContent = mb(library.reduce((n, t) => n + sizeOf(t), 0));
  $('#songs-count').textContent = '// ' + plural(library.length, 'CANCIÓN', 'CANCIONES');
  fillTracks($('#library'), library, { kind: 'all' });
  $('#library-empty').hidden = library.length > 0;
  renderAlbums();
  renderLists();
  renderFavs();
  renderHome();
  if (route().view === 'album' || route().view === 'lista') renderDetail();
  if (current) updatePosLabel();
}

function albumGroups() {
  const m = new Map();
  for (const t of library) {
    const k = albumOf(t);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(t);
  }
  return [...m].sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b, 'es')));
}
function card(href, src, title, sub, onclick) {
  const props = { className: 'card' };
  if (href) props.href = href; else props.onclick = onclick;
  return el(href ? 'a' : 'button', props,
    el('span', { className: 'cv' }, cover(src, 160)),
    el('span', { className: 't', textContent: title }),
    el('span', { className: 'a', textContent: sub }));
}
function renderAlbums() {
  const groups = albumGroups();
  $('#albums-count').textContent = '// ' + plural(groups.length, 'ÁLBUM', 'ÁLBUMES');
  $('#albums').replaceChildren(...groups.map(([name, ts]) => {
    const artists = [...new Set(ts.map((t) => t.artist).filter(Boolean))];
    return card('#/album/' + encodeURIComponent(name || '-'), ts.find((t) => t.thumbnail)?.thumbnail,
      name || 'Sin álbum', `${artists.length === 1 ? artists[0] : 'Varios'} · ${ts.length}`);
  }));
  $('#albums-empty').hidden = groups.length > 0;
}
function renderLists() {
  $('#lists').replaceChildren(...lists.map((l) => {
    const ts = listTracks(l);
    return el('li', { className: 'tr' },
      el('a', { className: 'meta', href: '#/lista/' + l.id },
        el('span', { className: 'ph lic' }, icon('list')),
        el('span', { className: 'tx' }, el('span', { className: 't', textContent: l.name }),
          el('span', { className: 'a', textContent: `${plural(ts.length, 'canción', 'canciones')} · ${fmt(totalDur(ts))}` }))),
      el('button', { className: 'more', ariaLabel: `Opciones de la lista ${l.name}`, onclick: () => openListSheet(l) }, icon('more')));
  }));
  $('#lists-empty').hidden = lists.length > 0;
}
function renderFavs() {
  const favs = library.filter((t) => t.fav);
  $('#favs-count').textContent = '// ' + plural(favs.length, 'CANCIÓN', 'CANCIONES');
  fillTracks($('#favs'), favs, { kind: 'fav' });
  $('#favs-empty').hidden = favs.length > 0;
  $('#favs-play').hidden = !favs.length;
}
$('#favs-play').onclick = () => playAll(library.filter((t) => t.fav));

function renderHome() {
  $('#home-empty').hidden = library.length > 0;
  $('#home-content').hidden = !library.length;
  renderHero();
  const recent = library.slice(0, 4);
  const ids = library.map((t) => t.id);
  $('#home-recent').replaceChildren(...recent.map((t) => card(null, t.thumbnail, showTitle(t.title, t.artist), t.artist || '—', () => playId(t.id, { queue: ids }))));
  const favs = library.filter((t) => t.fav).length;
  $('#home-lists').replaceChildren(
    el('a', { className: 'chip', href: '#/favoritos', textContent: `♥ FAVORITOS · ${favs}` }),
    ...lists.map((l) => el('a', { className: 'chip', href: '#/lista/' + l.id, textContent: `${l.name} · ${listTracks(l).length}` })));
}
function heroTitle(t) {
  const n = el('span', { className: 't' });
  marquee(n, showTitle(t.title, t.artist));
  return n;
}
function renderHero() {
  const last = JSON.parse(localStorage.getItem('wm-last') || 'null');
  const t = current || library.find((x) => x.id === last?.id) || library[0];
  if (!t) return $('#hero').replaceChildren();
  const playing = current?.id === t.id && !audio.paused;
  const pos = current?.id === t.id ? audio.currentTime : (last?.id === t.id ? last.t : 0);
  const btn = el('button', { id: 'hero-play', className: 'acc', ariaLabel: playing ? 'Pausar' : `Reproducir ${t.title}`,
    onclick: () => (current?.id === t.id ? togglePlay() : playId(t.id, { at: pos })) }, icon(playing ? 'pause' : 'play'));
  $('#hero').replaceChildren(
    el('span', { className: 'cv' }, cover(t.thumbnail, 72)),
    el('span', { className: 'tx' }, heroTitle(t),
      el('span', { className: 'a', textContent: `${t.artist || '—'} · ${fmt(pos)} / ${fmt(t.duration)}` })),
    btn);
}

// Detalle de álbum o lista.
function renderDetail() {
  const r = route();
  let tracks, ctx;
  if (r.view === 'album') {
    const name = r.arg === '-' ? '' : r.arg;
    tracks = library.filter((t) => albumOf(t) === name);
    ctx = { kind: 'album' };
    $('#d-kind').textContent = 'ÁLBUM';
    $('#d-title').textContent = name || 'Sin álbum';
    $('#d-more').hidden = true;
  } else {
    const l = lists.find((x) => x.id === r.arg);
    if (!l) { location.replace('#/biblioteca/listas'); return; }
    tracks = listTracks(l);
    ctx = { kind: 'list', list: l };
    $('#d-kind').textContent = 'LISTA';
    $('#d-title').textContent = l.name;
    $('#d-more').hidden = false;
    $('#d-more').onclick = () => openListSheet(l);
  }
  $('#d-sub').textContent = `${plural(tracks.length, 'canción', 'canciones')} · ${fmt(totalDur(tracks))}`;
  fillTracks($('#detail'), tracks, ctx);
  $('#d-empty').hidden = tracks.length > 0;
  $('#d-play').disabled = !tracks.length;
  $('#d-play').onclick = () => playAll(tracks);
}

// ---------- Navegación (barra inferior; el botón atrás del teléfono funciona) ----------
const TITLES = { buscar: 'Buscar', biblioteca: 'Biblioteca', favoritos: 'Favoritos' };
let navDepth = 0;
function route() {
  const [, view = 'inicio', arg = ''] = location.hash.split('/');
  return { view: view || 'inicio', arg: decodeURIComponent(arg) };
}
function setLibTab(lt) {
  if (!['canciones', 'albumes', 'listas'].includes(lt)) lt = 'canciones';
  localStorage.setItem('wm-libtab', lt);
  document.querySelectorAll('.tabs button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lt === lt)));
  document.querySelectorAll('.lt').forEach((p) => { p.hidden = p.id !== 'lt-' + lt; });
}
document.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => location.replace('#/biblioteca/' + b.dataset.lt); });
function movePill(a) {
  const pill = $('#tab-pill');
  pill.style.width = a.offsetWidth + 'px';
  pill.style.transform = `translateX(${a.offsetLeft}px)`;
}
addEventListener('resize', () => { const a = $('.tabbar a.on'); if (a) movePill(a); });
function go() {
  const r = route();
  const detail = r.view === 'album' || r.view === 'lista';
  const view = detail ? 'detalle' : (['inicio', 'buscar', 'biblioteca', 'favoritos'].includes(r.view) ? r.view : 'inicio');
  document.querySelectorAll('.view').forEach((v) => {
    const show = v.id === 'v-' + view;
    if (show && v.hidden) replay(v, 'enter');
    v.hidden = !show;
  });
  const tab = detail ? 'biblioteca' : view;
  document.querySelectorAll('.tabbar a').forEach((a) => {
    const on = a.dataset.tab === tab;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    if (on) movePill(a);
  });
  const h = $('#view-title');
  if (view === 'inicio') h.replaceChildren('WIDGET', el('span', { textContent: 'MUSIC' }));
  else h.textContent = detail ? (r.view === 'album' ? 'Álbum' : 'Lista') : TITLES[view];
  $('#back').hidden = !detail;
  if (view === 'biblioteca') setLibTab(r.arg || localStorage.getItem('wm-libtab'));
  if (detail) renderDetail();
  if (view === 'inicio') renderHero();
  scrollTo(0, 0);
}
addEventListener('hashchange', () => { navDepth++; go(); });
$('#back').onclick = () => {
  if (navDepth > 0) window.history.back();
  else location.replace('#/biblioteca/' + (route().view === 'album' ? 'albumes' : 'listas'));
};

// ---------- Favoritos y listas ----------
async function toggleFav(id) {
  const t = await getTrack(id);
  if (!t) return;
  t.fav = !t.fav;
  if (t.fav) replay($('#p-fav'), 'pop');
  await putTrack(t);
  if (current?.id === id) current.fav = t.fav;
  syncFav();
  await renderLibrary();
  toast(t.fav ? 'Añadida a favoritos' : 'Quitada de favoritos', null, 1800);
}
function syncFav() {
  const on = !!current?.fav;
  setIcon($('#p-fav'), on ? 'heart-f' : 'heart');
  $('#p-fav').classList.toggle('on', on);
  $('#p-fav').setAttribute('aria-pressed', String(on));
  $('#p-fav').ariaLabel = on ? 'Quitar de favoritos' : 'Añadir a favoritos';
}
$('#p-fav').onclick = () => { if (current) toggleFav(current.id); };

// Pide un nombre (crear o renombrar lista).
function askName(title, initial = '') {
  return new Promise((resolve) => {
    const d = $('#namedlg');
    $('#name-h').textContent = title;
    $('#list-name').value = initial;
    let result = null;
    $('#name-form').onsubmit = () => { result = $('#list-name').value.trim() || null; };
    $('#name-cancel').onclick = () => d.close();
    d.onclose = () => resolve(result);
    d.showModal();
    $('#list-name').focus();
  });
}
async function newList(withId) {
  const name = await askName('// NUEVA LISTA');
  if (!name) return null;
  const l = { id: Date.now().toString(36), name, ids: withId ? [withId] : [], created: Date.now() };
  await putList(l);
  await renderLibrary();
  toast(withId ? `Añadida a «${name}»` : `Lista «${name}» creada`, null, 2000);
  return l;
}
$('#newlist').onclick = () => newList();
$('#home-newlist').onclick = () => newList();

// Elegir listas para una canción (tocar para añadir o quitar).
let pickTrack = null;
function renderPick() {
  $('#pick-lists').replaceChildren(...lists.map((l) => {
    const has = l.ids.includes(pickTrack.id);
    return el('button', { className: 'sh-btn' + (has ? ' sel' : ''), ariaPressed: String(has), onclick: async () => {
      l.ids = has ? l.ids.filter((x) => x !== pickTrack.id) : [...l.ids, pickTrack.id];
      await putList(l);
      await renderLibrary();
      renderPick();
      toast(has ? `Quitada de «${l.name}»` : `Añadida a «${l.name}»`, null, 1500);
    } }, icon(has ? 'check' : 'list'), el('span', { textContent: `${l.name} · ${listTracks(l).length}` }));
  }));
}
function openPick(t) {
  pickTrack = t;
  $('#pick-sub').textContent = t.title;
  renderPick();
  $('#pick').showModal();
}
$('#pick-done').onclick = () => $('#pick').close();
$('#pick-new').onclick = async () => { $('#pick').close(); await newList(pickTrack.id); };
$('#pick').addEventListener('click', (e) => { if (e.target === $('#pick')) $('#pick').close(); });

// Opciones de una lista: renombrar o borrar (con deshacer).
let sheetList = null;
function openListSheet(l) {
  sheetList = l;
  $('#lsheet-title').textContent = l.name;
  $('#lsheet-sub').textContent = plural(listTracks(l).length, 'canción', 'canciones');
  $('#lsheet').showModal();
}
$('#ls-cancel').onclick = () => $('#lsheet').close();
$('#lsheet').addEventListener('click', (e) => { if (e.target === $('#lsheet')) $('#lsheet').close(); });
$('#ls-rename').onclick = async () => {
  $('#lsheet').close();
  const name = await askName('// CAMBIAR NOMBRE', sheetList.name);
  if (!name) return;
  sheetList.name = name;
  await putList(sheetList);
  await renderLibrary();
};
$('#ls-del').onclick = async () => {
  $('#lsheet').close();
  const l = sheetList;
  await delList(l.id);
  if (route().view === 'lista') location.replace('#/biblioteca/listas');
  await renderLibrary();
  toast(`Lista borrada: ${l.name}`, { label: 'DESHACER', run: async () => { await putList(l); renderLibrary(); } }, 6000);
};

// Hoja de acciones de una canción (acciones secundarias fuera de la vista principal).
let sheetTrack = null;
let sheetCtx = null;
function openSheet(t, ctx = { kind: 'all' }) {
  sheetTrack = t;
  sheetCtx = ctx;
  const size = mb(sizeOf(t));
  $('#sheet-title').textContent = t.title;
  $('#sheet-sub').textContent = `${t.artist || '—'} · ${fmt(t.duration)} · ${size}` + (t.savedToDevice ? ' · ya copiada a Descargas' : '');
  $('#sh-save-label').textContent = `Guardar en Descargas · ${size}`;
  $('#sh-fav-label').textContent = t.fav ? 'Quitar de favoritos' : 'Añadir a favoritos';
  setIcon($('#sh-fav'), t.fav ? 'heart-f' : 'heart');
  $('#sh-unlist').hidden = ctx.kind !== 'list';
  $('#sheet').showModal();
}
const closeSheet = () => $('#sheet').close();
$('#sheet').addEventListener('click', (e) => { if (e.target === $('#sheet')) closeSheet(); });
$('#sh-cancel').onclick = closeSheet;
$('#sh-play').onclick = () => { closeSheet(); playId(sheetTrack.id, { queue: sheetCtx.ids }); };
$('#sh-fav').onclick = () => { closeSheet(); toggleFav(sheetTrack.id); };
$('#sh-list').onclick = () => { closeSheet(); openPick(sheetTrack); };
$('#sh-unlist').onclick = async () => {
  closeSheet();
  const l = sheetCtx.list, id = sheetTrack.id;
  const before = [...l.ids];
  l.ids = l.ids.filter((x) => x !== id);
  await putList(l);
  await renderLibrary();
  toast(`Quitada de «${l.name}»`, { label: 'DESHACER', run: async () => { l.ids = before; await putList(l); renderLibrary(); } }, 6000);
};
$('#sh-save').onclick = async () => {
  closeSheet();
  await saveToDevice(sheetTrack);
  toast(`Guardada en Descargas · ${fileName(sheetTrack)}`);
};
$('#sh-del').onclick = async () => {
  closeSheet();
  const t = sheetTrack;
  if (current?.id === t.id) { audio.pause(); current = null; updateNowPlaying(); localStorage.removeItem('wm-last'); }
  await delTrack(t.id);
  await renderLibrary();
  // Una web no puede borrar archivos de Descargas: se avisa de que la copia sigue allí y cómo se llama.
  const msg = t.savedToDevice
    ? `Borrada de la app. La copia «${fileName(t)}» sigue en Descargas: bórrala desde la app Archivos.`
    : `Borrada: ${showTitle(t.title, t.artist)}`;
  toast(msg, { label: 'DESHACER', run: async () => { await putTrack(t); renderLibrary(); } }, t.savedToDevice ? 9000 : 6000);
};
$('#player-more').onclick = () => { if (current) openSheet(library.find((t) => t.id === current.id) || current, { kind: 'all', ids: queueIds() }); };

// ---------- Búsqueda ----------
const isUrl = (s) => /^https?:\/\//i.test(s.trim());
let source = localStorage.getItem('wm-src') || 'yt';
const sourceName = (s) => (s === 'yt' ? 'YOUTUBE' : 'SOUNDCLOUD');

function renderSource() {
  document.querySelectorAll('.seg [data-src]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.src === source)));
}
document.querySelectorAll('.seg [data-src]').forEach((b) => {
  b.onclick = () => {
    source = b.dataset.src;
    localStorage.setItem('wm-src', source);
    renderSource();
    if ($('#q').value.trim() && !$('#results-sec').hidden) $('#search-form').requestSubmit();
  };
});

// Canciones o álbumes (los álbumes vienen de YouTube Music).
let mode = localStorage.getItem('wm-mode') || 'songs';
function renderMode() {
  document.querySelectorAll('#mode-seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
}
document.querySelectorAll('#mode-seg button').forEach((b) => {
  b.onclick = () => {
    mode = b.dataset.mode;
    localStorage.setItem('wm-mode', mode);
    renderMode();
    if ($('#q').value.trim() && !$('#results-sec').hidden) $('#search-form').requestSubmit();
  };
});
renderMode();

// Búsquedas recientes.
const recents = () => JSON.parse(localStorage.getItem('wm-recent') || '[]');
function pushRecent(q) {
  const list = [q, ...recents().filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(0, 8);
  localStorage.setItem('wm-recent', JSON.stringify(list));
}
function renderRecent() {
  const list = recents();
  $('#recent-sec').hidden = !list.length || !$('#results-sec').hidden;
  $('#recent').replaceChildren(...list.map((q) => el('button', {
    className: 'chip', textContent: q, onclick: () => { $('#q').value = q; syncClear(); $('#search-form').requestSubmit(); },
  })));
}
$('#recent-clear').onclick = () => { localStorage.removeItem('wm-recent'); renderRecent(); };
$('#clear').onclick = () => {
  $('#results-sec').hidden = true;
  $('#results').replaceChildren();
  $('#q').value = '';
  syncClear();
  renderRecent();
};

// Botón ✕ dentro del buscador: borra el texto (útil al pegar enlaces largos en el móvil).
const qClear = $('#q-clear');
const syncClear = () => { qClear.hidden = !$('#q').value; };
$('#q').addEventListener('input', syncClear);
qClear.onclick = () => {
  $('#q').value = '';
  syncClear();
  $('#q').focus();
};

function skeleton(n = 4) {
  return Array.from({ length: n }, () => el('li', { className: 'sk', ariaHidden: 'true' }, el('i', { className: 'q' }), el('i', { className: 'l' })));
}

$('#search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#q').value.trim();
  if (!q) return;
  const ul = $('#results');
  const status = $('#search-status');
  $('#q').blur();
  $('#results-sec').hidden = false;
  $('#recent-sec').hidden = true;
  status.classList.remove('err');
  if (isUrl(q)) {
    status.textContent = '// ENLACE DIRECTO';
    ul.replaceChildren(resultItem({ title: q, url: q }, 0));
    return;
  }
  pushRecent(q);
  if (mode === 'albums') return searchAlbums(q);
  status.textContent = `// BUSCANDO EN ${sourceName(source)}…`;
  ul.replaceChildren(...skeleton());
  try {
    const res = await (await api(`/search?q=${encodeURIComponent(q)}&src=${source}`)).json();
    status.textContent = `// ${res.length} EN ${sourceName(source)}`;
    if (!res.length) {
      const other = source === 'yt' ? 'sc' : 'yt';
      ul.replaceChildren(el('li', { className: 'noresults' },
        `Nada para «${q}». Prueba con otras palabras o en la otra fuente.`, el('br'),
        el('button', { className: 'ghost', textContent: `BUSCAR EN ${sourceName(other)}`,
          onclick: () => document.querySelector(`.seg [data-src="${other}"]`).click() })));
      return;
    }
    ul.replaceChildren(...res.map((r, i) => resultItem(r, i)));
  } catch (err) {
    ul.replaceChildren();
    status.textContent = '// ERROR: ' + err.message;
    status.classList.add('err');
  }
});

// ---------- Álbumes ----------
// Solo es una búsqueda en YouTube Music: no hay recomendaciones ni historial de escucha.
let albumsFound = [];
let albumAllPaint = null;
async function searchAlbums(q) {
  const ul = $('#results');
  const status = $('#search-status');
  if (source !== 'yt') {
    status.textContent = '// ÁLBUMES';
    ul.replaceChildren(el('li', { className: 'noresults' },
      'Los álbumes se buscan en YouTube Music.', el('br'),
      el('button', { className: 'ghost', textContent: 'BUSCAR EN YOUTUBE', onclick: () => document.querySelector('.seg [data-src="yt"]').click() })));
    return;
  }
  status.textContent = '// BUSCANDO ÁLBUMES…';
  ul.replaceChildren(...skeleton());
  try {
    albumsFound = await (await api(`/albums?q=${encodeURIComponent(q)}`)).json();
    if ($('#q').value.trim() !== q || mode !== 'albums') return; // el usuario ya cambió de búsqueda
    showAlbumList();
  } catch (err) {
    ul.replaceChildren();
    status.textContent = '// ERROR: ' + err.message;
    status.classList.add('err');
  }
}

const albumSub = (a) => [a.kind, a.artist, `${a.tracks.length} ${a.tracks.length === 1 ? 'canción' : 'canciones'}`].filter(Boolean).join(' · ');

function showAlbumList() {
  const ul = $('#results');
  $('#search-status').textContent = `// ${albumsFound.length} ÁLBUMES EN YOUTUBE MUSIC`;
  if (!albumsFound.length) {
    ul.replaceChildren(el('li', { className: 'noresults' }, `No encontré álbumes para «${$('#q').value.trim()}». Prueba con el nombre del artista.`));
    return;
  }
  ul.replaceChildren(...albumsFound.map((a, i) => {
    const li = el('li', { className: 'tr alb' });
    li.append(el('button', { className: 'meta', onclick: () => openFoundAlbum(i) },
      cover(a.thumbnail, 64),
      el('span', { className: 'tx' }, el('span', { className: 't', textContent: a.title }), el('span', { className: 'a', textContent: albumSub(a) })),
      icon('back', 'chev')));
    return li;
  }));
}

function openFoundAlbum(i, push = true) {
  const a = albumsFound[i];
  if (!a) return;
  if (push) history.pushState({ album: i }, '');
  const ul = $('#results');
  $('#search-status').textContent = '// ÁLBUM';
  const tracks = a.tracks.map((t) => ({ ...t, album: a.title, thumbnail: t.thumbnail || a.thumbnail }));
  const all = el('button', { className: 'acc' }, icon('download'), el('span'));
  const paintAll = async () => {
    const pending = [];
    let busy = 0;
    for (const t of tracks) {
      const d = active.get(t.url);
      if (d && d.phase !== 'error') busy++;
      else if (!(await getTrack(t.url))) pending.push(t);
    }
    all.disabled = !pending.length;
    all.querySelector('span').textContent = pending.length ? `Descargar todo (${pending.length})` : busy ? `Descargando ${busy}…` : 'Todo en tu biblioteca';
    all.onclick = () => { pending.forEach((t) => downloadTrack(t)); paintAll(); };
  };
  albumAllPaint = () => { if (all.isConnected) paintAll(); else albumAllPaint = null; };
  const head = el('li', { className: 'albhead' },
    cover(a.thumbnail, 112),
    el('div', {},
      el('span', { className: 'dk', textContent: a.kind.toUpperCase() }),
      el('h2', { textContent: a.title }),
      el('p', { textContent: [a.artist, `${a.tracks.length} canciones`].filter(Boolean).join(' · ') })),
    el('div', { className: 'dact' }, all));
  head.classList.add('dhead');
  const back = el('li', { className: 'albhead' }, el('button', { className: 'lnk albback', onclick: () => history.back() }, icon('back'), 'Álbumes'));
  ul.replaceChildren(back, head, ...tracks.map((t, n) => resultItem(t, n)));
  paintAll();
  scrollTo(0, 0);
}
addEventListener('popstate', (e) => {
  if (mode !== 'albums' || !albumsFound.length || $('#results-sec').hidden) return;
  if (Number.isInteger(e.state?.album)) openFoundAlbum(e.state.album, false);
  else if (document.querySelector('#results .albhead')) showAlbumList();
});

// ---------- Descargas con progreso ----------
// url → { phase, pct, done, total, size, error, ctrl, jobId, confirmUntil }
const active = new Map();
const rowFor = (url) => [...document.querySelectorAll('#results .tr')].find((x) => x.dataset.url === url);

function resultItem(r, i) {
  const li = el('li', { className: 'tr' });
  li.dataset.url = r.url;
  li._r = r;
  li.append(
    el('span', { className: 'meta' },
      el('span', { className: 'n', textContent: pad(i + 1) }),
      cover(r.thumbnail),
      el('span', { className: 'tx' }, el('span', { className: 't', textContent: showTitle(r.title, r.artist), title: r.title }), el('span', { className: 'a' }))),
    el('button', { className: 'dl', onclick: () => onDownloadTap(r) }),
    el('div', { className: 'bar', hidden: true }, el('i')));
  paintRow(li);
  getTrack(r.url).then((t) => { if (t) { li._saved = t; paintRow(li); } });
  return li;
}

function phaseText(d) {
  return {
    queued: 'En cola…',
    preparing: 'Preparando…',
    downloading: d.total ? `Descargando ${mb(d.done)} / ${mb(d.total)}` : `Descargando ${mb(d.done)}`,
    converting: 'Convirtiendo a m4a…',
    transfer: `Guardando en el teléfono · ${mb(d.size)}`,
  }[d.phase] || '';
}

function paintRow(li) {
  const r = li._r;
  const d = active.get(r.url);
  const btn = li.querySelector('.dl');
  const sub = li.querySelector('.a');
  const bar = li.querySelector('.bar');
  btn.replaceChildren();
  sub.classList.remove('err');
  bar.hidden = true;
  bar.classList.remove('indet');
  btn.className = 'dl';

  if (d && d.phase !== 'error') {
    const pct = Math.floor(d.pct);
    bar.hidden = false;
    bar.querySelector('i').style.width = pct + '%';
    if (d.confirmUntil > Date.now()) {
      btn.className = 'dl confirm';
      btn.append(icon('x'));
      btn.ariaLabel = 'Confirmar cancelación';
      sub.textContent = 'TOCA OTRA VEZ PARA CANCELAR';
      return;
    }
    btn.className = 'dl busy' + (d.phase === 'queued' || d.phase === 'preparing' || d.phase === 'converting' ? ' spin' : '');
    btn.style.setProperty('--p', pct);
    btn.textContent = d.phase === 'queued' || d.phase === 'preparing' ? '…' : pct + '%';
    btn.ariaLabel = `Descargando ${pct}%. Toca para cancelar`;
    sub.textContent = phaseText(d).toUpperCase();
    if (d.phase === 'queued' || d.phase === 'preparing' || d.phase === 'converting') bar.classList.add('indet');
    return;
  }
  if (d?.phase === 'error') {
    btn.className = 'dl fail';
    btn.append(icon('retry'));
    btn.ariaLabel = 'Reintentar descarga';
    sub.textContent = 'ERROR: ' + d.error;
    sub.classList.add('err');
    return;
  }
  if (li._saved) {
    btn.className = 'dl done' + (li._justDone ? ' pop' : '');
    li._justDone = false;
    btn.append(icon('check'));
    btn.ariaLabel = 'Ya está en tu biblioteca. Toca para reproducir';
    sub.replaceChildren('EN TU BIBLIOTECA · ', el('b', { textContent: mb(li._saved.size || li._saved.blob.size) }));
    return;
  }
  btn.append(icon('download'));
  // SoundCloud solo deja bajar 30 s de las canciones de pago (Go+): se avisa antes de descargar.
  const preview = /(^|\.)soundcloud\.com\//.test(r.url.replace(/^https?:\/\//, '')) && Math.round(r.duration) === 30;
  btn.ariaLabel = `Descargar ${r.title}${preview ? ', solo vista previa de 30 segundos' : r.duration ? ', ' + estimate(r.duration) : ''}`;
  if (preview) {
    sub.replaceChildren(r.artist ? r.artist + ' · ' : '', el('b', { className: 'warn', textContent: 'SOLO PREVIA 30 s' }));
    return;
  }
  sub.replaceChildren([r.artist, r.duration ? fmt(r.duration) : ''].filter(Boolean).join(' · '));
  if (r.duration) sub.append(' · ', el('b', { textContent: estimate(r.duration) }));
}

function repaint(url) {
  const li = rowFor(url);
  if (li) paintRow(li);
  const n = [...active.values()].filter((d) => d.phase !== 'error').length;
  $('#dl-badge').hidden = !n;
  $('#dl-badge').textContent = n || '';
  paintPill();
  if ($('#dlsheet').open) paintDlSheet();
  albumAllPaint?.();
}

// ---------- Cápsula de descargas ----------
let pillDismissed = false;
let pillCount = 0;
function paintPill() {
  const list = [...active.values()].filter((d) => d.phase !== 'error');
  const pill = $('#dlpill');
  if (list.length > pillCount) pillDismissed = false; // una descarga nueva la vuelve a mostrar
  pillCount = list.length;
  if (!list.length || pillDismissed) { pill.hidden = true; return; }
  const waiting = list.filter((d) => d.phase === 'queued').length;
  const running = list.length - waiting;
  const pct = Math.floor(list.reduce((a, d) => a + d.pct, 0) / list.length);
  const ring = $('#dlpill-ring');
  ring.classList.toggle('spin', list.every((d) => d.phase === 'queued' || d.phase === 'preparing'));
  ring.style.setProperty('--p', pct);
  const text = $('#dlpill-text');
  text.replaceChildren(
    running ? `Descargando ${running} · ` : 'En cola · ',
    el('b', { textContent: pct + '%' }),
  );
  if (waiting && running) text.append(' ', el('small', { textContent: `${waiting} en cola` }));
  pill.ariaLabel = `Descargas: ${running} en curso, ${waiting} en cola, ${pct}%. Toca para verlas`;
  if (pill.hidden) pill.hidden = false;
}
$('#dlpill').onclick = () => { paintDlSheet(); $('#dlsheet').showModal(); };
$('#dls-close').onclick = () => $('#dlsheet').close();
$('#dlsheet').addEventListener('click', (e) => { if (e.target === $('#dlsheet')) $('#dlsheet').close(); });

function paintDlSheet() {
  const sheet = $('#dlsheet');
  const items = [...active.entries()];
  const running = items.filter(([, d]) => d.phase !== 'error').length;
  $('#dls-sub').textContent = running ? `${running} en curso` : 'Nada descargándose';
  const ul = $('#dl-list');
  // Se reutilizan las filas para que las barras no salten al repintar.
  const rows = new Map([...ul.children].map((li) => [li.dataset.url, li]));
  const keep = new Set();
  for (const [url, d] of items) {
    keep.add(url);
    let li = rows.get(url);
    if (!li) {
      const img = d.r.thumbnail ? el('img', { src: light(d.r.thumbnail), alt: '' }) : el('span', { className: 'ph' });
      const bar = el('div', { className: 'dlbar' });
      bar.append(el('i'));
      const btn = el('button', { className: 'ibtn' });
      li = el('li');
      li.dataset.url = url;
      li.append(img, el('div', { className: 'tx' }), btn);
      li.querySelector('.tx').append(el('b', { textContent: showTitle(d.r.title, d.r.artist) }), el('small'), bar);
      ul.append(li);
    }
    const small = li.querySelector('small');
    const bar = li.querySelector('.dlbar');
    const btn = li.querySelector('.ibtn');
    btn.replaceChildren();
    if (d.phase === 'error') {
      small.textContent = 'Error: ' + d.error;
      small.className = 'err';
      bar.hidden = true;
      btn.append(icon('retry'));
      btn.ariaLabel = 'Reintentar';
      btn.onclick = () => downloadTrack(d.r);
    } else {
      const pct = Math.floor(d.pct);
      small.textContent = `${phaseText(d)}${d.phase === 'queued' || d.phase === 'preparing' ? '' : ' · ' + pct + '%'}`;
      small.className = '';
      bar.hidden = false;
      bar.classList.toggle('indet', ['queued', 'preparing', 'converting'].includes(d.phase));
      bar.querySelector('i').style.setProperty('--w', pct);
      btn.append(icon('x'));
      btn.ariaLabel = 'Cancelar descarga';
      btn.onclick = () => cancelDownload(url);
    }
  }
  for (const [url, li] of rows) if (!keep.has(url)) li.remove();
  if (!items.length) {
    ul.replaceChildren(el('li', { className: 'dl-empty', textContent: 'Todas las descargas terminaron.' }));
    setTimeout(() => { if (sheet.open && !active.size) sheet.close(); }, 1200);
  } else ul.querySelector('.dl-empty')?.remove();
}
swipeAway($('#dlpill'), () => { pillDismissed = true; }, { up: true });

function cancelDownload(url) {
  const d = active.get(url);
  if (!d) return;
  d.ctrl.abort();
  if (d.jobId) api(`/jobs/${d.jobId}`, { method: 'DELETE' }).catch(() => {});
  active.delete(url);
  repaint(url);
  toast('Descarga cancelada');
}

function onDownloadTap(r) {
  const d = active.get(r.url);
  if (!d || d.phase === 'error') {
    const saved = rowFor(r.url)?._saved;
    if (saved) return playId(saved.id);
    return downloadTrack(r);
  }
  // Cancelar pide confirmación (dos toques) para evitar toques accidentales.
  if (d.confirmUntil > Date.now()) return cancelDownload(r.url);
  d.confirmUntil = Date.now() + 3000;
  repaint(r.url);
  setTimeout(() => repaint(r.url), 3100);
}

async function downloadTrack(r) {
  const d = { r, phase: 'queued', pct: 0, done: 0, total: 0, size: 0, ctrl: new AbortController(), confirmUntil: 0 };
  active.set(r.url, d);
  repaint(r.url);
  const update = (patch) => { Object.assign(d, patch); repaint(r.url); };
  const { signal } = d.ctrl;
  try {
    const { id } = await (await api('/jobs', {
      method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: r.url }),
    })).json();
    d.jobId = id;

    // 1) El servidor descarga y convierte: 0–90 %.
    let st;
    for (;;) {
      st = await (await api(`/jobs/${id}`, { signal })).json();
      if (st.state === 'error') throw new Error(st.error || 'falló la descarga');
      if (st.state === 'ready') break;
      // Hasta el primer byte, YouTube/SoundCloud preparan el enlace (5–15 s): no es un 0 % parado.
      if (st.state === 'downloading' && !st.done) update({ phase: 'preparing', pct: 0 });
      else if (st.state === 'downloading') update({ phase: 'downloading', pct: Math.max(d.pct, st.percent * 0.9), done: st.done, total: st.total });
      else if (st.state === 'converting') update({ phase: 'converting', pct: 90 });
      await sleep(POLL_MS);
    }

    // 2) El teléfono recibe el archivo: 90–100 %.
    update({ phase: 'transfer', pct: 90, size: st.size });
    const resp = await api(`/jobs/${id}/file`, { signal });
    const total = Number(resp.headers.get('content-length')) || st.size || 0;
    const reader = resp.body.getReader();
    const chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      got += value.length;
      if (total) update({ pct: 90 + (got / total) * 10 });
    }
    const blob = new Blob(chunks, { type: 'audio/mp4' });
    api(`/jobs/${id}`, { method: 'DELETE' }).catch(() => {});

    const duration = (await probeDuration(blob)) || r.duration || 0;
    const track = {
      id: r.url,
      title: st.title || r.title,
      artist: st.artist || r.artist || '',
      album: st.album || r.album || '',
      peaks: await computePeaks(blob, duration),
      thumbnail: r.thumbnail || '',
      duration,
      size: blob.size,
      blob,
      added: Date.now(),
    };
    await putTrack(track);
    active.delete(r.url);
    freshId = track.id;
    setTimeout(() => { if (freshId === track.id) freshId = null; }, 2500);
    const saved = autosave() ? await autoSave(track) : (await renderLibrary(), false);
    const li = rowFor(r.url);
    if (li) { li._saved = track; li._justDone = true; }
    repaint(r.url);
    const shortT = showTitle(track.title, track.artist);
    const name = shortT.length > 38 ? shortT.slice(0, 36).trim() + '…' : shortT;
    if (pendingSaves.length) toastPending();
    else toast(`${name} · ${mb(blob.size)}${saved ? ' · también en Descargas' : ''}`, { label: 'ESCUCHAR', run: () => playId(track.id) }, 5000, true);
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (d.jobId) api(`/jobs/${d.jobId}`, { method: 'DELETE' }).catch(() => {});
    update({ phase: 'error', error: err.message });
  }
}

function probeDuration(blob) {
  return new Promise((resolve) => {
    const a = new Audio();
    const url = URL.createObjectURL(blob);
    const done = (v) => { URL.revokeObjectURL(url); resolve(v); };
    a.onloadedmetadata = () => done(a.duration);
    a.onerror = () => done(0);
    a.src = url;
  });
}

// Forma de onda real (energía RMS por tramo). Se omite en audios muy largos para no gastar memoria.
async function computePeaks(blob, duration) {
  if (!duration || duration > 900) return null;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    ctx.close();
    const data = buf.getChannelData(0);
    const step = Math.floor(data.length / WAVE_BARS);
    const peaks = [];
    for (let b = 0; b < WAVE_BARS; b++) {
      let sum = 0, n = 0;
      for (let i = b * step, end = i + step; i < end; i += 16, n++) sum += data[i] * data[i];
      peaks.push(Math.sqrt(sum / (n || 1)));
    }
    const top = Math.max(...peaks) || 1, low = Math.min(...peaks);
    return peaks.map((p) => +(0.12 + 0.88 * ((p - low) / (top - low || 1)) ** 1.6).toFixed(3));
  } catch {
    return null;
  }
}
function fallbackPeaks(id) {
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return Array.from({ length: WAVE_BARS }, () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    return 0.25 + ((h >>> 0) % 1000) / 1600;
  });
}

// ---------- Reproductor ----------
let current = null;
let objectUrl = null;
let shuffle = localStorage.getItem('wm-shuffle') === '1';
let repeat = localStorage.getItem('wm-repeat') || 'off'; // off | all | one
let played = [];
let bars = [];
let lit = -1; // canciones anteriores (para ⏮)
let queue = []; // ids del contexto donde empezó (biblioteca, álbum, lista, favoritos)
function queueIds() {
  const ids = queue.filter((id) => library.some((t) => t.id === id));
  return ids.length ? ids : library.map((t) => t.id);
}

async function playId(id, { pushHistory = true, autoplay = true, at = 0, queue: q } = {}) {
  const t = await getTrack(id);
  if (!t) return;
  if (q) queue = q;
  if (pushHistory && current && current.id !== id) played.push(current.id);
  current = t;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(t.blob);
  audio.src = objectUrl;
  if (at) audio.addEventListener('loadedmetadata', () => { audio.currentTime = at; }, { once: true });
  if (autoplay) audio.play().catch(() => {});
  updateNowPlaying();
  saveSession();
  if (!t.peaks && t.duration <= 900) {
    computePeaks(t.blob, t.duration).then((peaks) => {
      if (!peaks) return;
      t.peaks = peaks;
      putTrack(t);
      if (current?.id === t.id) renderWave(peaks);
    });
  }

}

// Volver donde lo dejaste al reabrir la app.
function saveSession() {
  if (current) localStorage.setItem('wm-last', JSON.stringify({ id: current.id, t: Math.floor(audio.currentTime || 0) }));
}

function updatePosLabel() {
  const ids = queueIds();
  const i = ids.indexOf(current?.id);
  $('#p-pos').textContent = i >= 0 ? `${pad(i + 1)}/${pad(ids.length)}` : 'REPRODUCIENDO';
}

function updateNowPlaying() {
  const t = current;
  $('#mini').hidden = !t;
  document.querySelectorAll('.list .tr[data-id]').forEach((li) => li.classList.toggle('on', li.dataset.id === t?.id));
  syncFav();
  renderHero();
  if (!t) { $('#player').hidden = true; return; }
  const img = $('#player-cover');
  for (const im of [img, $('#mini-cover')]) {
    const src = t.thumbnail ? light(t.thumbnail) : '';
    if (im.getAttribute('src') === src) continue;
    im.onload = () => anim(im, [{ opacity: 0 }, { opacity: 1 }], 250);
    im.onerror = () => im.removeAttribute('src');
    if (src) im.src = src; else im.removeAttribute('src');
  }
  const shown = showTitle(t.title, t.artist);
  $('#player-title').textContent = shown;
  marquee($('#mini-title'), shown);
  const size = t.size || t.blob.size;
  const kbps = t.duration ? Math.round((size * 8) / t.duration / 1000) : 0;
  $('#player-sub').textContent = `${t.artist || 'Desconocido'} · m4a${kbps ? ` · ${kbps} kbps` : ''} · ${mb(size)}`;
  $('#mini-sub').textContent = t.artist || '—';
  $('#mini-dur').textContent = fmt(t.duration);
  updatePosLabel();
  renderWave(t.peaks || fallbackPeaks(t.id));

  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: showTitle(t.title, t.artist),
      artist: t.artist || '',
      album: t.album || 'Widget Music',
      artwork: t.thumbnail ? [{ src: light(t.thumbnail), sizes: '500x500' }] : [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  }
}

function renderWave(peaks) {
  bars = peaks.map((p) => {
    const b = el('i');
    b.style.height = Math.max(8, Math.round(p * 100)) + '%';
    return b;
  });
  $('#wave').replaceChildren(...bars);
  lit = -1;
  paintProgress();
}

function paintProgress(ratio = audio.duration ? audio.currentTime / audio.duration : 0) {
  const n = Math.round(ratio * bars.length);
  if (n !== lit) {
    bars.forEach((b, i) => b.classList.toggle('p', i < n));
    lit = n;
  }
  $('#wave').ariaValueNow = String(Math.round(ratio * 100));
  $('#wave').ariaValueText = `${fmt(ratio * (audio.duration || 0))} de ${fmt(audio.duration)}`;
}

function next(auto = false) {
  const ids = queueIds();
  if (!ids.length) return;
  if (auto && repeat === 'one') { audio.currentTime = 0; audio.play(); return; }
  let i;
  if (shuffle && ids.length > 1) {
    do i = Math.floor(Math.random() * ids.length); while (ids[i] === current?.id);
  } else {
    i = ids.indexOf(current?.id) + 1;
    if (i >= ids.length) {
      if (auto && repeat === 'off') return;
      i = 0;
    }
  }
  playId(ids[i]);
}

function prev(force = false) {
  if (!force && audio.currentTime > 3) { audio.currentTime = 0; return; }
  const last = played.pop();
  if (last) return playId(last, { pushHistory: false });
  const ids = queueIds();
  const i = ids.indexOf(current?.id);
  if (ids.length) playId(ids[(i - 1 + ids.length) % ids.length], { pushHistory: false });
}

function togglePlay() {
  if (!current) { if (library.length) playId(library[0].id, { queue: library.map((t) => t.id) }); return; }
  audio.paused ? audio.play() : audio.pause();
}

function renderModes() {
  $('#shuffle').classList.toggle('on', shuffle);
  $('#shuffle').setAttribute('aria-pressed', String(shuffle));
  $('#repeat').classList.toggle('on', repeat !== 'off');
  $('#repeat').classList.toggle('one', repeat === 'one');
  $('#repeat').ariaLabel = { off: 'Repetir: no', all: 'Repetir: todas', one: 'Repetir: una' }[repeat];
}

$('#mini-play').onclick = togglePlay;
$('#mini-next').onclick = () => next();
function flipFrames(from, to) {
  const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
  if (!a.width || !b.width) return null;
  const dx = a.left + a.width / 2 - (b.left + b.width / 2), dy = a.top + a.height / 2 - (b.top + b.height / 2);
  return [{ transform: `translate(${dx}px, ${dy}px) scale(${a.width / b.width})` }, { transform: 'none' }];
}
$('#mini-open').onclick = () => {
  const p = $('#player');
  p.hidden = false;
  anim(p, [{ opacity: 0, transform: 'translateY(24px)' }, { opacity: 1, transform: 'none' }], 280);
  const f = flipFrames($('#mini-cover'), $('#player-cover'));
  if (f) anim($('#player-cover'), f, 280);
  $('#player-close').focus();
  // Un paso en el historial: "atrás" (gesto, botón o comando de voz) cierra el reproductor y no sale de la app.
  if (!history.state?.player) history.pushState({ player: 1 }, '');
};
function closePlayer() {
  const p = $('#player');
  if (p.hidden) return;
  const f = flipFrames($('#mini-cover'), $('#player-cover'));
  const a = anim(p, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(24px)' }], 220);
  if (f) anim($('#player-cover'), [...f].reverse(), 220);
  const done = () => { p.hidden = true; $('#mini-open').focus(); };
  if (a) a.onfinish = done; else done();
}
$('#player-close').onclick = () => { if (history.state?.player) history.back(); else closePlayer(); };
addEventListener('popstate', () => { if (!$('#player').hidden) closePlayer(); });
$('#p-list').onclick = () => { if (current) openPick(library.find((t) => t.id === current.id) || current); };
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#player').hidden && !$('#sheet').open) $('#player-close').click(); });
$('#play').onclick = togglePlay;
$('#next').onclick = () => next();
$('#prev').onclick = () => prev();

// Deslizar la portada: a la izquierda, siguiente; a la derecha, anterior.
{
  const cover = $('#player-cover');
  let sx = null, sy = 0, dx = 0;
  cover.addEventListener('pointerdown', (e) => { sx = e.clientX; sy = e.clientY; dx = 0; cover.setPointerCapture(e.pointerId); });
  cover.addEventListener('pointermove', (e) => {
    if (sx === null) return;
    dx = e.clientX - sx;
    if (Math.abs(e.clientY - sy) > Math.abs(dx)) return;
    cover.style.transform = `translateX(${dx}px) rotate(${dx / 40}deg)`;
    cover.style.opacity = String(1 - Math.min(Math.abs(dx) / 400, 0.5));
  });
  const end = () => {
    if (sx === null) return;
    sx = null;
    const go = Math.abs(dx) > 70 ? (dx < 0 ? 1 : -1) : 0;
    const from = { transform: cover.style.transform || 'none', opacity: cover.style.opacity || '1' };
    cover.style.transform = cover.style.opacity = '';
    if (!go) { anim(cover, [from, { transform: 'none', opacity: 1 }], 180); return; }
    if (go > 0) next(); else prev(true);
    anim(cover, [{ transform: `translateX(${-go * 60}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], 220);
  };
  cover.addEventListener('pointerup', end);
  cover.addEventListener('pointercancel', end);
}
$('#shuffle').onclick = () => {
  shuffle = !shuffle;
  localStorage.setItem('wm-shuffle', shuffle ? '1' : '0');
  renderModes();
  toast(shuffle ? 'Aleatorio: sí' : 'Aleatorio: no', null, 1500);
};
$('#repeat').onclick = () => {
  repeat = { off: 'all', all: 'one', one: 'off' }[repeat];
  localStorage.setItem('wm-repeat', repeat);
  renderModes();
  toast({ off: 'Repetir: no', all: 'Repetir: todas', one: 'Repetir: una' }[repeat], null, 1500);
};

// Arrastrar sobre la onda para moverse por la canción.
const wave = $('#wave');
let dragging = false;
const ratioAt = (x) => {
  const r = wave.getBoundingClientRect();
  return Math.min(1, Math.max(0, (x - r.left) / r.width));
};
wave.addEventListener('pointerdown', (e) => {
  if (!audio.duration) return;
  dragging = true;
  wave.setPointerCapture(e.pointerId);
  paintProgress(ratioAt(e.clientX));
});
wave.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const r = ratioAt(e.clientX);
  paintProgress(r);
  $('#t-cur').textContent = fmt(r * audio.duration);
});
wave.addEventListener('pointerup', (e) => {
  if (!dragging) return;
  dragging = false;
  audio.currentTime = ratioAt(e.clientX) * audio.duration;
});
wave.addEventListener('keydown', (e) => {
  if (!audio.duration) return;
  if (e.key === 'ArrowRight') audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
  if (e.key === 'ArrowLeft') audio.currentTime = Math.max(0, audio.currentTime - 5);
});

// Barra del mini-reproductor: tocar o arrastrar para adelantar/retroceder.
const miniSeek = $('#mini-seek');
let miniDrag = false;
function paintMini(ratio) {
  $('#mini-progress').style.width = ratio * 100 + '%';
  miniSeek.querySelector('b').style.left = ratio * 100 + '%';
  $('#mini-cur').textContent = fmt(ratio * (audio.duration || 0));
  miniSeek.ariaValueNow = String(Math.round(ratio * 100));
  miniSeek.ariaValueText = `${fmt(ratio * (audio.duration || 0))} de ${fmt(audio.duration)}`;
}
const miniRatio = (x) => {
  const r = miniSeek.getBoundingClientRect();
  return Math.min(1, Math.max(0, (x - r.left) / r.width));
};
miniSeek.addEventListener('pointerdown', (e) => {
  if (!audio.duration) return;
  miniDrag = true;
  miniSeek.classList.add('drag');
  miniSeek.setPointerCapture(e.pointerId);
  paintMini(miniRatio(e.clientX));
});
miniSeek.addEventListener('pointermove', (e) => { if (miniDrag) paintMini(miniRatio(e.clientX)); });
const endMini = (e, commit) => {
  if (!miniDrag) return;
  miniDrag = false;
  miniSeek.classList.remove('drag');
  if (commit) audio.currentTime = miniRatio(e.clientX) * audio.duration;
  else paintMini(audio.currentTime / audio.duration);
};
miniSeek.addEventListener('pointerup', (e) => endMini(e, true));
miniSeek.addEventListener('pointercancel', (e) => endMini(e, false));
miniSeek.addEventListener('keydown', (e) => {
  if (!audio.duration) return;
  const step = { ArrowRight: 10, ArrowUp: 10, ArrowLeft: -10, ArrowDown: -10 }[e.key];
  if (e.key === 'Home') audio.currentTime = 0;
  else if (e.key === 'End') audio.currentTime = audio.duration - 1;
  else if (step) audio.currentTime = Math.min(audio.duration, Math.max(0, audio.currentTime + step));
  else return;
  e.preventDefault();
});

// Volumen de la app (se suma al volumen del teléfono). iPhone no deja cambiarlo desde una web: allí se oculta.
const volEl = $('#vol');
let volDrag = false;
const volumeWorks = (() => { const a = new Audio(); a.volume = 0.5; return a.volume === 0.5; })();
if (!volumeWorks) $('#vol-row').hidden = true;
audio.volume = Math.min(1, Math.max(0, Number(localStorage.getItem('wm-vol') ?? 1)));
function paintVol() {
  const v = audio.muted ? 0 : audio.volume;
  const pct = Math.round(v * 100);
  $('#vol-fill').style.width = pct + '%';
  volEl.querySelector('b').style.left = pct + '%';
  $('#vol-pct').textContent = pct + '%';
  volEl.ariaValueNow = String(pct);
  volEl.ariaValueText = audio.muted ? 'Silenciado' : `${pct} %`;
  const off = audio.muted || v === 0;
  setIcon($('#mute'), off ? 'vol-off' : 'vol');
  $('#mute').classList.toggle('off', off);
  $('#mute').setAttribute('aria-pressed', String(audio.muted));
  $('#mute').ariaLabel = audio.muted ? 'Quitar silencio' : 'Silenciar';
}
function setVol(v) {
  audio.volume = Math.min(1, Math.max(0, v));
  audio.muted = false;
  localStorage.setItem('wm-vol', String(audio.volume));
}
const volRatio = (x) => {
  const r = volEl.getBoundingClientRect();
  return Math.min(1, Math.max(0, (x - r.left) / r.width));
};
volEl.addEventListener('pointerdown', (e) => {
  volDrag = true;
  volEl.classList.add('drag');
  volEl.setPointerCapture(e.pointerId);
  setVol(volRatio(e.clientX));
});
volEl.addEventListener('pointermove', (e) => { if (volDrag) setVol(volRatio(e.clientX)); });
const endVol = () => { volDrag = false; volEl.classList.remove('drag'); };
volEl.addEventListener('pointerup', endVol);
volEl.addEventListener('pointercancel', endVol);
volEl.addEventListener('keydown', (e) => {
  const step = { ArrowRight: 0.05, ArrowUp: 0.05, ArrowLeft: -0.05, ArrowDown: -0.05 }[e.key];
  if (e.key === 'Home') setVol(0);
  else if (e.key === 'End') setVol(1);
  else if (step) setVol(audio.volume + step);
  else return;
  e.preventDefault();
});
$('#mute').onclick = () => {
  if (!audio.muted && audio.volume === 0) setVol(0.5);
  else audio.muted = !audio.muted;
};
audio.addEventListener('volumechange', paintVol);
paintVol();

let lastSaved = 0;
audio.addEventListener('timeupdate', () => {
  const p = audio.duration ? audio.currentTime / audio.duration : 0;
  if (!miniDrag) paintMini(p);
  $('#mini-dur').textContent = fmt(audio.duration);
  if (!dragging) {
    paintProgress(p);
    $('#t-cur').textContent = fmt(audio.currentTime);
  }
  $('#t-dur').textContent = fmt(audio.duration);
  if (Date.now() - lastSaved > 5000) { lastSaved = Date.now(); saveSession(); }
  if ('mediaSession' in navigator && audio.duration && navigator.mediaSession.setPositionState) {
    try {
      navigator.mediaSession.setPositionState({ duration: audio.duration, position: audio.currentTime, playbackRate: audio.playbackRate });
    } catch {}
  }
});
const syncPlayIcon = () => {
  const name = audio.paused ? 'play' : 'pause';
  document.body.classList.toggle('playing', !audio.paused);
  setIcon($('#play'), name);
  setIcon($('#mini-play'), name);
  $('#play').ariaLabel = $('#mini-play').ariaLabel = audio.paused ? 'Reproducir' : 'Pausar';
  if ($('#hero-play') && current) renderHero();
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
};
audio.addEventListener('play', syncPlayIcon);
audio.addEventListener('pause', () => { syncPlayIcon(); saveSession(); });
audio.addEventListener('ended', () => next(true));

if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  const set = (a, fn) => { try { ms.setActionHandler(a, fn); } catch {} };
  set('play', () => audio.play());
  set('pause', () => audio.pause());
  set('nexttrack', () => next());
  set('previoustrack', prev);
  set('seekto', (d) => { audio.currentTime = d.seekTime; });
  set('seekbackward', (d) => { audio.currentTime = Math.max(0, audio.currentTime - (d.seekOffset || 10)); });
  set('seekforward', (d) => { audio.currentTime = Math.min(audio.duration, audio.currentTime + (d.seekOffset || 10)); });
}

// ---------- Inicio ----------
go();
renderNet();
checkServer();
renderSource();
renderModes();
renderRecent();
renderLibrary().then(() => {
  const last = JSON.parse(localStorage.getItem('wm-last') || 'null');
  if (last && library.some((t) => t.id === last.id)) playId(last.id, { autoplay: false, at: last.t, pushHistory: false });
});
if (!getToken()) openSettings('Para empezar, pega el token de tu servidor. Está en el archivo .env (WM_TOKEN).');
if ('serviceWorker' in navigator) {
  // Si llega una versión nueva de la app, recarga una vez para no quedar a medias.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
}

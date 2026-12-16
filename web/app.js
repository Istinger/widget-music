const $ = (s) => document.querySelector(s);
const audio = $('#audio');

// ---------- Token / API ----------
const getToken = () => localStorage.getItem('wm-token') || '';

function openSettings(msg) {
  if (msg) $('#settings-msg').textContent = msg;
  $('#token').value = getToken();
  if (!$('#settings').open) $('#settings').showModal();
}

$('#settings-btn').onclick = () => openSettings('Pega el token del servidor (WM_TOKEN).');
$('#settings-form').addEventListener('submit', () => {
  localStorage.setItem('wm-token', $('#token').value.trim());
});

async function api(path, opts = {}) {
  const r = await fetch('/api' + path, {
    ...opts,
    headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + getToken() },
  });
  if (r.status === 401) {
    openSettings('Token inválido o vacío. Pégalo de nuevo.');
    throw new Error('Token inválido');
  }
  if (!r.ok) throw new Error((await r.text()) || r.statusText);
  return r;
}

// ---------- IndexedDB ----------
const dbp = new Promise((resolve, reject) => {
  const req = indexedDB.open('widget-music', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('tracks', { keyPath: 'id' });
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function store(mode, fn) {
  const db = await dbp;
  return new Promise((resolve, reject) => {
    const t = db.transaction('tracks', mode);
    const req = fn(t.objectStore('tracks'));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = () => reject(t.error);
  });
}
const allTracks = () => store('readonly', (s) => s.getAll());
const getTrack = (id) => store('readonly', (s) => s.get(id));
const putTrack = (t) => store('readwrite', (s) => s.put(t));
const delTrack = (id) => store('readwrite', (s) => s.delete(id));

navigator.storage?.persist?.();

// ---------- Utilidades ----------
const fmt = (sec) => {
  if (!isFinite(sec) || sec < 0) return '0:00';
  sec = Math.floor(sec);
  const m = Math.floor(sec / 60), s = String(sec % 60).padStart(2, '0');
  return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${s}` : `${m}:${s}`;
};
const mb = (bytes) => (bytes / 1048576).toFixed(1) + ' MB';

function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null) e.append(c);
  return e;
}
function cover(src) {
  const img = el('img', { alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
  if (src) {
    img.src = src;
    img.onerror = () => img.removeAttribute('src');
  }
  return img;
}

// ---------- Pestañas ----------
document.querySelectorAll('.tabs button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('.tabs button, .tab').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    $('#tab-' + b.dataset.tab).classList.add('active');
    if (b.dataset.tab === 'search') $('#q').focus();
  };
});

// ---------- Biblioteca ----------
let library = [];

async function renderLibrary() {
  library = (await allTracks()).sort((a, b) => b.added - a.added);
  const ul = $('#library');
  ul.replaceChildren();
  let total = 0;
  for (const t of library) {
    total += t.blob.size;
    const tap = el('button', { className: 'tap', onclick: () => playId(t.id) },
      cover(t.thumbnail),
      el('div', { className: 'meta' },
        el('div', { className: 'title', textContent: t.title }),
        el('div', { className: 'artist', textContent: [t.artist, fmt(t.duration)].filter(Boolean).join(' · ') })));
    const del = el('button', { className: 'del', textContent: '✕', ariaLabel: 'Borrar' });
    del.onclick = async () => {
      if (!confirm(`¿Borrar "${t.title}"?`)) return;
      await delTrack(t.id);
      renderLibrary();
    };
    const li = el('li', { className: 'item' + (t.id === current?.id ? ' playing' : '') }, tap, del);
    li.dataset.id = t.id;
    ul.append(li);
  }
  $('#library-empty').hidden = library.length > 0;
  $('#library-info').textContent = library.length ? `${library.length} canciones · ${mb(total)}` : '';
}

// ---------- Búsqueda y descarga ----------
const isUrl = (s) => /^https?:\/\//i.test(s.trim());

$('#search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#q').value.trim();
  const ul = $('#results');
  ul.replaceChildren();
  if (isUrl(q)) {
    ul.append(resultItem({ title: q, url: q }));
    $('#search-status').textContent = 'Enlace directo';
    return;
  }
  $('#search-status').textContent = 'Buscando…';
  try {
    const res = await (await api(`/search?q=${encodeURIComponent(q)}&src=${$('#src').value}`)).json();
    $('#search-status').textContent = res.length ? `${res.length} resultados` : 'Sin resultados';
    res.forEach((r) => ul.append(resultItem(r)));
  } catch (err) {
    $('#search-status').textContent = 'Error: ' + err.message;
  }
});

function resultItem(r) {
  const btn = el('button', { className: 'dl', textContent: '⬇' });
  getTrack(r.url).then((t) => { if (t) { btn.textContent = '✓'; btn.disabled = true; } });
  btn.onclick = () => downloadTrack(r, btn);
  return el('li', { className: 'item' },
    cover(r.thumbnail),
    el('div', { className: 'meta' },
      el('div', { className: 'title', textContent: r.title }),
      el('div', { className: 'artist', textContent: [r.artist, r.duration ? fmt(r.duration) : ''].filter(Boolean).join(' · ') })),
    btn);
}

async function downloadTrack(r, btn) {
  btn.disabled = true;
  btn.textContent = '…';
  try {
    const resp = await api('/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: r.url }),
    });
    const blob = await resp.blob();
    const dec = (h) => { const v = resp.headers.get(h); return v ? decodeURIComponent(v) : null; };
    const duration = await probeDuration(blob);
    await putTrack({
      id: r.url,
      title: dec('x-title') || r.title,
      artist: dec('x-artist') || r.artist || '',
      thumbnail: r.thumbnail || '',
      duration: duration || r.duration || 0,
      blob,
      added: Date.now(),
    });
    btn.textContent = '✓';
    renderLibrary();
  } catch (err) {
    btn.disabled = false;
    btn.textContent = '⬇';
    alert('No se pudo descargar: ' + err.message);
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

// ---------- Reproductor ----------
let current = null;
let objectUrl = null;
let shuffle = localStorage.getItem('wm-shuffle') === '1';
let repeat = localStorage.getItem('wm-repeat') || 'off'; // off | all | one
let history = [];

async function playId(id, { pushHistory = true } = {}) {
  const t = await getTrack(id);
  if (!t) return;
  if (pushHistory && current) history.push(current.id);
  current = t;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(t.blob);
  audio.src = objectUrl;
  await audio.play().catch(() => {});
  updateNowPlaying();
}

function updateNowPlaying() {
  const t = current;
  $('#mini').hidden = !t;
  if (!t) return;
  for (const [img, src] of [[$('#mini-cover'), t.thumbnail], [$('#player-cover'), t.thumbnail]]) {
    if (src) { img.src = src; img.onerror = () => img.removeAttribute('src'); } else img.removeAttribute('src');
  }
  $('#mini-title').textContent = $('#player-title').textContent = t.title;
  $('#mini-artist').textContent = $('#player-artist').textContent = t.artist || '';
  document.querySelectorAll('#library .item').forEach((li) => li.classList.toggle('playing', li.dataset.id === t.id));

  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist || '',
      album: 'Widget Music',
      artwork: t.thumbnail ? [{ src: t.thumbnail, sizes: '480x360' }] : [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  }
}

function indexOfCurrent() {
  return library.findIndex((t) => t.id === current?.id);
}

function next(auto = false) {
  if (!library.length) return;
  if (auto && repeat === 'one') { audio.currentTime = 0; audio.play(); return; }
  let i;
  if (shuffle && library.length > 1) {
    do i = Math.floor(Math.random() * library.length); while (library[i].id === current?.id);
  } else {
    i = indexOfCurrent() + 1;
    if (i >= library.length) {
      if (auto && repeat === 'off') return;
      i = 0;
    }
  }
  playId(library[i].id);
}

function prev() {
  if (audio.currentTime > 3) { audio.currentTime = 0; return; }
  const last = history.pop();
  if (last) return playId(last, { pushHistory: false });
  const i = indexOfCurrent();
  if (library.length) playId(library[(i - 1 + library.length) % library.length].id, { pushHistory: false });
}

function togglePlay() {
  if (!current) { if (library.length) playId(library[0].id); return; }
  audio.paused ? audio.play() : audio.pause();
}

function renderModes() {
  $('#shuffle').classList.toggle('on', shuffle);
  $('#repeat').classList.toggle('on', repeat !== 'off');
  $('#repeat').classList.toggle('one', repeat === 'one');
}

$('#mini-play').onclick = (e) => { e.stopPropagation(); togglePlay(); };
$('#mini-next').onclick = (e) => { e.stopPropagation(); next(); };
$('#mini').onclick = () => { $('#player').hidden = false; };
$('#player-close').onclick = () => { $('#player').hidden = true; };
$('#play').onclick = togglePlay;
$('#next').onclick = () => next();
$('#prev').onclick = prev;
$('#shuffle').onclick = () => { shuffle = !shuffle; localStorage.setItem('wm-shuffle', shuffle ? '1' : '0'); renderModes(); };
$('#repeat').onclick = () => {
  repeat = { off: 'all', all: 'one', one: 'off' }[repeat];
  localStorage.setItem('wm-repeat', repeat);
  renderModes();
};

let seeking = false;
$('#seek').addEventListener('input', () => { seeking = true; $('#t-cur').textContent = fmt(($('#seek').value / 1000) * audio.duration); });
$('#seek').addEventListener('change', () => { audio.currentTime = ($('#seek').value / 1000) * audio.duration; seeking = false; });

audio.addEventListener('timeupdate', () => {
  const p = audio.duration ? audio.currentTime / audio.duration : 0;
  $('#mini-progress').style.width = p * 100 + '%';
  if (!seeking) {
    $('#seek').value = Math.round(p * 1000);
    $('#t-cur').textContent = fmt(audio.currentTime);
  }
  $('#t-dur').textContent = fmt(audio.duration);
  if ('mediaSession' in navigator && audio.duration && navigator.mediaSession.setPositionState) {
    try {
      navigator.mediaSession.setPositionState({ duration: audio.duration, position: audio.currentTime, playbackRate: audio.playbackRate });
    } catch {}
  }
});
const syncPlayIcon = () => {
  const icon = audio.paused ? '▶' : '⏸';
  $('#play').textContent = $('#mini-play').textContent = icon;
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = audio.paused ? 'paused' : 'playing';
};
audio.addEventListener('play', syncPlayIcon);
audio.addEventListener('pause', syncPlayIcon);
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
renderModes();
renderLibrary();
if (!getToken()) openSettings('Primero pega el token del servidor (WM_TOKEN).');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');

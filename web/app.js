const $ = (s) => document.querySelector(s);
const audio = $('#audio');
const WAVE_BARS = 48;

// ---------- Token / API ----------
const getToken = () => localStorage.getItem('wm-token') || '';

function openSettings(msg) {
  if (msg) $('#settings-msg').textContent = msg;
  $('#token').value = getToken();
  if (!$('#settings').open) $('#settings').showModal();
}
$('#settings-btn').onclick = () => openSettings('Pega el token del servidor (WM_TOKEN).');
$('#settings-form').addEventListener('submit', () => localStorage.setItem('wm-token', $('#token').value.trim()));

async function api(path, opts = {}) {
  const r = await fetch('/api' + path, {
    ...opts,
    headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + getToken() },
  });
  if (r.status === 401) {
    openSettings('Token inválido o vacío. Pégalo de nuevo.');
    throw new Error('token inválido');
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
const pad = (n) => String(n).padStart(2, '0');
const fmt = (sec) => {
  if (!isFinite(sec) || sec < 0) return '00:00';
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
};
const size = (bytes) => (bytes >= 1e9 ? (bytes / 1073741824).toFixed(1) + 'GB' : Math.round(bytes / 1048576) + 'MB');

function el(tag, props = {}, ...children) {
  const e = Object.assign(document.createElement(tag), props);
  for (const c of children) if (c != null) e.append(c);
  return e;
}
function icon(name, cls = '') {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', ('i ' + cls).trim());
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}
const setIcon = (btn, name) => btn.querySelector('use').setAttribute('href', '#i-' + name);
function cover(src) {
  const img = el('img', { alt: '', loading: 'lazy', referrerPolicy: 'no-referrer' });
  if (src) {
    img.src = src;
    img.onerror = () => img.removeAttribute('src');
  }
  return img;
}

// ---------- Estado de conexión ----------
function renderNet() {
  const b = $('#st-net');
  b.textContent = navigator.onLine ? 'ON' : 'OFF';
  b.classList.toggle('off', !navigator.onLine);
}
addEventListener('online', renderNet);
addEventListener('offline', renderNet);

// ---------- Biblioteca ----------
let library = [];

async function renderLibrary() {
  library = (await allTracks()).sort((a, b) => b.added - a.added);
  const ul = $('#library');
  ul.replaceChildren();
  let total = 0;
  library.forEach((t, i) => {
    total += t.blob.size;
    const meta = el('button', { className: 'meta', onclick: () => playId(t.id) },
      el('span', { className: 'n', textContent: pad(i + 1) }),
      cover(t.thumbnail),
      el('span', { className: 'tx' },
        el('div', { className: 't', textContent: t.title }),
        el('div', { className: 'a', textContent: t.artist || '—' })),
      el('span', { className: 'd', textContent: fmt(t.duration) }));
    const del = el('button', { className: 'x', ariaLabel: 'Borrar', onclick: async () => {
      if (!confirm(`¿Borrar "${t.title}"?`)) return;
      await delTrack(t.id);
      renderLibrary();
    } }, icon('x', 's'));
    const li = el('li', { className: 'tr' + (t.id === current?.id ? ' on' : '') }, meta, del);
    li.dataset.id = t.id;
    ul.append(li);
  });
  $('#library-empty').hidden = library.length > 0;
  $('#st-count').textContent = pad(library.length);
  $('#st-size').textContent = size(total);
  if (current) updatePosLabel();
}

// ---------- Búsqueda y descarga ----------
const isUrl = (s) => /^https?:\/\//i.test(s.trim());

$('#src').onclick = () => {
  const b = $('#src');
  b.dataset.src = b.dataset.src === 'yt' ? 'sc' : 'yt';
  b.textContent = b.dataset.src.toUpperCase();
  b.ariaLabel = 'Fuente: ' + (b.dataset.src === 'yt' ? 'YouTube' : 'SoundCloud');
};
$('#clear').onclick = () => {
  $('#results-sec').hidden = true;
  $('#results').replaceChildren();
  $('#q').value = '';
};

$('#search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#q').value.trim();
  const ul = $('#results');
  const status = $('#search-status');
  $('#q').blur();
  ul.replaceChildren();
  $('#results-sec').hidden = false;
  status.classList.remove('err');
  if (isUrl(q)) {
    status.textContent = '// ENLACE DIRECTO';
    ul.append(resultItem({ title: q, url: q }, 0));
    return;
  }
  status.textContent = '// BUSCANDO...';
  try {
    const res = await (await api(`/search?q=${encodeURIComponent(q)}&src=${$('#src').dataset.src}`)).json();
    status.textContent = `// RESULTADOS (${res.length})`;
    res.forEach((r, i) => ul.append(resultItem(r, i)));
  } catch (err) {
    status.textContent = '// ERROR: ' + err.message;
    status.classList.add('err');
  }
});

function resultItem(r, i) {
  const btn = el('button', { className: 'dl', ariaLabel: 'Descargar' }, icon('download'));
  getTrack(r.url).then((t) => { if (t) markDone(btn); });
  btn.onclick = () => downloadTrack(r, btn);
  return el('li', { className: 'tr' },
    el('span', { className: 'meta' },
      el('span', { className: 'n', textContent: pad(i + 1) }),
      cover(r.thumbnail),
      el('span', { className: 'tx' },
        el('div', { className: 't', textContent: r.title }),
        el('div', { className: 'a', textContent: [r.artist, r.duration ? fmt(r.duration) : ''].filter(Boolean).join(' · ') }))),
    btn);
}
function markDone(btn) {
  btn.className = 'dl done';
  btn.disabled = true;
  setIcon(btn, 'check');
}

async function downloadTrack(r, btn) {
  btn.disabled = true;
  btn.className = 'dl busy';
  setIcon(btn, 'download');
  try {
    const resp = await api('/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: r.url }),
    });
    const blob = await resp.blob();
    const dec = (h) => { const v = resp.headers.get(h); return v ? decodeURIComponent(v) : null; };
    const duration = (await probeDuration(blob)) || r.duration || 0;
    await putTrack({
      id: r.url,
      title: dec('x-title') || r.title,
      artist: dec('x-artist') || r.artist || '',
      thumbnail: r.thumbnail || '',
      duration,
      peaks: await computePeaks(blob, duration),
      blob,
      added: Date.now(),
    });
    markDone(btn);
    renderLibrary();
  } catch (err) {
    btn.disabled = false;
    btn.className = 'dl fail';
    setIcon(btn, 'x');
    btn.ariaLabel = 'Reintentar';
    const status = $('#search-status');
    status.textContent = '// ERROR: ' + err.message;
    status.classList.add('err');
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

// Forma de onda real (picos por tramo). Se omite en audios muy largos para no gastar memoria.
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
    // Energía (RMS) normalizada con contraste, para que la música muy comprimida no se vea plana.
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
let history = [];
let bars = [];
let lit = -1;

async function playId(id, { pushHistory = true } = {}) {
  const t = await getTrack(id);
  if (!t) return;
  if (pushHistory && current && current.id !== id) history.push(current.id);
  current = t;
  if (objectUrl) URL.revokeObjectURL(objectUrl);
  objectUrl = URL.createObjectURL(t.blob);
  audio.src = objectUrl;
  audio.play().catch(() => {});
  updateNowPlaying();
  if (!t.peaks && t.duration <= 900) {
    computePeaks(t.blob, t.duration).then((peaks) => {
      if (!peaks) return;
      t.peaks = peaks;
      putTrack(t);
      if (current?.id === t.id) renderWave(peaks);
    });
  }
}

function updatePosLabel() {
  const i = library.findIndex((t) => t.id === current.id);
  $('#p-pos').textContent = `REPRODUCIENDO ${pad(i + 1)}/${pad(library.length)}`;
}

function updateNowPlaying() {
  const t = current;
  $('#mini').hidden = !t;
  if (!t) return;
  const img = $('#player-cover');
  if (t.thumbnail) { img.src = t.thumbnail; img.onerror = () => img.removeAttribute('src'); } else img.removeAttribute('src');
  $('#mini-title').textContent = $('#player-title').textContent = t.title;
  const kbps = t.duration ? Math.round((t.blob.size * 8) / t.duration / 1000) : 0;
  $('#player-sub').textContent = `// ${t.artist || 'desconocido'} · m4a${kbps ? ` · ${kbps} kbps` : ''}`;
  updatePosLabel();
  renderWave(t.peaks || fallbackPeaks(t.id));
  document.querySelectorAll('#library .tr').forEach((li) => li.classList.toggle('on', li.dataset.id === t.id));

  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title,
      artist: t.artist || '',
      album: 'Widget Music',
      artwork: t.thumbnail ? [{ src: t.thumbnail, sizes: '480x360' }] : [{ src: '/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  }
}

function renderWave(peaks) {
  const w = $('#wave');
  bars = peaks.map((p) => {
    const b = el('i');
    b.style.height = Math.max(8, Math.round(p * 100)) + '%';
    return b;
  });
  w.replaceChildren(...bars);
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
}

function next(auto = false) {
  if (!library.length) return;
  if (auto && repeat === 'one') { audio.currentTime = 0; audio.play(); return; }
  let i;
  if (shuffle && library.length > 1) {
    do i = Math.floor(Math.random() * library.length); while (library[i].id === current?.id);
  } else {
    i = library.findIndex((t) => t.id === current?.id) + 1;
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
  const i = library.findIndex((t) => t.id === current?.id);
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

$('#mini-play').onclick = togglePlay;
$('#mini-next').onclick = () => next();
$('#mini-open').onclick = () => { $('#player').hidden = false; };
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

audio.addEventListener('timeupdate', () => {
  const p = audio.duration ? audio.currentTime / audio.duration : 0;
  $('#mini-progress').style.width = p * 100 + '%';
  $('#mini-sub').textContent = `${current?.artist || ''} — ${fmt(audio.currentTime)} / ${fmt(audio.duration)}`;
  if (!dragging) {
    paintProgress(p);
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
  const name = audio.paused ? 'play' : 'pause';
  setIcon($('#play'), name);
  setIcon($('#mini-play'), name);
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
renderNet();
renderModes();
renderLibrary();
if (!getToken()) openSettings('Primero pega el token del servidor (WM_TOKEN).');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js');

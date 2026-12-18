const $ = (s) => document.querySelector(s);
const audio = $('#audio');
const WAVE_BARS = 48;
const POLL_MS = 500;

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
function cover(src) {
  if (!src) return el('span', { className: 'ph' });
  const img = el('img', { alt: '', loading: 'lazy', referrerPolicy: 'no-referrer', width: 48, height: 48 });
  img.src = src;
  img.onerror = () => img.replaceWith(el('span', { className: 'ph' }));
  return img;
}

// ---------- Aviso flotante ----------
let toastTimer;
function toast(text, action, ms = 4000) {
  const t = $('#toast');
  $('#toast-text').textContent = text;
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

// Copia el .m4a a Descargas del teléfono (Android: carpeta Download; iPhone: app Archivos).
function fileName(t) {
  const base = [t.artist, t.title].filter(Boolean).join(' - ') || 'cancion';
  return base.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 120) + '.m4a';
}
async function saveToDevice(t) {
  const url = URL.createObjectURL(t.blob);
  const a = el('a', { href: url, download: fileName(t) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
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

// ---------- Biblioteca ----------
let library = [];

async function renderLibrary() {
  library = (await allTracks()).sort((a, b) => b.added - a.added);
  const ul = $('#library');
  ul.replaceChildren();
  let total = 0;
  library.forEach((t, i) => {
    const size = t.size || t.blob.size;
    total += size;
    const sub = el('span', { className: 'a', textContent: (t.artist || '—') + (t.savedToDevice ? ' · en Descargas' : '') });
    const meta = el('button', { className: 'meta', ariaLabel: `Reproducir ${t.title}`, onclick: () => playId(t.id) },
      el('span', { className: 'n', textContent: pad(i + 1) }),
      cover(t.thumbnail),
      el('span', { className: 'tx' }, el('span', { className: 't', textContent: t.title }), sub),
      el('span', { className: 'd' }, fmt(t.duration), el('b', { textContent: mb(size) })));
    const more = el('button', { className: 'more', ariaLabel: `Opciones de ${t.title}`, onclick: () => openSheet(t) }, icon('more'));
    const li = el('li', { className: 'tr' + (t.id === current?.id ? ' on' : '') }, meta, more);
    li.dataset.id = t.id;
    ul.append(li);
  });
  $('#library-empty').hidden = library.length > 0;
  $('#st-count').textContent = pad(library.length);
  $('#st-size').textContent = mb(total);
  if (current) updatePosLabel();
}
$('#empty-cta').onclick = () => { $('#q').focus(); $('#q').scrollIntoView({ block: 'center' }); };

// Hoja de acciones de una canción (acciones secundarias fuera de la vista principal).
let sheetTrack = null;
function openSheet(t) {
  sheetTrack = t;
  const size = mb(t.size || t.blob.size);
  $('#sheet-title').textContent = t.title;
  $('#sheet-sub').textContent = `${t.artist || '—'} · ${fmt(t.duration)} · ${size}`;
  $('#sh-save-label').textContent = `GUARDAR EN DESCARGAS · ${size}`;
  $('#sheet-sub').textContent += t.savedToDevice ? ' · ya copiada a Descargas' : '';
  $('#sheet').showModal();
}
const closeSheet = () => $('#sheet').close();
$('#sheet').addEventListener('click', (e) => { if (e.target === $('#sheet')) closeSheet(); });
$('#sh-cancel').onclick = closeSheet;
$('#sh-play').onclick = () => { closeSheet(); playId(sheetTrack.id); };
$('#sh-save').onclick = async () => {
  closeSheet();
  await saveToDevice(sheetTrack);
  toast(`GUARDADA EN DESCARGAS · ${fileName(sheetTrack)}`);
};
$('#sh-del').onclick = async () => {
  closeSheet();
  const t = sheetTrack;
  if (current?.id === t.id) { audio.pause(); current = null; updateNowPlaying(); localStorage.removeItem('wm-last'); }
  await delTrack(t.id);
  await renderLibrary();
  toast(`BORRADA: ${t.title}`, { label: 'DESHACER', run: async () => { await putTrack(t); renderLibrary(); } }, 6000);
};
$('#player-more').onclick = () => { if (current) openSheet(current); };

// ---------- Búsqueda ----------
const isUrl = (s) => /^https?:\/\//i.test(s.trim());
let source = localStorage.getItem('wm-src') || 'yt';
const sourceName = (s) => (s === 'yt' ? 'YOUTUBE' : 'SOUNDCLOUD');

function renderSource() {
  document.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.src === source)));
}
document.querySelectorAll('.seg button').forEach((b) => {
  b.onclick = () => {
    source = b.dataset.src;
    localStorage.setItem('wm-src', source);
    renderSource();
    if ($('#q').value.trim() && !$('#results-sec').hidden) $('#search-form').requestSubmit();
  };
});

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
  status.textContent = `// BUSCANDO EN ${sourceName(source)}…`;
  ul.replaceChildren(...skeleton());
  try {
    const res = await (await api(`/search?q=${encodeURIComponent(q)}&src=${source}`)).json();
    status.textContent = `// ${res.length} RESULTADOS EN ${sourceName(source)}`;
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
      el('span', { className: 'tx' }, el('span', { className: 't', textContent: r.title }), el('span', { className: 'a' }))),
    el('button', { className: 'dl', onclick: () => onDownloadTap(r) }),
    el('div', { className: 'bar', hidden: true }, el('i')));
  paintRow(li);
  getTrack(r.url).then((t) => { if (t) { li._saved = t; paintRow(li); } });
  return li;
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
    btn.className = 'dl busy';
    btn.textContent = d.phase === 'queued' ? '…' : pct + '%';
    btn.ariaLabel = `Descargando ${pct}%. Toca para cancelar`;
    const labels = {
      queued: 'EN COLA…',
      downloading: d.total ? `DESCARGANDO ${mb(d.done)} / ${mb(d.total)}` : `DESCARGANDO ${mb(d.done)}`,
      converting: 'CONVIRTIENDO A M4A…',
      transfer: `GUARDANDO EN EL TELÉFONO · ${mb(d.size)}`,
    };
    sub.textContent = labels[d.phase] || '';
    if (d.phase === 'queued' || d.phase === 'converting') bar.classList.add('indet');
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
    btn.className = 'dl done';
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
}

function onDownloadTap(r) {
  const d = active.get(r.url);
  if (!d || d.phase === 'error') {
    const saved = rowFor(r.url)?._saved;
    if (saved) return playId(saved.id);
    return downloadTrack(r);
  }
  // Cancelar pide confirmación (dos toques) para evitar toques accidentales.
  if (d.confirmUntil > Date.now()) {
    d.ctrl.abort();
    if (d.jobId) api(`/jobs/${d.jobId}`, { method: 'DELETE' }).catch(() => {});
    active.delete(r.url);
    repaint(r.url);
    toast('DESCARGA CANCELADA');
    return;
  }
  d.confirmUntil = Date.now() + 3000;
  repaint(r.url);
  setTimeout(() => repaint(r.url), 3100);
}

async function downloadTrack(r) {
  const d = { phase: 'queued', pct: 0, done: 0, total: 0, size: 0, ctrl: new AbortController(), confirmUntil: 0 };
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
      if (st.state === 'downloading') update({ phase: 'downloading', pct: Math.max(d.pct, st.percent * 0.9), done: st.done, total: st.total });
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
      thumbnail: r.thumbnail || '',
      duration,
      size: blob.size,
      peaks: await computePeaks(blob, duration),
      blob,
      added: Date.now(),
    };
    await putTrack(track);
    active.delete(r.url);
    if (autosave()) await saveToDevice(track);
    else await renderLibrary();
    const li = rowFor(r.url);
    if (li) li._saved = track;
    repaint(r.url);
    toast(`✓ ${track.title.slice(0, 40)} · ${mb(blob.size)}${autosave() ? ' · TAMBIÉN EN DESCARGAS' : ''}`, { label: 'ESCUCHAR', run: () => playId(track.id) });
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
let history = [];
let bars = [];
let lit = -1;

async function playId(id, { pushHistory = true, autoplay = true, at = 0 } = {}) {
  const t = await getTrack(id);
  if (!t) return;
  if (pushHistory && current && current.id !== id) history.push(current.id);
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
  const i = library.findIndex((t) => t.id === current?.id);
  $('#p-pos').textContent = i >= 0 ? `REPRODUCIENDO ${pad(i + 1)}/${pad(library.length)}` : 'REPRODUCIENDO';
}

function updateNowPlaying() {
  const t = current;
  $('#mini').hidden = !t;
  document.querySelectorAll('#library .tr').forEach((li) => li.classList.toggle('on', li.dataset.id === t?.id));
  if (!t) { $('#player').hidden = true; return; }
  const img = $('#player-cover');
  if (t.thumbnail) { img.src = t.thumbnail; img.onerror = () => img.removeAttribute('src'); } else img.removeAttribute('src');
  $('#mini-title').textContent = $('#player-title').textContent = t.title;
  const size = t.size || t.blob.size;
  const kbps = t.duration ? Math.round((size * 8) / t.duration / 1000) : 0;
  $('#player-sub').textContent = `// ${t.artist || 'desconocido'} · m4a${kbps ? ` · ${kbps} kbps` : ''} · ${mb(size)}`;
  $('#mini-sub').textContent = t.artist || '—';
  $('#mini-dur').textContent = fmt(t.duration);
  updatePosLabel();
  renderWave(t.peaks || fallbackPeaks(t.id));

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
  $('#shuffle').setAttribute('aria-pressed', String(shuffle));
  $('#repeat').classList.toggle('on', repeat !== 'off');
  $('#repeat').classList.toggle('one', repeat === 'one');
  $('#repeat').ariaLabel = { off: 'Repetir: no', all: 'Repetir: todas', one: 'Repetir: una' }[repeat];
}

$('#mini-play').onclick = togglePlay;
$('#mini-next').onclick = () => next();
$('#mini-open').onclick = () => { $('#player').hidden = false; $('#player-close').focus(); };
$('#player-close').onclick = () => { $('#player').hidden = true; $('#mini-open').focus(); };
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#player').hidden && !$('#sheet').open) $('#player-close').click(); });
$('#play').onclick = togglePlay;
$('#next').onclick = () => next();
$('#prev').onclick = prev;
$('#shuffle').onclick = () => {
  shuffle = !shuffle;
  localStorage.setItem('wm-shuffle', shuffle ? '1' : '0');
  renderModes();
  toast(shuffle ? 'ALEATORIO: SÍ' : 'ALEATORIO: NO', null, 1500);
};
$('#repeat').onclick = () => {
  repeat = { off: 'all', all: 'one', one: 'off' }[repeat];
  localStorage.setItem('wm-repeat', repeat);
  renderModes();
  toast({ off: 'REPETIR: NO', all: 'REPETIR: TODAS', one: 'REPETIR: UNA' }[repeat], null, 1500);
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
  setIcon($('#play'), name);
  setIcon($('#mini-play'), name);
  $('#play').ariaLabel = $('#mini-play').ariaLabel = audio.paused ? 'Reproducir' : 'Pausar';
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

'use strict';

/* Renderer: no Node, no direct session access. Talks to main via window.api. */

const $ = (id) => document.getElementById(id);
const urlInput = $('urlInput');
const extractBtn = $('extractBtn');
const focusMode = $('focusMode');
const statusEl = $('status');
const resultsEl = $('results');
const countEl = $('count');
const channelEl = $('channel');
const video = $('player');
const nowPlaying = $('nowPlaying');

let hls = null;        // hls.js instance
let dash = null;       // dash.js player
let streamLoaded = false; // true only while a stream is actually loaded in the player

const appApi = window.api || null;

const CATEGORIES = ['All','Entertainment','Financial','General','Kids','Local','Movies','Music','News','Religious','Specialized','Sport','Tele Shopping','Weather'];
const ASSIGNABLE_CATEGORIES = CATEGORIES.filter(c => c !== 'All');
const DEFAULT_CATEGORY = 'General';
let savedAll = [];
const visibleCaptureEl = document.getElementById('visibleCapture');

/* ------------------------------ health status ----------------------------- */

let healthByUrl = new Map();   // url -> { state, checkedAt, httpStatus, kind, reason }
let scanning = false;

const HEALTH_LABELS = { live: 'Live', down: 'Down', expired: 'Expired', restricted: 'Restricted', unknown: 'Unknown', checking: 'Checking…' };
const HEALTH_RANK = { live: 0, unknown: 1, restricted: 2, expired: 3, down: 4 };
const HEALTH_CLASS = { live: 'st-live', down: 'st-down', expired: 'st-expired', restricted: 'st-restricted', unknown: 'st-unknown', checking: 'st-checking' };

function healthOf(s) {
  if (!s) return null;
  const cached = healthByUrl.get(s.url);
  if (cached) return cached;
  return (s.health && typeof s.health === 'object') ? s.health : null;
}
function healthState(s) { const h = healthOf(s); return (h && h.state) ? h.state : 'unknown'; }

function seedHealth(list) {
  (Array.isArray(list) ? list : []).forEach(s => {
    if (s && s.url && s.health && typeof s.health === 'object') healthByUrl.set(s.url, s.health);
  });
}

function fillStatus(el, s) {
  if (!el) return;
  const h = healthOf(s);
  const state = (h && h.state) ? h.state : 'unknown';
  el.className = 'health ' + (HEALTH_CLASS[state] || 'st-unknown');
  el.textContent = '';
  const dot = document.createElement('span'); dot.className = 'health-dot'; el.appendChild(dot);
  el.appendChild(document.createTextNode(HEALTH_LABELS[state] || 'Unknown'));
  if (h) {
    const when = h.checkedAt ? new Date(h.checkedAt).toLocaleString() : '—';
    const http = h.httpStatus ? ' · HTTP ' + h.httpStatus : '';
    const reason = h.reason ? ' · ' + h.reason : '';
    el.title = 'Checked ' + when + http + reason;
  } else {
    el.title = 'Not checked yet';
  }
}

function paintHealth(url) {
  document.querySelectorAll('[data-health-url]').forEach(el => {
    if (el.getAttribute('data-health-url') === url) fillStatus(el, { url });
  });
}

async function checkOne(s) {
  const url = typeof s === 'string' ? s : (s && s.url);
  if (!url) return null;
  const rec = typeof s === 'string' ? { url } : s;
  healthByUrl.set(url, { state: 'checking', checkedAt: '', reason: 'checking…' });
  paintHealth(url);
  let h = null;
  try {
    h = await appApi.checkStream({ url, referer: rec.referer || '', pageUrl: rec.pageUrl || '' });
  } catch (_) {
    h = { state: 'down', checkedAt: new Date().toISOString(), reason: 'check failed' };
  }
  if (!h || !h.state) h = { state: 'unknown', checkedAt: new Date().toISOString(), reason: 'no result' };
  healthByUrl.set(url, h);
  paintHealth(url);
  try { await appApi.savedSetHealth({ url, health: h }); } catch (_) {}
  return h;
}

async function scanAll(list) {
  if (scanning) return;
  const items = (Array.isArray(list) ? list : []).filter(s => s && s.url);
  if (!items.length) { setStatus('Nothing to scan.'); return; }
  scanning = true;
  setStatus('Scanning ' + items.length + ' stream(s)…');
  const queue = items.slice();
  let done = 0;
  const worker = async () => {
    while (queue.length) {
      const s = queue.shift();
      await checkOne(s);
      done++;
      setStatus('Scanning… ' + done + '/' + items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
  scanning = false;
  setStatus('Scan complete — ' + items.length + ' checked.');
  renderSaved(savedAll);
}

/* ------------------------------- extraction ------------------------------- */

extractBtn.addEventListener('click', runExtract);
urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') runExtract(); });

if (appApi && appApi.onStreamAdded) { appApi.onStreamAdded(handleStreamedStream); }

if (appApi && appApi.onProgress) {
  appApi.onProgress((data) => {
    if (!data) return;
    if (data.phase === 'loading') setStatus('Loading page…');
    else if (data.phase === 'settling') setStatus('Listening for streams…');
    else if (data.phase === 'capturing') setStatus(`Captured ${data.count}…`);
  });
}

/* --------------------------- extension connection ------------------------- */

let bridgeLastSeen = 0;
const bridgeEl = document.getElementById('bridgeStatus');
function renderBridge() {
  if (!bridgeEl) return;
  if (!bridgeLastSeen) {
    bridgeEl.textContent = 'Extension: not connected';
    bridgeEl.className = 'bridge';
    bridgeEl.title = 'Open the extension popup, or use “Send to app”, to connect.';
    return;
  }
  const mins = Math.floor((Date.now() - bridgeLastSeen) / 60000);
  const age = mins < 1 ? 'just now' : (mins === 1 ? '1 min ago' : mins + ' min ago');
  bridgeEl.textContent = 'Extension: connected · ' + age;
  bridgeEl.className = 'bridge on';
  bridgeEl.title = 'The browser extension talked to the app ' + age + '.';
}
if (appApi && appApi.onBridgeStatus) {
  appApi.onBridgeStatus((data) => {
    if (data && data.lastSeen) { bridgeLastSeen = data.lastSeen; renderBridge(); }
  });
}
if (appApi && appApi.onBridgeBulk) {
  appApi.onBridgeBulk((data) => {
    const n = (data && data.count) || 0;
    setStatus(`Received ${n} stream${n === 1 ? '' : 's'} from the extension.`);
    loadSaved();
  });
}
setInterval(renderBridge, 30000);
renderBridge();

async function runExtract() {
  const url = (urlInput.value || '').trim();
  if (!url) { setStatus('Enter a URL.'); return; }
  if (!/^https?:\/\//i.test(url)) { setStatus('Only http(s) URLs are supported.'); return; }

  extractBtn.disabled = true;
  setStatus('Loading page…');
  resultsEl.innerHTML = '';
  countEl.textContent = '';
  channelEl.textContent = '';
  try {
    const res = await appApi.extract({ url, focusMode: focusMode.checked, visible: !!(visibleCaptureEl && visibleCaptureEl.checked), settleMs: (visibleCaptureEl && visibleCaptureEl.checked) ? 30000 : 5000 });
    renderResults(res);
    if (res.challenge && !res.eligible.length) {
      setStatus('Bot check detected. Tick Visible capture, complete the check in the window, then Extract again.');
    } else if (res.challenge) {
      setStatus(`Done. ${res.eligible.length} eligible (page also showed a bot check).`);
    } else {
      setStatus(`Done. ${res.eligible.length} eligible of ${res.totalCaptured} captured.`);
    }
  } catch (err) {
    setStatus('Error: ' + (err && err.message ? err.message : String(err)));
  } finally {
    extractBtn.disabled = false;
  }
}

const clearCaptureBtn = document.getElementById('clearCaptureBtn');
if (clearCaptureBtn) clearCaptureBtn.addEventListener('click', async () => {
  if (!window.confirm('Clear cookies and site data saved by Visible capture?')) return;
  try {
    const r = await appApi.clearCaptureSession();
    setStatus(r && r.ok ? 'Visible-capture login cleared.' : 'Could not clear capture data.');
  } catch (_) { setStatus('Could not clear capture data.'); }
});

/* ------------------------------- saved library --------------------------- */

async function loadSaved() {
  try {
    const list = await appApi.savedList();
    seedHealth(list);
    renderSaved(list || []);
    return list || [];
  } catch (_) { renderSaved([]); return []; }
}

function sortSaved(list, key) {
  const arr = (list || []).slice();
  const val = (s, k) => (k === 'title' ? (s.title || s.channelName || '') : k === 'savedAt' ? (s.savedAt || '') : (s[k] || ''));
  arr.sort((a, b) => {
    if (key === 'savedAt') return String(b.savedAt || '').localeCompare(String(a.savedAt || ''));
    if (key === 'status') return (HEALTH_RANK[healthState(a)] ?? 9) - (HEALTH_RANK[healthState(b)] ?? 9);
    return String(val(a, key)).toLowerCase().localeCompare(String(val(b, key)).toLowerCase());
  });
  return arr;
}

function renderSaved(list) {
  const all = Array.isArray(list) ? list : []; savedAll = all;
  seedHealth(all);
  const filterEl = document.getElementById('categoryFilter');
  const filter = filterEl ? filterEl.value : 'All';
  const filtered0 = (filter === 'All') ? all : all.filter(s => (s.category || DEFAULT_CATEGORY) === filter);
  const statusEl2 = document.getElementById('statusFilter');
  const statusFilter = statusEl2 ? statusEl2.value : 'all';
  const filtered1 = (statusFilter === 'all') ? filtered0 : filtered0.filter(s => {
    const st = healthState(s);
    if (statusFilter === 'live') return st === 'live';
    if (statusFilter === 'problem') return st === 'down' || st === 'expired' || st === 'restricted';
    if (statusFilter === 'unknown') return st === 'unknown';
    return true;
  });
  const sortEl = document.getElementById('savedSort');
  const filtered = sortSaved(filtered1, sortEl ? sortEl.value : 'savedAt');
  setQueue(filtered);
  const el0 = document.getElementById('saved'); if (!el0) return;
  list = filtered;
  const el = document.getElementById('saved'); if (!el) return;
  el.innerHTML = '';
  if (!list.length) { el.innerHTML = '<div class="muted">No saved streams match this filter.</div>'; return; }

  const table = document.createElement('table');
  table.className = 'saved-table';
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  for (const h of ['#', 'Title / channel', 'Stream URL', 'Type', 'Category', 'Status', 'Saved', '']) {
    const th = document.createElement('th'); th.textContent = h; headRow.appendChild(th);
  }
  thead.appendChild(headRow); table.appendChild(thead);

  const tbody = document.createElement('tbody');
  list.forEach((s, i) => {
    const tr = document.createElement('tr'); tr.className = 'saved-row';
    const cell = (cls, text) => { const td = document.createElement('td'); if (cls) td.className = cls; td.textContent = text || ''; return td; };

    tr.appendChild(cell('num', String(i + 1)));

    const titleTd = cell('saved-title', s.title || s.channelName || s.pageTitle || '—');
    titleTd.title = s.title || s.channelName || '';
    tr.appendChild(titleTd);

    const urlTd = cell('url', s.url); urlTd.title = s.url; tr.appendChild(urlTd);

    const typeTd = document.createElement('td');
    const badge = document.createElement('span'); badge.className = 'badge ' + (s.type || 'OTHER'); badge.textContent = s.type || 'OTHER';
    typeTd.appendChild(badge); tr.appendChild(typeTd);

    const catTd = document.createElement('td');
    const catSel = document.createElement('select'); catSel.className = 'category-select';
    for (const c of ASSIGNABLE_CATEGORIES) { const o = document.createElement('option'); o.value = c; o.textContent = c; if ((s.category || DEFAULT_CATEGORY) === c) o.selected = true; catSel.appendChild(o); }
    catSel.addEventListener('change', async () => { const l = await appApi.savedSetCategory({ url: s.url, category: catSel.value }); renderSaved(l || []); });
    catTd.appendChild(catSel); tr.appendChild(catTd);

    const statusTd = document.createElement('td');
    statusTd.setAttribute('data-health-url', s.url);
    fillStatus(statusTd, s);
    tr.appendChild(statusTd);

    const when = s.savedAt ? new Date(s.savedAt).toLocaleString() : '';
    tr.appendChild(cell('muted', when));

    const actionsTd = document.createElement('td'); actionsTd.className = 'actions';
    actionsTd.appendChild(btn('▶ Play', () => playStream(s)));
    actionsTd.appendChild(btn('Check', () => checkOne(s)));
    actionsTd.appendChild(btn('Rename', () => {
      const current = s.title || s.channelName || '';
      titleTd.textContent = '';
      const inp = document.createElement('input');
      inp.className = 'rename-input'; inp.value = current;
      const save = btn('Save', async () => { const l = await appApi.savedRename({ url: s.url, title: inp.value }); renderSaved(l || []); });
      const cancel = btn('Cancel', () => renderSaved(savedAll));
      titleTd.appendChild(inp); titleTd.appendChild(save); titleTd.appendChild(cancel);
      inp.focus(); inp.select();
      inp.addEventListener('keydown', async (e) => { if (e.key === 'Enter') save.click(); if (e.key === 'Escape') cancel.click(); });
    }));
    actionsTd.appendChild(btn('Remove', async () => { const l = await appApi.savedRemove(s.url); renderSaved(l || []); }));
    tr.appendChild(actionsTd);

    tbody.appendChild(tr);
  });
  table.appendChild(tbody); el.appendChild(table);
}

/* ---------------------------- streamed from extension -------------------- */

function handleStreamedStream(s) {
  if (!s || !s.url) return;
  countEl.textContent = '(received from extension)';
  const chan = s.channelName || s.pageTitle || s.siteName || '';
  channelEl.textContent = chan ? ('Channel: ' + chan) : 'Channel: (from extension)';
  resultsEl.innerHTML = '';
  resultsEl.appendChild(renderCard(s, { channelName: chan }));
  setStatus('Received stream from extension.');
  loadSaved();
  const ap = document.getElementById('autoplayOnSend');
  if (!ap || ap.checked) playStream(s);
}

/* -------------------------------- results --------------------------------- */

function renderResults(res) {
  const streams = (res && res.eligible) || [];
  setQueue(streams);
  countEl.textContent = `(${streams.length})`;
  const chan = [res.channelName, res.siteName && res.siteName !== res.channelName ? res.siteName : '']
    .filter(Boolean).join(' · ');
  channelEl.textContent = chan ? `Channel: ${chan}` : 'Channel: (not detected — page metadata didn’t provide one)';
  if (res.pageTitle) channelEl.title = res.pageTitle;

  resultsEl.innerHTML = '';
  if (!streams.length) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent =
      'No eligible streams found. Try interacting on the source page, ensure media plays, ' +
      'or confirm you’re authorized to access it. DRM-protected or obfuscated/blob streams aren’t detected.';
    resultsEl.appendChild(empty);
    return;
  }
  for (const s of streams) resultsEl.appendChild(renderCard(s, res));
}

function renderCard(s, res) {
  const card = document.createElement('div');
  card.className = 'card';

  const row = document.createElement('div');
  row.className = 'row';
  const badge = document.createElement('span');
  badge.className = `badge ${s.type}`;
  badge.textContent = s.type;
  const src = document.createElement('span');
  src.className = 'muted';
  src.textContent = s.source === 'dom' ? 'DOM' : 'network';
  row.appendChild(badge);
  row.appendChild(src);
  if (s.contentType) { const ct = document.createElement('span'); ct.className = 'muted'; ct.textContent = s.contentType.split(';')[0]; row.appendChild(ct); }
  card.appendChild(row);

  const url = document.createElement('div');
  url.className = 'url';
  url.textContent = s.url;
  card.appendChild(url);

  const chanLine = document.createElement('div');
  chanLine.className = 'muted';
  chanLine.textContent = `Channel: ${s.channelName || res.channelName || 'unknown'}`;
  card.appendChild(chanLine);

  const healthLine = document.createElement('div');
  healthLine.setAttribute('data-health-url', s.url);
  fillStatus(healthLine, s);
  card.appendChild(healthLine);

  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.appendChild(btn('▶ Play in app', () => playStream(s)));
  actions.appendChild(btn('Check', () => checkOne(s)));
  actions.appendChild(btn('Copy URL', () => copy(s.url)));
  actions.appendChild(btn('Open external', () => appApi.openExternal(s.url)));
  card.appendChild(actions);

  return card;
}

function btn(label, onClick) { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', onClick); return b; }

async function copy(text) { try { await navigator.clipboard.writeText(text); setStatus('Copied.'); } catch (_) { setStatus('Copy failed.'); } }

/* ------------------------- stream queue / navigation ---------------------- */

let currentQueue = [];
let currentIndex = -1;

function setQueue(list) { currentQueue = Array.isArray(list) ? list.slice() : []; }

function syncCurrentIndex(s) { const i = currentQueue.findIndex(x => x && s && x.url === s.url); if (i >= 0) currentIndex = i; }

function playAt(i) {
  if (!currentQueue.length) return;
  const n = currentQueue.length; currentIndex = ((i % n) + n) % n;
  playStream(currentQueue[currentIndex]);
}

function nextStream(e) { if (e && e.stopPropagation) e.stopPropagation(); playAt(currentIndex + 1); }

function stopStream(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  // Fully tear down: destroy hls/dash, drop the source, stop all segment fetching.
  try { resetPlayer(); } catch (_) {}
  setStatus('Stopped.');
  updatePlayPauseLabel();
}

function makeDraggable(el, container) {
  if (!el) return; el.style.cursor = 'move';
  let sx = 0, sy = 0, ox = 0, oy = 0, dragging = false;
  const onMove = (e) => {
    if (!dragging) return; const p = e.touches ? e.touches[0] : e;
    const dx = p.clientX - sx, dy = p.clientY - sy;
    el.style.setProperty('transform', 'none', 'important'); el.style.setProperty('left', (ox + dx) + 'px', 'important'); el.style.setProperty('top', (oy + dy) + 'px', 'important'); el.style.setProperty('bottom', 'auto', 'important'); el.style.setProperty('right', 'auto', 'important');
  };
  const onUp = () => { dragging = false; document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); document.removeEventListener('touchmove', onMove); document.removeEventListener('touchend', onUp); };
  const onDown = (e) => {
    if (e.button === 2) return;
    if (e.target && e.target.closest && e.target.closest('button, a, input, select, textarea')) return; // never drag from buttons
    if (e.target && e.target.closest && e.target.closest('button,a,input,select,textarea')) return;
    if (!el.classList.contains('is-draggable')) return; dragging = true; const p = e.touches ? e.touches[0] : e; sx = p.clientX; sy = p.clientY;
    const r = el.getBoundingClientRect(); const cr = (container || el.parentElement).getBoundingClientRect(); ox = r.left - cr.left; oy = r.top - cr.top;
    el.style.position = 'absolute'; document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp); document.addEventListener('touchmove', onMove, { passive: true }); document.addEventListener('touchend', onUp);
  };
  el.addEventListener('mousedown', onDown); el.addEventListener('touchstart', onDown, { passive: true });
}

function applyNavMode() {
  const nav = document.querySelector('.player-nav'); const pane = document.getElementById('playerPane'); if (!nav) return;
  const fsEl = document.fullscreenElement || document.webkitFullscreenElement || null;
  const fs = fsEl === pane;
  nav.classList.toggle('is-draggable', fs);
  if (fs) {
    nav.style.position = 'absolute';
    // default: centered bottom in fullscreen; user can then drag anywhere
    if (!nav.style.left && !nav.style.top) { nav.style.left = '50%'; nav.style.bottom = '14px'; nav.style.top = 'auto'; nav.style.transform = 'translateX(-50%)'; }
  }
  else { nav.style.position = ''; nav.style.left = ''; nav.style.top = ''; nav.style.transform = ''; nav.style.bottom = ''; nav.style.right = ''; }
}

function toggleFullscreen() { const pane = document.getElementById('playerPane'); if (!pane) return; if (document.fullscreenElement) { document.exitFullscreen(); } else { (pane.requestFullscreen ? pane.requestFullscreen() : Promise.resolve()).catch(() => {}); } }
function prevStream(e) { if (e && e.stopPropagation) e.stopPropagation(); playAt(currentIndex - 1); }

/* -------------------------------- playback -------------------------------- */

async function playStream(s) {
  syncCurrentIndex(s);
  try {
    resetPlayer();
    setStatus('Preparing playback…');
    const info = await appApi.playStream({ id: s.id, url: s.url });
    const url = info.url;
    const type = info.type;
    const sourceUrl = info.originalUrl || s.url || url;
    const pos = currentQueue.length ? ' [' + (Math.max(currentIndex, 0) + 1) + '/' + currentQueue.length + ']' : '';
    nowPlaying.textContent = `${info.channelName || s.channelName || 'Stream'} — ${url}${pos}`;

    if (type === 'HLS' || /\.m3u8(\?|#|$)/i.test(url)) {
      await playHls(url);
    } else if (type === 'DASH' || /\.mpd(\?|#|$)/i.test(url)) {
      await playDash(url);
    } else {
      video.src = url;
      video.addEventListener('error', () => {
        const me = video.error ? (' mediaError=' + video.error.code) : '';
        setStatus('Playback error: source not decodable in Chromium' + me + '. Try Open external.'); console.warn('VIDEO_ERROR', video.error);
      }, { once: true });
      await video.play().catch(() => {});
    }
    setStatus('Playing.');
    streamLoaded = true;
    // honest note for formats Chromium may not decode
    if (/\.(mkv|m4v|mov)(\?|#|\$)/i.test(sourceUrl)) setStatus('Playing (MKV/MOV/HEVC may not be decodable in Chromium; use Open external).');
  } catch (err) {
    streamLoaded = false;
    setStatus('Playback error: ' + (err && err.message ? err.message : String(err)));
    console.warn('PLAY_ERROR', err);
  }
}
function playHls(url) {
  return new Promise((resolve, reject) => {
    const Hls = window.Hls;
    if (Hls && Hls.isSupported()) {
      hls = new Hls({ enableWorker: true });
      let retried = false;
      hls.on(Hls.Events.ERROR, (_e, data) => {
        const detail = data ? (data.type + '/' + (data.details || '') + (data.response && data.response.code ? ' http' + data.response.code : '')) : 'unknown';
        // Fix #1: one non-fatal recovery on network/media errors before failing.
        if (data && data.fatal && !retried && (data.type === 'networkError' || data.type === 'mediaError')) {
          retried = true;
          try { hls.recoverMediaError(); if (data.type === 'networkError') hls.startLoad(); return; } catch (_) {}
        }
        if (data && data.fatal) reject(new Error('HLS error: ' + detail));
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => { video.play().catch(() => {}); resolve(); });
      hls.loadSource(url);
      hls.attachMedia(video);
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url; video.play().catch(() => {}); resolve();
    } else {
      reject(new Error('HLS not supported in this environment'));
    }
  });
}

function playDash(url) {
  return new Promise((resolve) => {
    const dashjs = window.dashjs;
    if (dashjs && dashjs.MediaPlayer) {
      dash = dashjs.MediaPlayer().create();
      dash.initialize(video, url, true);
      dash.on('streamInitialized', () => resolve());
      // resolve anyway shortly after init in case event name differs
      setTimeout(resolve, 1500);
    } else {
      video.src = url; video.play().catch(() => {}); resolve();
    }
  });
}

function resetPlayer() {
  streamLoaded = false;
  try { if (hls) { hls.destroy(); hls = null; } } catch (_) {}
  try { if (dash) { dash.reset(); dash = null; } } catch (_) {}
  try { video.pause(); video.removeAttribute('src'); video.load(); } catch (_) {}
}

function setStatus(msg) { statusEl.textContent = msg || ''; }

const prevBtnEl = document.getElementById('prevBtn');
if (prevBtnEl) prevBtnEl.addEventListener('click', (e) => { e.stopPropagation(); prevStream(e); });
const nextBtnEl = document.getElementById('nextBtn');
if (nextBtnEl) nextBtnEl.addEventListener('click', (e) => { e.stopPropagation(); nextStream(e); });

const stopBtnEl = document.getElementById('stopBtn');
if (stopBtnEl) stopBtnEl.addEventListener('click', (e) => { e.stopPropagation(); stopStream(e); });

const playPauseBtnEl = document.getElementById('playPauseBtn');
function updatePlayPauseLabel() {
  if (!playPauseBtnEl) return;
  playPauseBtnEl.textContent = video.paused ? '▶ Play' : '⏸ Pause';
  playPauseBtnEl.title = video.paused ? 'Play' : 'Pause';
}
function togglePlayPause(e) {
  if (e && e.stopPropagation) e.stopPropagation();
  // Nothing loaded yet? Start the current stream instead of doing nothing.
  const hasSource = streamLoaded && !!(video.src || hls || dash);
  if (!hasSource) {
    if (currentQueue.length) {
      const item = currentQueue[Math.max(currentIndex, 0)] || currentQueue[0];
      if (item) { playStream(item); return; }
    }
    setStatus('No stream selected yet — pick one from the list or press Next.');
    return;
  }
  try {
    if (video.paused) { const pr = video.play(); if (pr && pr.catch) pr.catch(() => {}); }
    else { video.pause(); }
  } catch (_) {}
  updatePlayPauseLabel();
}
if (playPauseBtnEl) playPauseBtnEl.addEventListener('click', (e) => { e.stopPropagation(); togglePlayPause(e); });
video.addEventListener('play', updatePlayPauseLabel);
video.addEventListener('pause', updatePlayPauseLabel);
updatePlayPauseLabel();

const fullscreenBtnEl = document.getElementById('fullscreenBtn');
if (fullscreenBtnEl) fullscreenBtnEl.addEventListener('click', toggleFullscreen);

const playerNavEl = document.querySelector('.player-nav');
if (playerNavEl) {
  const paneEl = document.getElementById('playerPane');
  makeDraggable(playerNavEl, paneEl);
  applyNavMode();
  document.addEventListener('fullscreenchange', applyNavMode);
  document.addEventListener('webkitfullscreenchange', applyNavMode);
}

const savedExportBtn = document.getElementById('savedExportBtn');
if (savedExportBtn) savedExportBtn.addEventListener('click', async () => {
  try { const r = await appApi.savedExport(); if (r && r.ok) setStatus('Exported ' + r.count + ' to ' + r.filePath); else if (!r || !r.canceled) setStatus('Export failed'); }
  catch (_) { setStatus('Export failed'); }
});

const savedImportBtn = document.getElementById('savedImportBtn');
if (savedImportBtn) savedImportBtn.addEventListener('click', async () => {
  try { const r = await appApi.savedImport();
    if (r && r.ok) {
      renderSaved(r.list || []);
      let msg = 'Imported ' + r.count + ' stream(s)';
      if (r.skipped) msg += ' — ' + r.skipped + ' skipped';
      if (r.count > r.limit) msg += ' (library limit ' + r.limit + ')';
      setStatus(msg);
    }
    else if (r && r.list) { renderSaved(r.list); if (!r.canceled) setStatus('Import failed: ' + (r.error || 'unknown')); }
    else if (!r || !r.canceled) setStatus('Import failed');
  } catch (_) { setStatus('Import failed'); }
});

const sidebarToggleEl = document.getElementById('sidebarToggle');
const layoutEl = document.getElementById('layout');
if (sidebarToggleEl && layoutEl) sidebarToggleEl.addEventListener('click', () => { layoutEl.classList.toggle('sidebar-hidden'); sidebarToggleEl.textContent = layoutEl.classList.contains('sidebar-hidden') ? 'Show streams' : 'Sidebar'; });

const savedClearBtn = document.getElementById('savedClearBtn');
if (savedClearBtn) savedClearBtn.addEventListener('click', async () => { try { await appApi.savedClear(); } catch (_) {} renderSaved([]); });

loadSaved().then(list => {
  if (!list || !list.length) return;
  // Auto-checking thousands of imported channels would keep the app busy for a long time.
  if (list.length <= 500) scanAll(list);
  else setStatus(list.length + ' saved streams loaded. Press “Scan all” to check them.');
});

const categoryFilterEl = document.getElementById('categoryFilter');
if (categoryFilterEl) {
  categoryFilterEl.innerHTML = '';
  for (const c of CATEGORIES) { const o = document.createElement('option'); o.value = c; o.textContent = c; categoryFilterEl.appendChild(o); }
  categoryFilterEl.value = 'All';
  categoryFilterEl.addEventListener('change', () => renderSaved(savedAll));
}
const savedSortEl = document.getElementById('savedSort');
if (savedSortEl) savedSortEl.addEventListener('change', () => renderSaved(savedAll));

const statusFilterEl = document.getElementById('statusFilter');
if (statusFilterEl) statusFilterEl.addEventListener('change', () => renderSaved(savedAll));

const scanAllBtn = document.getElementById('scanAllBtn');
if (scanAllBtn) scanAllBtn.addEventListener('click', () => scanAll(savedAll));
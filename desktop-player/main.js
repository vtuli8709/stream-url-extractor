'use strict';

/* Nookstead Player - standalone app (Electron main process).
 *
 * Vision: enter a URL -> extract eligible media stream URLs + channel name ->
 * play inside the app.
 *
 * Scope (same as the browser extension this builds on): neutral network
 * inspection for authorized use only. No circumvention: no token generation,
 * geo/paywall bypass, or DRM handling. Everything stays on-device; no
 * telemetry. Capture uses a throwaway in-memory session; nothing persisted.
 */

const { app, BrowserWindow, session, ipcMain, shell, dialog, Menu } = require('electron');
const path = require('node:path');
const http = require('node:http');
const fs = require('node:fs');
const capture = require('./src/capture');
const { extractFromUrl, DEFAULT_UA } = require('./src/extract');
const { checkStream, normalizeHealth } = require('./src/health');

let mainWindow = null;
let playerSession = null;
let playerRules = [];          // [{ origin, headers }] raw header injection (main only)
let lastStreams = [];          // raw streams (in-memory only, never persisted)

/* Proper app identity, while keeping the legacy data folder name so the saved
 * library survives product renames (otherwise Electron would switch userData). */
app.setName('Nookstead Player');
try { app.setPath('userData', path.join(app.getPath('appData'), 'stream-url-extractor-app')); } catch (_) {}
if (process.platform === 'win32') app.setAppUserModelId('com.vtuli8709.nookstead');

/* ------------------------------ player session ---------------------------- */

function setupPlayerSession() {
  const ses = session.fromPartition('player'); // in-memory
  ses.setUserAgent(DEFAULT_UA);

  // Only the user's own media requests get header injection; nothing is stored.
  ses.webRequest.onBeforeSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    let requestHeaders = details.requestHeaders || {};
    try {
      const origin = capture.originOf(details.url);
      const rule = playerRules.filter(r => r && r.origin && r.origin === origin).pop();
      if (rule && rule.headers) {
        for (const k of Object.keys(rule.headers)) requestHeaders[k] = rule.headers[k];
      }
    } catch (_) { /* pass through unchanged */ }
    callback({ requestHeaders });
  });

  // webSecurity stays ON. Media CDNs usually don't send CORS headers, so we
  // add them for this in-memory player session only (user-authorized playback).
  ses.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const headers = { ...(details.responseHeaders || {}) };
    const set = (name, value) => {
      for (const k of Object.keys(headers)) if (k.toLowerCase() === name.toLowerCase()) delete headers[k];
      headers[name] = [value];
    };
    set('Access-Control-Allow-Origin', '*');
    set('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    set('Access-Control-Allow-Headers', 'Range, Content-Type, Accept, Origin, Referer, User-Agent');
    set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
    callback({ responseHeaders: headers });
  });

  // Deny device/notification permissions; allow fullscreen for the player UI.
  try {
    ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen'));
    ses.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen');
  } catch (_) { /* older Electron */ }

  return ses;
}

/* raw headers we are willing to inject for in-app playback (user's own session) */
const INJECTABLE = new Set(['referer', 'origin', 'user-agent', 'cookie', 'authorization', 'accept', 'accept-language']);
const HEADER_NAME = {
  referer: 'Referer', origin: 'Origin', 'user-agent': 'User-Agent',
  cookie: 'Cookie', authorization: 'Authorization', accept: 'Accept', 'accept-language': 'Accept-Language'
};
function injectableHeaders(raw) {
  const out = {};
  for (const [k, v] of Object.entries(raw || {})) {
    const lk = k.toLowerCase();
    if (!INJECTABLE.has(lk)) continue;
    if (v === '[redacted]') continue;
    out[HEADER_NAME[lk] || k] = v;
  }
  return out;
}
function hasHeader(headers, name) { return Object.keys(headers).some(k => k.toLowerCase() === name.toLowerCase()); }
function getHeader(headers, name) { for (const k of Object.keys(headers || {})) if (k.toLowerCase() === name.toLowerCase()) return headers[k]; return ''; }

/* Strip main-only raw headers before sending anything to the renderer. */
function publicStream(s) { const { rawHeaders, ...rest } = s; return rest; } // eslint-disable-line no-unused-vars

/* --------------- localhost "Send to app" bridge (extension -> app) -------- */

const STREAM_PORT = 47615; // 127.0.0.1 only
let streamServer = null;
let bridgeLastSeen = 0;      // last time the browser extension talked to us

const EXT_ORIGIN_RE = /^(chrome-extension|moz-extension|ms-browser-extension):\/\//;
function isExtensionOrigin(origin) { return EXT_ORIGIN_RE.test(origin || ''); }

/* Remember that the extension is alive and refresh its status chip in the UI. */
function touchBridge() {
  bridgeLastSeen = Date.now();
  if (mainWindow && !mainWindow.isDestroyed()) {
    try { mainWindow.webContents.send('bridge:status', { lastSeen: bridgeLastSeen, saved: loadSaved().length }); } catch (_) {}
  }
}

function setPlayerRulesFor(s) {
  const origin = s.origin || capture.originOf(s.url) || capture.originOf(s.pageUrl) || '';
  const referer = getHeader(s.rawHeaders, 'referer') || s.pageUrl || '';
  const headers = injectableHeaders(s.rawHeaders);
  if (referer && !hasHeader(headers, 'Referer')) headers.Referer = referer;
  const origins = new Set(
    [origin, capture.originOf(s.url), capture.originOf(s.pageUrl), capture.originOf(referer)].filter(Boolean)
  );
  playerRules = [...origins].map(o => ({ origin: o, headers }));
}

/* ----------------------------- saved library ------------------------------ */

const MAX_SAVED = 5000;
const CATEGORIES = ['All','Entertainment','Financial','General','Kids','Local','Movies','Music','News','Religious','Specialized','Sport','Tele Shopping','Weather'];
const ASSIGNABLE_CATEGORIES = CATEGORIES.filter(c => c !== 'All');
const DEFAULT_CATEGORY = 'General';
function normCategory(c) { return ASSIGNABLE_CATEGORIES.includes(c) ? c : DEFAULT_CATEGORY; }
function categoryFromGroup(group) {
  if (!group) return DEFAULT_CATEGORY;
  const parts = String(group).split(/[;,|/]/).map(x => x.trim().toLowerCase()).filter(Boolean);
  return ASSIGNABLE_CATEGORIES.find(c => parts.includes(c.toLowerCase())) || DEFAULT_CATEGORY;
}
// Accept UTF-8 (with or without BOM) and UTF-16 LE/BE files.
function decodeJsonBuffer(buf) {
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE) return buf.toString('utf16le').replace(/^\uFEFF/, '');
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const even = buf.length - (buf.length % 2);
    const swapped = Buffer.from(buf.subarray(0, even)); swapped.swap16();
    return swapped.toString('utf16le').replace(/^\uFEFF/, '');
  }
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}
function savedFile() { return path.join(app.getPath('userData'), 'saved-streams.json'); }
function loadSaved() {
  try {
    const raw = decodeJsonBuffer(fs.readFileSync(savedFile()));
    let v; try { v = JSON.parse(raw); } catch (_) { return []; }   // corrupt-file recovery
    // schema migration: accept bare array (v0) or { version, streams }
    let list = Array.isArray(v) ? v : (v && Array.isArray(v.streams) ? v.streams : []);
    if (v && !Array.isArray(v) && v.version && v.version !== 1) list = list; // future migrations
    return list;
  } catch (_) { return []; }
}
function writeSaved(list) {
  try { fs.mkdirSync(path.dirname(savedFile()), { recursive: true }); fs.writeFileSync(savedFile(), JSON.stringify(list, null, 2)); return true; }
  catch (e) { console.error('WRITESAVED_ERR', e && e.message ? e.message : e); return false; }
}
function titleOf(s) { return s.channelName || s.pageTitle || s.title || s.origin || ''; }

/* sanitize an imported saved record; drop raw secrets + unknown fields */
function sanitizeSaved(s) {
  const str = (v) => (v == null ? '' : String(v)).slice(0, 2000);
  return {
    id: str(s.id) || ('saved-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)),
    url: str(s.url), title: str(s.title || s.name || s.channelName || s.pageTitle || s.tvgName),
    type: str(s.type),
    channelName: str(s.channelName || s.name || s.tvgName), pageTitle: str(s.pageTitle), pageUrl: str(s.pageUrl), origin: str(s.origin),
    referer: str(s.referer), source: str(s.source), savedAt: str(s.savedAt) || new Date().toISOString(),
    category: s.category ? normCategory(s.category) : categoryFromGroup(s.group),
    ...(s.customTitle ? { customTitle: true } : {}),
    ...(s.customCategory ? { customCategory: true } : {}),
    ...(s.health ? { health: normalizeHealth(s.health) } : {})
  };
}

/* Automatically persist every received stream. No raw Cookie/Authorization. */
function saveStream(s) {
  const list = loadSaved();
  const rec = {
    id: s.id || `saved-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    url: s.url,
    title: titleOf(s),
    type: s.type || '',
    channelName: s.channelName || '',
    pageTitle: s.pageTitle || '',
    pageUrl: s.pageUrl || '',
    origin: s.origin || '',
    referer: getHeader(s.rawHeaders, 'referer') || s.pageUrl || '',
    source: s.source || '',
    category: normCategory(s.category),
    savedAt: new Date().toISOString()
  };
  const i = list.findIndex(x => x.url === rec.url);
  if (i >= 0) {
    const prev = list[i];
    const keepName = prev.customTitle ? { title: prev.title, channelName: prev.channelName, customTitle: true } : {};
    list[i] = { ...prev, ...rec, ...keepName, ...(prev.customCategory && prev.category ? { category: prev.category, customCategory: true } : {}), savedAt: rec.savedAt };
  } else list.unshift(rec);
  const trimmed = list.slice(0, MAX_SAVED);
  writeSaved(trimmed);
  return trimmed;
}

function handleStreamed(data, origin, opts = {}) {
  if (!data || !capture.isCapturableUrl(data.url)) return null;
  const rawHeaders = safeRawHeaders(data);
  const referer = typeof data.referer === 'string' ? data.referer : '';
  const rec = {
    id: `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    url: data.url,
    type: capture.classify(data.url, typeof data.contentType === 'string' ? data.contentType : '') === 'SEGMENT'
      ? 'SEGMENT' : (typeof data.type === 'string' && data.type ? data.type : capture.classify(data.url)),
    origin: typeof data.origin === 'string' ? data.origin : (origin || capture.originOf(data.url)),
    pageUrl: typeof data.pageUrl === 'string' ? data.pageUrl : '',
    pageTitle: typeof data.pageTitle === 'string' ? data.pageTitle : '',
    channelName: typeof data.channelName === 'string' ? data.channelName : '',
    source: 'extension', status: 'confirmed',
    headers: {}, rawHeaders
  };
  if (referer) rec.rawHeaders = { ...rec.rawHeaders, Referer: referer };
  lastStreams = capture.applyCapture(lastStreams, rec);
  const stored = lastStreams.find(s => s.url === rec.url) || rec;
  saveStream(stored);   // automatically save URL + title name
  // Single sends auto-play in the app; bulk sends only refresh the library.
  if (opts.notify !== false) {
    setPlayerRulesFor(stored);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('stream:added', publicStream(stored));
    }
  }
  return stored;
}

// Only allowlisted, non-sensitive headers cross the bridge; raw Cookie/Authorization are dropped.
function safeRawHeaders(data) {
  const src = (data && data.headers && typeof data.headers === 'object') ? data.headers : {};
  const allow = new Set(['referer', 'origin', 'user-agent', 'accept', 'accept-language']);
  const out = {};
  for (const [k, v] of Object.entries(src)) {
    const lk = String(k).toLowerCase();
    if (!allow.has(lk)) continue;
    if (v === '[redacted]' || v == null) continue;
    out[k] = String(v);
  }
  return out;
}

function startStreamServer() {
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin || '';
    res.setHeader('Access-Control-Allow-Origin', isExtensionOrigin(origin) ? origin : 'null');
    res.setHeader('Vary', 'Origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const readJson = (cb, limit = 262144) => {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > limit) req.destroy(); });
      req.on('end', () => { try { cb(JSON.parse(body)); } catch (_) { json(400, { ok: false, error: 'invalid json' }); } });
    };

    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.writeHead(204); res.end(); return;
    }
    // Health probe (used by setup scripts / the user); no data exposed.
    if (req.method === 'GET' && req.url === '/ping') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('ok'); return; }

    // Everything else is extension-only. Browsers omit Origin on cross-origin
    // GETs when the extension has host permission, so a bare GET is allowed:
    // a web page cannot read a cross-origin response without our CORS header
    // (only extension origins get one), and POST always carries Origin.
    const originOk = isExtensionOrigin(origin) || (req.method === 'GET' && !origin);
    if (!originOk) { req.resume(); res.writeHead(403); res.end(); return; }
    touchBridge();

    if (req.method === 'GET' && req.url === '/status') {
      return json(200, {
        ok: true, name: 'Nookstead Player', version: app.getVersion(),
        saved: loadSaved().length, lastSeen: bridgeLastSeen
      });
    }
    // Saved library (URLs + titles only, no referer/headers) so the extension can
    // show what is already in the app.
    if (req.method === 'GET' && req.url === '/library') {
      const streams = loadSaved().map(s => ({
        url: s.url,
        title: s.title || s.channelName || '',
        category: s.category || '',
        health: s.health ? s.health.state : ''
      }));
      return json(200, { ok: true, streams });
    }
    if (req.method === 'POST' && req.url === '/focus') {
      req.resume();
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show(); mainWindow.focus();
        }
      } catch (_) { /* ignore */ }
      return json(200, { ok: true });
    }
    if (req.method === 'POST' && req.url === '/stream') {
      return readJson((data) => { const rec = handleStreamed(data, origin); json(200, { ok: !!rec }); });
    }
    if (req.method === 'POST' && req.url === '/streams') {
      return readJson((data) => {
        const arr = data && Array.isArray(data.streams) ? data.streams.slice(0, 300) : [];
        let added = 0;
        for (const item of arr) { if (handleStreamed(item, origin, { notify: false })) added++; }
        if (added && mainWindow && !mainWindow.isDestroyed()) {
          try { mainWindow.webContents.send('bridge:bulk', { count: added }); } catch (_) {}
        }
        json(200, { ok: true, added });
      });
    }
    req.resume();
    res.writeHead(404); res.end();
  });
  server.on('error', () => { /* port busy; bridge optional */ });
  server.listen(STREAM_PORT, '127.0.0.1');
  streamServer = server;
  return server;
}

/* --------------------------------- window --------------------------------- */

function createWindow() {
  playerSession = setupPlayerSession();
  mainWindow = new BrowserWindow({
    width: 1100, height: 760, minWidth: 720, minHeight: 520,
    title: 'Nookstead Player', backgroundColor: '#0f1115',
    webPreferences: {
      session: playerSession,
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true,         // ON: CORS is handled in setupPlayerSession
      webviewTag: false,
      autoplayPolicy: 'no-user-gesture-required'
    }
  });
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Never navigate the app UI away from its local page.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== mainWindow.webContents.getURL()) {
      event.preventDefault();
      if (capture.isCapturableUrl(url)) shell.openExternal(url);
    }
  });
  mainWindow.webContents.on('will-attach-webview', (event) => event.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (capture.isCapturableUrl(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

/* ----------------------------------- IPC ---------------------------------- */

function setupIpc() {
  ipcMain.handle('extract', async (event, payload = {}) => {
    const url = String(payload.url || '').trim();
    const opts = {
      timeoutMs: payload.timeoutMs, settleMs: payload.settleMs,
      focusMode: payload.focusMode !== undefined ? !!payload.focusMode : true,
      visible: !!payload.visible
    };
    const notify = (data) => { try { event.sender.send('extract:progress', data); } catch (_) {} };
    const { result, rawStreams } = await extractFromUrl(url, opts, notify);
    lastStreams = rawStreams;
    return { ...result, eligible: result.eligible.map(publicStream) };
  });

  ipcMain.handle('player:play', async (_event, payload = {}) => {
    let s = lastStreams.find(x => x.id === payload.id) || lastStreams.find(x => x.url === payload.url);
    if (!s) {
      // Fall back to the saved library (persisted); reuse saved Referer only.
      const saved = loadSaved().find(x => x.id === payload.id || x.url === payload.url);
      if (saved) {
        lastStreams = capture.applyCapture(lastStreams, {
          id: saved.id, url: saved.url, type: saved.type, channelName: saved.channelName,
          pageTitle: saved.pageTitle, pageUrl: saved.pageUrl, origin: saved.origin, source: 'saved',
          rawHeaders: saved.referer ? { Referer: saved.referer } : {}
        });
        s = lastStreams.find(x => x.url === saved.url);
      }
    }
    if (!s) throw new Error('Stream not found; run extraction again.');
    setPlayerRulesFor(s);
    const playUrl = s.url; const proxied = false;
    return { url: playUrl, type: s.type, channelName: s.channelName || '', pageTitle: s.pageTitle || '', proxied, originalUrl: s.url };
  });

  ipcMain.handle('openExternal', async (_event, url) => { if (capture.isCapturableUrl(url)) await shell.openExternal(url); });

  // Clear cookies/site data saved by Visible capture (user privacy control).
  ipcMain.handle('capture:clearSession', async () => {
    try {
      const ses = session.fromPartition('persist:stream-capture');
      await ses.clearStorageData();
      await ses.clearCache();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  });

  // Reachability check for a captured URL (no bypass; honest "couldn't reach").
  ipcMain.handle('stream:health', async (_event, payload = {}) => {
    const url = String(payload.url || '');
    if (!capture.isCapturableUrl(url)) {
      return { state: 'unknown', checkedAt: new Date().toISOString(), reason: 'invalid url' };
    }
    const referer = String(payload.referer || payload.pageUrl || '');
    try {
      return await checkStream(url, { referer });
    } catch (e) {
      return { state: 'down', checkedAt: new Date().toISOString(), reason: e && e.message ? e.message : 'check failed' };
    }
  });

  ipcMain.handle('saved:setHealth', async (_event, payload = {}) => {
    const url = String(payload.url || '');
    const health = normalizeHealth(payload.health);
    const l = loadSaved();
    const i = l.findIndex(x => x.url === url);
    if (i >= 0 && health) { l[i] = { ...l[i], health }; writeSaved(l); }
    return l;
  });

  ipcMain.handle('saved:list', async () => loadSaved());
  ipcMain.handle('saved:setCategory', async (_event, payload = {}) => {
    const url = payload.url; const category = normCategory(payload.category);
    const l = loadSaved(); const i = l.findIndex(x => x.url === url);
    if (i >= 0) { l[i] = { ...l[i], category, customCategory: true }; writeSaved(l); }
    return l;
  });

  ipcMain.handle('saved:remove', async (_event, url) => { const l = loadSaved().filter(x => x.url !== url); writeSaved(l); return l; });
  ipcMain.handle('saved:rename', async (_event, payload = {}) => {
    const url = payload.url; const title = String(payload.title == null ? '' : payload.title).slice(0, 500);
    const l = loadSaved(); const i = l.findIndex(x => x.url === url);
    if (i >= 0) { l[i] = { ...l[i], title, channelName: title, customTitle: true, renamedAt: new Date().toISOString() }; writeSaved(l); }
    return l;
  });
  ipcMain.handle('saved:clear', async () => { writeSaved([]); return []; });

  ipcMain.handle('saved:export', async () => {
    const list = loadSaved();
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: 'saved-streams.json', filters: [{ name: 'JSON', extensions: ['json'] }]
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    try {
      fs.writeFileSync(filePath, JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), streams: list }, null, 2));
      return { ok: true, filePath, count: list.length };
    } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
  });

  ipcMain.handle('saved:import', async () => {
    const current = loadSaved();
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile']
    });
    if (canceled || !filePaths || !filePaths.length) return { ok: false, canceled: true, list: current };
    let imported;
    try { imported = JSON.parse(decodeJsonBuffer(fs.readFileSync(filePaths[0]))); }
    catch (_) { return { ok: false, error: 'invalid JSON', list: current }; }
    const arr = Array.isArray(imported) ? imported : (imported && Array.isArray(imported.streams) ? imported.streams : null);
    if (!arr) return { ok: false, error: 'no streams in file', list: current };
    const total = arr.length;
    const cleaned = arr.filter(s => s && capture.isCapturableUrl(s.url)).map(sanitizeSaved);
    const merged = [];
    const seen = new Set();
    for (const rec of cleaned) {
      if (seen.has(rec.url)) continue;
      seen.add(rec.url);
      const prev = current.find(x => x.url === rec.url);
      if (prev) {
        merged.push({
          ...prev, ...rec,
          customTitle: prev.customTitle || undefined,
          title: prev.customTitle ? prev.title : rec.title,
          channelName: prev.customTitle ? prev.channelName : rec.channelName,
          ...(prev.customCategory && prev.category ? { category: prev.category, customCategory: true } : {})
        });
      } else merged.push(rec);
    }
    for (const prev of current) if (!seen.has(prev.url)) merged.push(prev);
    const out = merged.slice(0, MAX_SAVED);
    writeSaved(out);
    return { ok: true, count: seen.size, total, skipped: Math.max(0, total - seen.size), stored: out.length, limit: MAX_SAVED, list: out };
  });
}

/* ---------------------------------- start --------------------------------- */

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) { app.quit(); }
else {
  app.on('second-instance', () => { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);   // hide File/Edit/View/Window/Help panel (incl. in full screen)
  startStreamServer();
  try { createWindow(); } catch (e) { console.error('CREATE_WINDOW_ERR', e && e.stack ? e.stack : e); }
  setupIpc();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch((e) => console.error('START_ERR', e && e.stack ? e.stack : e));

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

}

module.exports = { extractFromUrl };

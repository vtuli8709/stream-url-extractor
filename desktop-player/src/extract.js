'use strict';

/* extractFromUrl: load a page in a throwaway, in-memory session; observe
 * network for media streams; scan DOM; extract page + channel name.
 * `visible: true` = VISIBLE capture mode: show the window + longer listen so
 * YOU can pass any human check / click play in your own session. This is NOT
 * circumvention — you do what you'd do in a normal browser. No persistence,
 * no telemetry, no circumvention. */

const { BrowserWindow, session } = require('electron');
const capture = require('./capture');
const { MEDIA_SCAN_JS, PAGE_INFO_JS, NUDGE_PLAY_JS, STOP_JS } = require('./page-info');

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/* Never let page inspection block extraction. */
function withTimeout(promise, ms, fallback) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    sleep(ms).then(() => fallback)
  ]);
}

function readHeader(responseHeaders, name) {
  if (!responseHeaders) return '';
  for (const key of Object.keys(responseHeaders)) {
    if (key.toLowerCase() === name) {
      const v = responseHeaders[key];
      return String(Array.isArray(v) ? v[0] : v) || '';
    }
  }
  return '';
}

function normalizeIncomingHeaders(detailsHeaders) {
  const flat = [];
  for (const [name, value] of Object.entries(detailsHeaders || {})) {
    if (Array.isArray(value)) for (const v of value) flat.push({ name, value: String(v) });
    else flat.push({ name, value: value == null ? '' : String(value) });
  }
  return flat;
}

async function extractFromUrl(targetUrl, opts = {}, notify = () => {}) {
  const { timeoutMs = 15000, settleMs = 5000, focusMode = true, visible = false } = opts;

  if (!capture.isCapturableUrl(targetUrl)) throw new Error('Only http:// and https:// URLs are supported.');

  // Visible mode uses a persisted partition so an authorized login (cookies)
  // survives between runs until the user clears it. Hidden mode stays
  // throwaway and is wiped after every run.
  const partition = visible
    ? 'persist:stream-capture'
    : `capture-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const ses = session.fromPartition(partition);   // visible: persisted on disk
  ses.setUserAgent(DEFAULT_UA);

  // Capture windows never need device permissions.
  try {
    ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
  } catch (_) { /* older Electron */ }

  let streams = [];
  const pendingHeaders = new Map();
  let pageInfo = { url: targetUrl, title: '', ogTitle: '', siteName: '', channelName: '' };
  const domMedia = new Set();
  let pageOrigin = capture.originOf(targetUrl);
  const recordPageUrl = () => pageInfo.url || targetUrl;

  ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    try {
      if (capture.matchesStream(details.url)) {
        streams = capture.applyCapture(streams, {
          id: String(details.id), url: details.url, type: capture.classify(details.url),
          origin: pageOrigin, pageUrl: recordPageUrl(), source: 'network', status: 'detected'
        });
        notify({ phase: 'capturing', count: streams.length });
      }
    } catch (_) { /* never break the page */ }
    callback({});
  });

  ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    try {
      const flat = normalizeIncomingHeaders(details.requestHeaders);
      const redacted = capture.cleanHeaders(flat, true);
      const raw = capture.cleanHeaders(flat, false);
      const key = String(details.id);
      pendingHeaders.set(key, { redacted, raw });
      if (Object.keys(redacted).length) {
        const idx = streams.findIndex(s => s.id === key || s.url === details.url);
        if (idx >= 0) {
          streams = streams.slice();
          streams[idx] = {
            ...streams[idx],
            headers: { ...(streams[idx].headers || {}), ...redacted },
            rawHeaders: { ...(streams[idx].rawHeaders || {}), ...raw },
            status: streams[idx].status === 'detected' ? 'headers' : streams[idx].status
          };
        }
      }
    } catch (_) { /* ignore */ }
    callback({});
  });

  ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (details, callback) => {
    try {
      const status = details.statusCode || 0;
      const contentType = readHeader(details.responseHeaders, 'content-type');
      if (status < 400 && capture.isCapturableUrl(details.url) &&
          (capture.STREAM_TYPE_RE.test(contentType) || capture.STREAM_EXT_RE.test(details.url))) {
        const key = String(details.id);
        const pend = pendingHeaders.get(key) || { redacted: {}, raw: {} };
        streams = capture.applyCapture(streams, {
          id: key, url: details.url, type: capture.classify(details.url, contentType), contentType,
          origin: pageOrigin, pageUrl: recordPageUrl(), source: 'network', status: 'confirmed',
          headers: pend.redacted, rawHeaders: pend.raw
        });
        notify({ phase: 'capturing', count: streams.length });
      }
    } catch (_) { /* ignore */ }
    callback({});
  });

  const forget = (details, callback) => { pendingHeaders.delete(String(details.id)); if (callback) callback({}); };
  ses.webRequest.onCompleted({ urls: ['<all_urls>'] }, forget);
  ses.webRequest.onErrorOccurred({ urls: ['<all_urls>'] }, forget);

  const win = new BrowserWindow({
    show: !!visible, width: 1280, height: 720,
    title: visible
      ? 'Stream capture — pass any check / click play, then it extracts'
      : 'stream-capture',
    webPreferences: {
      session: ses, javascript: true, images: !!visible,
      autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: !visible,
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true
    }
  });
  try { win.webContents.setAudioMuted(!visible); } catch (_) {}
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Only allow http(s) navigations inside the capture window (no file:// etc.).
  const guardNav = (event, url) => { if (!capture.isCapturableUrl(url)) event.preventDefault(); };
  win.webContents.on('will-navigate', guardNav);
  win.webContents.on('will-redirect', guardNav);
  if (visible) { try { win.focus(); } catch (_) {} }

  const runJs = (code) => withTimeout(win.webContents.executeJavaScript(code, true), 3000, null);
  const scanDom = async () => {
    try {
      const info = await runJs(PAGE_INFO_JS);
      if (info && typeof info === 'object') {
        pageInfo = { ...pageInfo, ...info };
        if (info.url) { try { pageOrigin = capture.originOf(info.url); } catch (_) {} }
      }
    } catch (_) { /* page may block JS */ }
    try {
      const media = await runJs(MEDIA_SCAN_JS);
      if (Array.isArray(media)) for (const u of media) domMedia.add(u);
    } catch (_) { /* page may block JS */ }
  };

  let thrown = null;
  let challenge = false;
  try {
    notify({ phase: 'loading', url: targetUrl });
    const effectiveTimeout = visible ? Math.max(timeoutMs, 45000) : timeoutMs;
    const effectiveSettle = visible ? Math.max(settleMs, 30000) : settleMs;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      win.webContents.once('did-finish-load', finish);
      win.webContents.once('did-fail-load', finish);
      setTimeout(finish, effectiveTimeout);
      win.loadURL(targetUrl).catch(finish);
    });
    await scanDom();
    try { await runJs(NUDGE_PLAY_JS); } catch (_) {}
    notify({ phase: 'settling', ms: effectiveSettle });
    // Listen in short slices: scan the DOM as it changes and stop early once
    // streams are found and things go quiet (visible mode gets a longer floor).
    const started = Date.now();
    const deadline = started + effectiveSettle;
    let lastCount = streams.length;
    let lastChange = Date.now();
    let lastScan = 0;
    while (Date.now() < deadline) {
      await sleep(1000);
      if (Date.now() - lastScan >= 2000) { lastScan = Date.now(); await scanDom(); }
      if (streams.length !== lastCount) { lastCount = streams.length; lastChange = Date.now(); notify({ phase: 'capturing', count: streams.length }); }
      const elapsed = Date.now() - started;
      const quietFor = Date.now() - lastChange;
      if (streams.length > 0 && quietFor > 6000 && elapsed > 8000) break;
    }
    await scanDom();
    challenge = capture.looksBlocked(pageInfo) || capture.looksBlocked({ url: win.webContents.getURL() });
    try { await runJs(STOP_JS); } catch (_) {}
    if (!visible) { try { win.webContents.stop(); } catch (_) {} }
  } catch (err) {
    thrown = err;
  }

  // Fire-and-forget teardown; must never delay returning results.
  try { win.destroy(); } catch (_) {}
  if (!visible) {
    // Hidden capture is throwaway: wipe everything after the run.
    try { const p = ses.clearStorageData(); if (p && p.catch) p.catch(() => {}); } catch (_) {}
    try { const p = ses.clearCache(); if (p && p.catch) p.catch(() => {}); } catch (_) {}
  }

  if (thrown) throw thrown;

  for (const url of domMedia) {
    if (!capture.isCapturableUrl(url)) continue;
    streams = capture.applyCapture(streams, {
      url, type: capture.classify(url), origin: pageOrigin, pageUrl: recordPageUrl(),
      pageTitle: pageInfo.ogTitle || pageInfo.title || '', source: 'dom', status: 'detected'
    });
  }

  const channelName = pageInfo.channelName || pageInfo.siteName || '';
  const pageTitle = pageInfo.ogTitle || pageInfo.title || '';
  streams = streams.map(s => ({
    ...s,
    pageUrl: s.pageUrl || recordPageUrl(),
    pageTitle: s.pageTitle || pageTitle,
    channelName: s.channelName || channelName
  }));

  const eligible = capture.selectEligible(streams, { focusMode });
  const result = {
    pageUrl: recordPageUrl(), pageTitle, siteName: pageInfo.siteName || '', channelName,
    totalCaptured: streams.length, eligible, focusMode, challenge
  };
  return { result, rawStreams: streams };
}

module.exports = { extractFromUrl, DEFAULT_UA, readHeader, normalizeIncomingHeaders };

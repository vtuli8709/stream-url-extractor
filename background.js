'use strict';

/* Stream URL Extractor - background service worker
 * Observes media URLs that the browser already requests and stores them
 * locally. It does not fetch, proxy, decrypt, or modify any stream. */

const STREAM_EXT_RE = /\.(m3u8|m3u|mpd|mp4|m4v|mov|mkv|webm|ts|m4s)(?:[?#]|$)/i;
const STREAM_TYPE_RE = /(mpegurl|mp2t|mp4|dash\+xml|mpeg-video|webm|ogg)/i;
const IGNORED_SCHEMES = /^(?:chrome-extension:|moz-extension:|about:|data:|blob:|javascript:|chrome:|edge:|file:)/i;

const DEFAULT_SETTINGS = Object.freeze({
  captureEnabled: true,
  redactSensitive: true,
  maxEntries: 300,
  focusMode: false,
  stopOnPlay: true
});

const SENSITIVE_HEADERS = new Set(['cookie', 'authorization', 'proxy-authorization']);
const HEADER_ALLOWLIST = new Set([
  'referer', 'origin', 'user-agent', 'accept', 'accept-language',
  'range', 'sec-fetch-site', 'sec-fetch-mode', 'x-requested-with',
  'cookie', 'authorization'
]);

let settings = { ...DEFAULT_SETTINGS };
let writeQueue = Promise.resolve();
let settingsRevision = 0;
// Bounded, short-lived metadata for requests not yet classified as media.
const pendingHeaders = new Map();
const PENDING_HEADER_TTL = 60000;
const MAX_PENDING_HEADERS = 500;
function prunePendingHeaders() {
  const cutoff = Date.now() - PENDING_HEADER_TTL;
  for (const [key, value] of pendingHeaders) {
    if (value.time < cutoff) pendingHeaders.delete(key);
  }
}
function requestKey(requestId, url) { return JSON.stringify([requestId, url]); }
function redactCachedHeaders(headers) {
  return cleanHeaders(Object.entries(headers).map(([name, value]) => ({ name, value })));
}
const settingsReady = refreshSettings().catch(() => { settings.captureEnabled = false; });

/* Serialize storage read-modify-write operations so concurrent webRequest
 * events cannot clobber each other's updates. */
function enqueue(task) {
  const guarded = async () => {
    await settingsReady;
    if (!settings.captureEnabled) return;
    return task();
  };
  writeQueue = writeQueue.then(guarded, guarded);
  return writeQueue;
}

async function refreshSettings() {
  const revision = settingsRevision;
  const stored = await chrome.storage.local.get('settings');
  if (revision !== settingsRevision) return;
  settings = { ...DEFAULT_SETTINGS, ...(stored.settings || {}) };
}

function maxEntries() {
  const n = Number(settings.maxEntries);
  return Number.isFinite(n) ? Math.min(2000, Math.max(20, Math.floor(n))) : 300;
}

function classify(url, contentType = '') {
  const path = String(url || '').split(/[?#]/)[0].toLowerCase();
  if (/\.m3u8?$/.test(path)) return 'HLS';
  if (/\.mpd$/.test(path)) return 'DASH';
  if (/\.(ts|m4s)$/.test(path)) return 'SEGMENT';
  if (/\.(mp4|m4v|mov|mkv|webm)$/.test(path)) return 'VIDEO';
  if (/mpegurl/i.test(contentType)) return 'HLS';
  if (/dash\+xml/i.test(contentType)) return 'DASH';
  if (/mp2t|mpeg-video|mp4|webm|ogg/i.test(contentType)) return 'VIDEO';
  return 'OTHER';
}

function cleanHeaders(headers) {
  const out = {};
  for (const h of headers || []) {
    const name = String(h.name || '');
    const key = name.toLowerCase();
    if (!HEADER_ALLOWLIST.has(key)) continue;
    let value = h.value != null ? String(h.value) : '';
    if (settings.redactSensitive && SENSITIVE_HEADERS.has(key)) value = '[redacted]';
    if (value.length > 600) value = value.slice(0, 600) + '…';
    out[name] = value;
  }
  return out;
}

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

async function updateBadge(count) {
  try {
    await chrome.action.setBadgeText({ text: count > 99 ? '99+' : String(count || '') });
    await chrome.action.setBadgeBackgroundColor({
      color: settings.captureEnabled ? '#1a73e8' : '#9aa0a6'
    });
  } catch (_) { /* badge is cosmetic */ }
}

async function refreshBadge() {
  const { streams = [] } = await chrome.storage.local.get('streams');
  await updateBadge(streams.length);
}

async function upsert(record) {
  await enqueue(async () => {
    const { streams = [] } = await chrome.storage.local.get('streams');
    if (!settings.captureEnabled) return;
    prunePendingHeaders();
    if (record.status === 'confirmed') {
      const key = requestKey(record.id, record.url);
      const pending = pendingHeaders.get(key);
      if (pending) record.headers = redactCachedHeaders(pending.headers);
      pendingHeaders.delete(key);
    }
    const now = new Date().toISOString();
    const idx = streams.findIndex(s => s.url === record.url);
    if (idx >= 0) {
      streams[idx] = {
        ...streams[idx],
        ...record,
        headers: { ...(streams[idx].headers || {}), ...(record.headers || {}) },
        lastSeen: now
      };
    } else {
      streams.unshift({
        id: record.id || makeId(),
        url: record.url,
        type: record.type || 'OTHER',
        origin: record.origin || '',
        pageUrl: record.pageUrl || '',
        pageTitle: record.pageTitle || '',
        tabId: record.tabId ?? -1,
        time: now,
        lastSeen: now,
        headers: record.headers || {},
        contentType: record.contentType || '',
        status: record.status || 'detected',
        source: record.source || 'network'
      });
    }
    const trimmed = streams.slice(0, maxEntries());
    await chrome.storage.local.set({ streams: trimmed });
    await updateBadge(trimmed.length);
  });
}

/* Some browsers reject 'extraHeaders' for observer listeners. Fall back to
 * the basic spec rather than losing capture entirely. */
function safeAdd(api, listener, filter, specs) {
  try {
    api.addListener(listener, filter, specs);
  } catch (_) {
    try {
      api.addListener(listener, filter, (specs || []).filter(s => s !== 'extraHeaders'));
    } catch (__) { /* webRequest unavailable in this browser */ }
  }
}

safeAdd(chrome.webRequest.onBeforeRequest, (details) => {
  const { url, requestId, tabId, initiator, originUrl } = details;
  if (!url || !/^https?:\/\//i.test(url) || IGNORED_SCHEMES.test(url)) return;
  if (!STREAM_EXT_RE.test(url)) return;
  upsert({
    id: requestId,
    url,
    type: classify(url),
    origin: initiator || originUrl || '',
    pageUrl: originUrl || initiator || '',
    tabId,
    source: 'network',
    status: 'detected'
  }).catch(() => {});
}, { urls: ['<all_urls>'] }, []);

safeAdd(chrome.webRequest.onBeforeSendHeaders, (details) => {
  const { requestId, url, requestHeaders } = details;
  if (!/^https?:\/\//i.test(url)) return;
  enqueue(async () => {
    const headers = cleanHeaders(requestHeaders);
    if (!Object.keys(headers).length) return;
    prunePendingHeaders();
    const key = requestKey(requestId, url);
    pendingHeaders.delete(key);
    pendingHeaders.set(key, { headers, time: Date.now() });
    while (pendingHeaders.size > MAX_PENDING_HEADERS) {
      pendingHeaders.delete(pendingHeaders.keys().next().value);
    }
    const { streams = [] } = await chrome.storage.local.get('streams');
    if (!settings.captureEnabled) return;
    const idx = streams.findIndex(s => s.id === requestId || s.url === url);
    if (idx < 0) return;
    streams[idx].headers = { ...(streams[idx].headers || {}), ...headers };
    if (streams[idx].status === 'detected') streams[idx].status = 'headers';
    await chrome.storage.local.set({ streams });
  }).catch(() => {});
}, { urls: ['<all_urls>'] }, ['requestHeaders', 'extraHeaders']);

safeAdd(chrome.webRequest.onHeadersReceived, (details) => {
  const { requestId, url, tabId, initiator, originUrl, responseHeaders = [], statusCode } = details;
  if (statusCode >= 400) return;
  if (!/^https?:\/\//i.test(url) || IGNORED_SCHEMES.test(url)) return;
  const ctHeader = responseHeaders.find(
    h => String(h.name || '').toLowerCase() === 'content-type'
  );
  const contentType = ctHeader ? String(ctHeader.value || '') : '';
  if (!STREAM_TYPE_RE.test(contentType) && !STREAM_EXT_RE.test(url)) return;
  upsert({
    id: requestId,
    url,
    type: classify(url, contentType),
    contentType,
    origin: initiator || originUrl || '',
    pageUrl: originUrl || initiator || '',
    tabId,
    source: 'network',
    status: 'confirmed'
  }).catch(() => {});
}, { urls: ['<all_urls>'] }, ['responseHeaders', 'extraHeaders']);

// Cleanup is serialized after header/response tasks; redirect hops use distinct URL keys.
function forgetRequest(details) {
  enqueue(() => {
    for (const key of pendingHeaders.keys()) {
      if (JSON.parse(key)[0] === details.requestId) pendingHeaders.delete(key);
    }
  }).catch(() => {});
}
safeAdd(chrome.webRequest.onCompleted, forgetRequest, { urls: ['<all_urls>'] }, []);
safeAdd(chrome.webRequest.onErrorOccurred, forgetRequest, { urls: ['<all_urls>'] }, []);

/* Media elements found in the DOM by content.js or a manual tab scan. */
chrome.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== 'MEDIA_FOUND' || !Array.isArray(message.urls)) return;
  const pageUrl = typeof message.pageUrl === 'string' ? message.pageUrl : '';
  const pageTitle = typeof message.title === 'string' ? message.title : '';
  let origin = '';
  try { origin = pageUrl ? new URL(pageUrl).origin : ''; } catch (_) { /* ignore */ }
  for (const url of message.urls) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) continue;
    upsert({
      url,
      type: classify(url),
      pageUrl,
      pageTitle,
      tabId: sender?.tab?.id ?? -1,
      origin,
      source: 'dom',
      status: 'detected'
    }).catch(() => {});
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.settings) {
    settingsRevision++;
    settings = { ...DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
    if (!settings.captureEnabled) pendingHeaders.clear();
    if (settings.redactSensitive) {
      for (const pending of pendingHeaders.values()) pending.headers = redactCachedHeaders(pending.headers);
    }
  }
  if (changes.streams) {
    updateBadge((changes.streams.newValue || []).length);
  } else if (changes.settings) {
    refreshBadge();
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const current = await chrome.storage.local.get({ settings: DEFAULT_SETTINGS, streams: [] });
    await chrome.storage.local.set({
      settings: { ...DEFAULT_SETTINGS, ...(current.settings || {}) },
      streams: current.streams || []
    });
    await refreshBadge();
  } catch (_) { /* will initialize on next event */ }
});

settingsReady.then(refreshBadge).catch(() => {});

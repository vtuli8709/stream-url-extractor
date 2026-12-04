'use strict';

/* Framework-agnostic capture logic.
 *
 * Reuses the filters, classification, header allowlist and redaction, and
 * dedupe behavior from the Nookstead browser extension
 * (background.js, MIT). No browser APIs here so it can be unit tested. */

const STREAM_EXT_RE = /\.(m3u8|m3u|mpd|mp4|m4v|mov|mkv|webm|ts|m4s)(?:[?#]|$)/i;
const STREAM_TYPE_RE = /(mpegurl|mp2t|mp4|dash\+xml|mpeg-video|webm|ogg)/i;
const IGNORED_SCHEMES = /^(?:chrome-extension:|moz-extension:|about:|data:|blob:|javascript:|chrome:|edge:|file:)/i;
const BLOCKED_RE = /(just a moment|attention required|checking your browser|ddos-guard|verify you are human|enable javascript and cookies|cf[-_]chl|challenge-platform)/i;

const SENSITIVE_HEADERS = new Set(['cookie', 'authorization', 'proxy-authorization']);
const HEADER_ALLOWLIST = new Set([
  'referer', 'origin', 'user-agent', 'accept', 'accept-language',
  'range', 'sec-fetch-site', 'sec-fetch-mode', 'x-requested-with',
  'cookie', 'authorization'
]);

const PLAYABLE_TYPES = new Set(['HLS', 'DASH', 'VIDEO']);

function isHttp(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

/* classify(url, contentType) -> 'HLS' | 'DASH' | 'SEGMENT' | 'VIDEO' | 'OTHER' */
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

function isCapturableUrl(url) {
  return isHttp(url) && !IGNORED_SCHEMES.test(url);
}

/* Would this request qualify as a media stream request? */
function matchesStream(url, contentType = '') {
  return isCapturableUrl(url) && (STREAM_EXT_RE.test(url) || STREAM_TYPE_RE.test(contentType));
}

/* headers: array of {name, value} (webRequest) OR object. Redacts secrets. */
function cleanHeaders(headers, redactSensitive = true) {
  const out = {};
  const entries = Array.isArray(headers)
    ? headers.map(h => [String(h.name || ''), h.value != null ? String(h.value) : ''])
    : Object.entries(headers || {}).map(([k, v]) => [k, v != null ? String(v) : '']);
  for (const [name, rawValue] of entries) {
    const key = name.toLowerCase();
    if (!HEADER_ALLOWLIST.has(key)) continue;
    let value = rawValue;
    if (redactSensitive && SENSITIVE_HEADERS.has(key)) value = '[redacted]';
    if (value.length > 600) value = value.slice(0, 600) + '…';
    out[name] = value;
  }
  return out;
}

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/* Immutable upsert keyed by URL. record: partial stream fields. */
function applyCapture(streams, record) {
  const list = Array.isArray(streams) ? streams : [];
  if (!record || !record.url) return list;
  const now = new Date().toISOString();
  const idx = list.findIndex(s => s.url === record.url);
  if (idx >= 0) {
    const merged = list.slice();
    merged[idx] = {
      ...merged[idx],
      ...record,
      headers: { ...(merged[idx].headers || {}), ...(record.headers || {}) },
      rawHeaders: { ...(merged[idx].rawHeaders || {}), ...(record.rawHeaders || {}) },
      lastSeen: now
    };
    return merged;
  }
  return [{
    id: record.id || makeId(),
    url: record.url,
    type: record.type || 'OTHER',
    origin: record.origin || '',
    pageUrl: record.pageUrl || '',
    pageTitle: record.pageTitle || '',
    channelName: record.channelName || '',
    time: now,
    lastSeen: now,
    headers: record.headers || {},        // redacted copy, safe to show
    rawHeaders: record.rawHeaders || {},  // main-process only, never sent to renderer
    contentType: record.contentType || '',
    status: record.status || 'detected',
    source: record.source || 'network'
  }, ...list];
}

/* Focus-mode key: collapse duplicate signed URLs of the same playlist/media. */
function canonicalKey(url, type) {
  if (type === 'HLS' || type === 'DASH') {
    try { const u = new URL(url); return `${type}:${u.origin}${u.pathname}`; }
    catch (_) { return `${type}:${url}`; }
  }
  return `${type}:${url}`;
}

/* Eligible = playable type, http(s); focus mode hides segments and keeps the
 * newest entry per canonical stream. Sorted newest first. */
function selectEligible(streams, { focusMode = true, maxEntries = 200 } = {}) {
  const playable = (Array.isArray(streams) ? streams : [])
    .filter(s => s && isCapturableUrl(s.url) && PLAYABLE_TYPES.has(s.type));
  let chosen;
  if (focusMode) {
    const byKey = new Map();
    for (const s of playable) {
      const key = canonicalKey(s.url, s.type);
      const prev = byKey.get(key);
      if (!prev || String(s.lastSeen || s.time) >= String(prev.lastSeen || prev.time)) {
        byKey.set(key, s);
      }
    }
    chosen = [...byKey.values()];
  } else {
    chosen = playable;
  }
  chosen.sort((a, b) => String(b.lastSeen || b.time).localeCompare(String(a.lastSeen || a.time)));
  return chosen.slice(0, maxEntries);
}

/* Origin for Referer/Origin injection. */
function originOf(url) {
  try { return new URL(url).origin; } catch (_) { return ''; }
}

/* Does page metadata look like a bot check / JS gate? We only report it. */
function looksBlocked(info) {
  if (!info) return false;
  return BLOCKED_RE.test([info.title, info.ogTitle, info.url].filter(Boolean).join(' '));
}

module.exports = {
  STREAM_EXT_RE, STREAM_TYPE_RE, IGNORED_SCHEMES,
  SENSITIVE_HEADERS, HEADER_ALLOWLIST, PLAYABLE_TYPES,
  isHttp, isCapturableUrl, matchesStream, classify,
  cleanHeaders, makeId, applyCapture, canonicalKey, selectEligible, originOf, looksBlocked
};

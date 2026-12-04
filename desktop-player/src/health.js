'use strict';

/* Stream health checker (main process).
 *
 * Neutral reachability check for URLs the user already captured. This does NOT
 * try to bypass anything: no token generation, no session theft, no geo/paywall
 * workarounds. A "down" result means this app could not reach it from here.
 */

const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36';
const MAX_BODY = 512 * 1024;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 8000;

const STATES = new Set(['live', 'down', 'expired', 'restricted', 'unknown']);

/* Parse a signed-URL expiry (seconds or milliseconds) from common query keys. */
function expiryOf(rawUrl) {
  try {
    const u = new URL(rawUrl);
    for (const key of ['expires', 'expire', 'exp', 'e']) {
      const v = u.searchParams.get(key);
      if (!v || !/^\d+$/.test(v)) continue;
      let n = Number(v);
      if (!Number.isFinite(n) || n <= 0) continue;
      if (String(v).length > 12) n = Math.floor(n / 1000); // ms -> s
      return n * 1000;
    }
  } catch (_) { /* ignore */ }
  return 0;
}

/* First non-comment line of a playlist, resolved against its base URL. */
function firstMediaLine(body, baseUrl) {
  for (const line of String(body || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    try { return new URL(t, baseUrl).toString(); } catch (_) { return ''; }
  }
  return '';
}

function fetchUrl(rawUrl, { referer = '', timeoutMs = TIMEOUT_MS, range = 'bytes=0-524287', redirects = 0 } = {}) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(rawUrl); } catch (_) { return resolve({ error: 'invalid url' }); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return resolve({ error: 'unsupported protocol' });
    const mod = u.protocol === 'https:' ? https : http;
    const headers = { 'User-Agent': DEFAULT_UA, Accept: '*/*' };
    if (referer) headers.Referer = referer;
    if (range) headers.Range = range;

    let req;
    try {
      req = mod.request(u, { method: 'GET', headers }, (res) => {
        const status = res.statusCode || 0;
        const loc = res.headers.location;
        if (status >= 300 && status < 400 && loc) {
          res.resume();
          if (redirects >= MAX_REDIRECTS) return resolve({ error: 'too many redirects' });
          let next;
          try { next = new URL(loc, u).toString(); } catch (_) { return resolve({ error: 'bad redirect' }); }
          return resolve(fetchUrl(next, { referer, timeoutMs, range, redirects: redirects + 1 }));
        }
        const chunks = [];
        let size = 0;
        res.on('data', (d) => {
          if (size < MAX_BODY) { chunks.push(d); size += d.length; }
        });
        res.on('end', () => resolve({
          status,
          headers: res.headers,
          contentType: String(res.headers['content-type'] || ''),
          body: Buffer.concat(chunks).toString('utf8'),
          url: u.toString()
        }));
        res.on('error', (e) => resolve({ error: e && e.message ? e.message : 'response error', status }));
      });
    } catch (e) {
      return resolve({ error: e && e.message ? e.message : 'request failed' });
    }
    req.setTimeout(timeoutMs, () => { try { req.destroy(new Error('timeout')); } catch (_) {} });
    req.on('error', (e) => resolve({ error: e && e.message ? e.message : 'network error' }));
    req.end();
  });
}

/* Verify an HLS playlist, following a master playlist to one media playlist
 * and then touching the first segment so we know media actually loads. */
async function probeHls(url, referer, depth = 0) {
  const r = await fetchUrl(url, { referer });
  if (r.error) return { ok: false, reason: 'playlist: ' + r.error };
  if (r.status === 401 || r.status === 403) return { ok: false, restricted: true, httpStatus: r.status, reason: 'HTTP ' + r.status };
  if (r.status < 200 || r.status >= 400) return { ok: false, httpStatus: r.status, reason: 'HTTP ' + r.status };
  const body = r.body || '';
  if (!body.trimStart().startsWith('#EXTM3U')) return { ok: false, httpStatus: r.status, reason: 'not a playlist' };
  const kind = /#EXT-X-ENDLIST/i.test(body) ? 'vod' : 'live';
  const next = firstMediaLine(body, r.url || url);
  if (next && /\.m3u8(\?|#|$)/i.test(next) && depth < 2) {
    const sub = await probeHls(next, referer, depth + 1);
    return { ok: sub.ok, kind, restricted: sub.restricted, httpStatus: sub.httpStatus || r.status, reason: sub.reason };
  }
  if (next) {
    const seg = await fetchUrl(next, { referer, range: 'bytes=0-1023' });
    if (seg.error) return { ok: false, kind, httpStatus: r.status, reason: 'segment: ' + seg.error };
    if (seg.status === 401 || seg.status === 403) return { ok: false, restricted: true, kind, httpStatus: seg.status, reason: 'segment HTTP ' + seg.status };
    if (seg.status < 200 || seg.status >= 400) return { ok: false, kind, httpStatus: seg.status, reason: 'segment HTTP ' + seg.status };
  }
  return { ok: true, kind, httpStatus: r.status, reason: kind === 'live' ? 'live playlist' : 'vod playlist' };
}

async function checkStream(rawUrl, opts = {}) {
  const checkedAt = new Date().toISOString();
  const referer = typeof opts.referer === 'string' ? opts.referer : '';
  if (!rawUrl) return { state: 'unknown', checkedAt, reason: 'no url' };

  const exp = expiryOf(rawUrl);
  if (exp && exp < Date.now()) {
    return { state: 'expired', checkedAt, reason: 'signed URL expired' };
  }

  const r = await fetchUrl(rawUrl, { referer });
  if (r.error) return { state: 'down', checkedAt, reason: r.error };

  const status = r.status;
  if (status === 401 || status === 403) {
    return { state: 'restricted', checkedAt, httpStatus: status, reason: 'needs session/referer (HTTP ' + status + ')' };
  }
  if (status < 200 || status >= 400) {
    return { state: 'down', checkedAt, httpStatus: status, reason: 'HTTP ' + status };
  }

  const body = r.body || '';
  const isHls = /\.m3u8(\?|#|$)/i.test(rawUrl) || /mpegurl/i.test(r.contentType) || body.trimStart().startsWith('#EXTM3U');
  if (isHls) {
    const p = await probeHls(rawUrl, referer);
    if (!p.ok) {
      return {
        state: p.restricted ? 'restricted' : 'down',
        checkedAt, httpStatus: p.httpStatus || status, kind: p.kind || '',
        reason: p.reason || 'playlist check failed'
      };
    }
    return { state: 'live', checkedAt, httpStatus: p.httpStatus || status, kind: p.kind || '', reason: p.reason || 'playlist ok' };
  }

  const isDash = /\.mpd(\?|#|$)/i.test(rawUrl) || /dash\+xml/i.test(r.contentType) || /<MPD[\s>]/i.test(body);
  if (isDash) {
    if (!/<MPD[\s>]/i.test(body)) return { state: 'down', checkedAt, httpStatus: status, reason: 'not a valid MPD' };
    return { state: 'live', checkedAt, httpStatus: status, kind: 'dash', reason: 'dash manifest ok' };
  }

  return { state: 'live', checkedAt, httpStatus: status, kind: 'direct', reason: 'HTTP ' + status };
}

/* Normalize a stored health record so imports/files can't inject junk. */
function normalizeHealth(h) {
  if (!h || typeof h !== 'object') return null;
  const str = (v, n) => (v == null ? '' : String(v)).slice(0, n);
  const state = STATES.has(h.state) ? h.state : 'unknown';
  const httpStatus = Number.isFinite(Number(h.httpStatus)) ? Number(h.httpStatus) : 0;
  return {
    state,
    checkedAt: str(h.checkedAt, 40),
    httpStatus,
    kind: str(h.kind, 20),
    reason: str(h.reason, 200)
  };
}

module.exports = { checkStream, normalizeHealth, expiryOf, firstMediaLine, fetchUrl, STATES };

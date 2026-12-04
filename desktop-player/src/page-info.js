'use strict';

/* Scripts injected into the hidden capture window via webContents.executeJavaScript.
 * Self-contained strings; no Node APIs inside. Kept generic — no hardcoded
 * streaming-site domains or selectors for specific services. */

const MEDIA_SCAN_JS = `(function () {
  var MEDIA_SELECTOR = 'video,audio,source,track,embed,object';
  var URL_ATTRS = ['src', 'data-src', 'data-url', 'data-video', 'href'];
  var found = [];
  var seen = {};
  function add(v) {
    if (typeof v !== 'string') return;
    v = v.trim();
    if (!/^https?:\\/\\//i.test(v)) return;
    if (!seen[v]) { seen[v] = 1; found.push(v); }
  }
  try {
    var els = document.querySelectorAll(MEDIA_SELECTOR);
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      for (var a = 0; a < URL_ATTRS.length; a++) {
        var attr = URL_ATTRS[a];
        if (el.getAttribute) add(el.getAttribute(attr));
      }
      add(el.currentSrc); add(el.src);
    }
  } catch (e) {}
  return found;
})()`;

/* Extract page + best-effort channel/publisher name. Generic heuristics only. */
const PAGE_INFO_JS = `(function () {
  function clean(s) { return (s == null ? '' : String(s)).replace(/\\s+/g, ' ').trim(); }
  function meta(name) {
    try {
      var sels = ['meta[property="' + name + '"]', 'meta[name="' + name + '"]'];
      for (var i = 0; i < sels.length; i++) {
        var el = document.querySelector(sels[i]);
        var v = el && el.getAttribute('content');
        if (clean(v)) return clean(v);
      }
    } catch (e) {}
    return '';
  }
  function jsonLdValues() {
    var out = [];
    try {
      var nodes = document.querySelectorAll('script[type="application/ld+json"]');
      for (var i = 0; i < nodes.length; i++) {
        var txt = nodes[i].textContent || '';
        try { out.push(JSON.parse(txt)); } catch (e) {}
      }
    } catch (e) {}
    return out;
  }
  function nameOf(x) {
    if (!x) return '';
    if (typeof x === 'string') return clean(x);
    if (typeof x === 'object') return clean(x.name || x.alternateName || x.legalName || '');
    return '';
  }
  function walk(obj, fn, depth) {
    if (!obj || depth > 6) return;
    fn(obj);
    if (Array.isArray(obj)) { for (var i = 0; i < obj.length; i++) walk(obj[i], fn, depth + 1); }
    else if (typeof obj === 'object') { for (var k in obj) { try { walk(obj[k], fn, depth + 1); } catch (e) {} } }
  }
  var CHANNEL_KEYS = ['channelName', 'channel', 'uploader', 'creator', 'author', 'broadcaster', 'publisher', 'brand'];
  function fromJsonLd() {
    var channel = ''; var site = '';
    var docs = jsonLdValues();
    for (var d = 0; d < docs.length; d++) {
      walk(docs[d], function (o) {
        if (!o || typeof o !== 'object') return;
        var types = Array.isArray(o['@type']) ? o['@type'].join(',') : String(o['@type'] || '');
        var isVideo = /VideoObject|BroadcastEvent|Clip|MediaObject/i.test(types);
        var isChannel = /BroadcastService|TelevisionStation|RadioStation/i.test(types);
        for (var k = 0; k < CHANNEL_KEYS.length; k++) {
          if (!channel && o[CHANNEL_KEYS[k]]) { var n = nameOf(o[CHANNEL_KEYS[k]]); if (n) channel = n; }
        }
        if (!channel && isVideo && nameOf(o.author)) channel = nameOf(o.author);
        if (!channel && isChannel && nameOf(o.name)) channel = nameOf(o.name);
        if (!site && nameOf(o.publisher)) site = nameOf(o.publisher);
      }, 0);
    }
    return { channel: channel, site: site };
  }
  function domChannel() {
    // Prefer explicit channel/author markup, then fall back to a generic hint scan.
    var sels = [
      '[itemprop="author"] [itemprop="name"]',
      '[data-channel-name]', '[data-channel]', '[data-uploader]', '[data-author]',
      '.channel-name', '.channel-title', '[class*="channel-name"]', '[class*="channelName"]',
      '[class*="uploader"]', '[class*="author"]', '[class*="byline"]',
      'a[href*="/channel/"]', 'a[href*="/@"]', 'a[href*="/user/"]'
    ];
    for (var s = 0; s < sels.length; s++) {
      try {
        var els = document.querySelectorAll(sels[s]);
        for (var i = 0; i < els.length && i < 40; i++) {
          var el = els[i];
          var t = clean(
            (el.getAttribute && (el.getAttribute('data-channel-name') || el.getAttribute('data-channel') ||
              el.getAttribute('data-uploader') || el.getAttribute('data-author'))) || el.textContent
          );
          if (t && t.length >= 1 && t.length <= 120) return t;
        }
      } catch (e) {}
    }
    var hints = ['channel', 'uploader', 'byline', 'author', 'publisher', 'owner', 'profile-name', 'username'];
    try {
      var all = document.querySelectorAll('[class],[id],[itemprop],[rel]');
      for (var j = 0; j < all.length && j < 4000; j++) {
        var node = all[j];
        var hay = ((node.getAttribute('class') || '') + ' ' + (node.id || '') + ' ' +
          (node.getAttribute('itemprop') || '') + ' ' + (node.getAttribute('rel') || '')).toLowerCase();
        for (var h = 0; h < hints.length; h++) {
          if (hay.indexOf(hints[h]) !== -1) {
            var txt = clean(node.textContent);
            if (txt && txt.length >= 1 && txt.length <= 120) return txt;
          }
        }
      }
    } catch (e) {}
    return '';
  }
  var ld = fromJsonLd();
  var title = clean(document.title);
  var ogTitle = meta('og:title');
  var siteName = meta('og:site_name') || meta('application-name') || ld.site ||
    (function () { try { return location.hostname.replace(/^www\\./, ''); } catch (e) { return ''; } })();
  var channelName =
    meta('og:video:actor') ||
    meta('og:article:author') || meta('article:author') ||
    meta('author') || meta('og:author') || meta('twitter:creator') || meta('profile:username') ||
    ld.channel ||
    (function () { var l = document.querySelector('link[rel="author"]'); return l ? clean(l.getAttribute('title') || l.getAttribute('href') || '') : ''; })() ||
    domChannel() ||
    meta('twitter:site') ||
    siteName || '';
  // Strip a trailing " - Site" / "| Channel" style suffix from title fallbacks only if channel empty.
  return {
    url: (function () { try { return location.href; } catch (e) { return ''; } })(),
    title: title,
    ogTitle: ogTitle,
    siteName: siteName,
    channelName: clean(channelName)
  };
})()`;

/* Encourage page players to start so streams are actually requested. */
const NUDGE_PLAY_JS = `(function () {
  try {
    var els = document.querySelectorAll('video,audio');
    for (var i = 0; i < els.length; i++) {
      try { els[i].muted = true; var p = els[i].play(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
    }
  } catch (e) {}
  return true;
})()`;

const STOP_JS = `(function () {
  try { var els = document.querySelectorAll('video,audio'); for (var i = 0; i < els.length; i++) { try { els[i].pause(); } catch (e) {} } } catch (e) {}
  return true;
})()`;

module.exports = { MEDIA_SCAN_JS, PAGE_INFO_JS, NUDGE_PLAY_JS, STOP_JS };

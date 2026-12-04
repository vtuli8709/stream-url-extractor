(() => {
  'use strict';

  const seen = new Set();
  const MEDIA_SELECTOR = 'video,audio,source,track,embed,object';
  const URL_ATTRS = ['src', 'data-src', 'data-url', 'data-video', 'href'];
  let scheduled = false;

  function isHttp(value) {
    return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
  }

  function collect() {
    const found = new Set();
    document.querySelectorAll(MEDIA_SELECTOR).forEach((el) => {
      for (const attr of URL_ATTRS) {
        const value = el.getAttribute && el.getAttribute(attr);
        if (isHttp(value)) found.add(value.trim());
      }
      if (isHttp(el.currentSrc)) found.add(el.currentSrc.trim());
      if (isHttp(el.src)) found.add(el.src.trim());
    });

    const fresh = [...found].filter(url => !seen.has(url));
    if (!fresh.length) return;
    fresh.forEach(url => seen.add(url));

    try {
      const promise = chrome.runtime.sendMessage({
        type: 'MEDIA_FOUND',
        urls: fresh,
        pageUrl: location.href,
        title: document.title || ''
      });
      if (promise && typeof promise.catch === 'function') promise.catch(() => {});
    } catch (_) { /* extension context may have been reloaded */ }
  }

  function start() {
    collect();
    if (!document.documentElement) return;
    const observer = new MutationObserver(() => {
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        collect();
      });
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['src', 'data-src', 'data-url', 'currentSrc']
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }

  /* Called by the popup just before VLC takes over the stream. */
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (!message || message.type !== 'PAUSE_MEDIA') return false;
    let paused = 0;
    document.querySelectorAll('video,audio').forEach((element) => {
      try {
        if (!element.paused) {
          element.pause();
          paused++;
        }
        element.muted = true;
      } catch (_) { /* some players lock their media element */ }
    });
    if (typeof respond === 'function') respond({ paused });
    return true;
  });
})();

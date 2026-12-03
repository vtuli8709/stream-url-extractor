'use strict';

const listEl = document.getElementById('list');
const searchEl = document.getElementById('search');
const countEl = document.getElementById('countLabel');
const pauseBtn = document.getElementById('pauseBtn');
const focusBtn = document.getElementById('focusBtn');
const toastEl = document.getElementById('toast');

let streams = [];
let settings = {
  captureEnabled: true,
  redactSensitive: true,
  maxEntries: 300,
  focusMode: false,
  stopOnPlay: true
};

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Commands target PowerShell 7.3+ (standard native argument passing).
function dquote(value) {
  const text = String(value ?? '');
  if (/[\r\n\0]/.test(text)) throw new Error('Unsafe control character in command');
  return "'" + text.replace(/'/g, "''") + "'";
}

function hostOf(url) {
  try { return new URL(url).hostname; } catch (_) { return 'unknown host'; }
}

function formatTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

function getById(id) {
  return streams.find(item => item.id === id);
}

function headerEntries(item) {
  return Object.entries(item.headers || {})
    .filter(([name, value]) => /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name) && value && value !== '[redacted]' && !/[\r\n\0]/.test(String(value)));
}

function headerText(item) {
  const entries = headerEntries(item);
  return entries.length
    ? entries.map(([key, value]) => `${key}: ${value}`).join('\n')
    : 'No headers captured for this request.';
}

function mpvCommand(item) {
  const fields = headerEntries(item)
    .map(([key, value]) => `${key}: ${value}`)
    .join(',');
  const parts = ['mpv', dquote(item.url)];
  if (fields) parts.push(`--http-header-fields=${dquote(fields)}`);
  return parts.join(' ');
}

function ffmpegCommand(item) {
  const headerExpression = headerEntries(item)
    .map(([key, value]) => dquote(`${key}: ${value}`) + ' + "`r`n"')
    .join(' + ');
  const parts = ['ffmpeg'];
  if (headerExpression) parts.push(`-headers (${headerExpression})`);
  parts.push('-i', dquote(item.url), '-c', 'copy', dquote('stream-output.mp4'));
  return parts.join(' ');
}

function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toastEl.classList.remove('show'), 1900);
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${label} copied`);
  } catch (_) {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
      toast(`${label} copied`);
    } catch (__) {
      toast('Copy failed - select the text manually');
    }
    area.remove();
  }
}

/* Stop playback in the tab the stream came from, so only VLC plays it. */
async function stopBrowserStream(item) {
  const tabIds = [];
  if (Number.isInteger(item.tabId) && item.tabId >= 0) {
    tabIds.push(item.tabId);
  } else {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab && tab.id != null) tabIds.push(tab.id);
    } catch (_) { /* fall through */ }
  }
  for (const tabId of tabIds) {
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'PAUSE_MEDIA', url: item.url });
    } catch (_) { /* no content script in that tab - nothing to pause */ }
  }
}

/* Ask the local native host to start the proxy (if needed) and open VLC.
 * The Referer is the page the stream was captured from. */
async function playInVlc(item, mode = 'new') {
  toast(mode === 'new' ? 'Opening VLC in a new window…' : 'Switching VLC to this stream…');
  try {
    const h = item.headers || {};
    const referer = h.Referer || h.referer || item.pageUrl || item.origin || '';
    const userAgent = h['User-Agent'] || h['user-agent'] || '';
    const result = await chrome.runtime.sendNativeMessage('com.streamurl.player', {
      type: 'play',
      url: item.url,
      referer,
      userAgent,
      mode
    });
    if (result && result.ok) {
      if (settings.stopOnPlay) await stopBrowserStream(item);
      toast('VLC launched');
    } else {
      toast(`Launcher error: ${(result && result.error) || 'unknown'}`);
    }
  } catch (error) {
    toast('VLC launcher not installed - run setup-native-host.ps1 (Chromium) or setup-native-host-firefox.ps1 (Firefox)');
  }
}

/* Send an already-captured stream to the standalone app over localhost.
 * No raw Cookie/Authorization; only allowlisted headers; nothing persisted. */
async function sendToApp(item) {
  const h = item.headers || {};
  const headerObj = {};
  for (const [key, value] of headerEntries(item)) headerObj[key] = value;
  const pick = (name) => h[name] || h[name.toLowerCase()] || '';
  const payload = {
    url: item.url,
    type: item.type || 'OTHER',
    channelName: item.pageTitle || item.origin || '',
    pageTitle: item.pageTitle || '',
    pageUrl: item.pageUrl || item.origin || '',
    origin: item.origin || '',
    referer: pick('Referer') || item.pageUrl || item.origin || '',
    userAgent: pick('User-Agent'),
    headers: headerObj
  };
  try {
    const res = await fetch('http://127.0.0.1:47615/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (res && res.ok) {
      await stopBrowserStream(item);   // pause + mute in the source tab so only the app plays
      toast('Sent to app - browser paused');
    } else toast('App rejected it - is the app running?');
  } catch (_) {
    toast('Could not reach app on 127.0.0.1:47615 - start the app');
  }
}

function streamRank(item) {
  try {
    const expires = Number(new URL(item.url).searchParams.get('expires'));
    if (Number.isFinite(expires) && expires > 0) return expires;
  } catch (_) { /* fall back to capture time */ }
  return ((new Date(item.time || 0).getTime()) || 0) / 1000;
}

function streamKey(item) {
  try {
    const url = new URL(item.url);
    const path = url.pathname.replace(/-\d{8,}(?=\.[^.]+$)/, '');
    return url.host.toLowerCase() + path.toLowerCase();
  } catch (_) {
    return String(item.url || '').split('?')[0].toLowerCase();
  }
}

/* Focus mode: one entry per stream, preferring the newest signed token and
 * dropping segment files so only the playlist link is shown. */
function focusStreams(list) {
  const groups = new Map();
  for (const item of list) {
    if (item.type === 'SEGMENT' || item.type === 'OTHER') continue;
    const key = streamKey(item);
    const previous = groups.get(key);
    if (!previous || streamRank(item) >= streamRank(previous)) groups.set(key, item);
  }
  return [...groups.values()];
}

function visibleStreams() {
  let result = settings.focusMode ? focusStreams(streams) : streams;
  const query = searchEl.value.trim().toLowerCase();
  if (!query) return result;
  return result.filter(item =>
    [item.url, item.type, item.origin, item.pageTitle, hostOf(item.url)]
      .some(value => String(value || '').toLowerCase().includes(query))
  );
}

function render() {
  const items = visibleStreams();
  countEl.textContent = `${streams.length} captured${items.length !== streams.length ? ` · ${items.length} shown` : ''}`;
  pauseBtn.textContent = settings.captureEnabled ? '⏸' : '▶';
  pauseBtn.title = settings.captureEnabled ? 'Pause capture' : 'Resume capture';
  focusBtn.textContent = settings.focusMode ? 'Focus: On' : 'Focus: Off';
  focusBtn.title = settings.focusMode
    ? 'Showing only the current stream - click to show everything'
    : 'Showing everything - click to show only the current stream';

  if (!items.length) {
    listEl.innerHTML = `
      <div class="empty">
        <div>
          <strong>${streams.length ? 'No matches' : 'Nothing captured yet'}</strong>
          <span>${streams.length ? 'Try turning Focus off or changing the filter.' : 'Play a media stream in a tab, then open this popup. You can also click “Scan tab”.'}</span>
        </div>
      </div>`;
    return;
  }

  listEl.innerHTML = items.map((item) => {
    const id = escapeHtml(item.id);
    const url = escapeHtml(item.url);
    const origin = item.origin ? `from ${escapeHtml(item.origin)}` : '';
    const page = item.pageTitle ? ` · ${escapeHtml(item.pageTitle)}` : '';
    const meta = [origin + page, item.status === 'confirmed' ? 'confirmed' : '']
      .filter(Boolean).join(' · ');
    return `
      <article class="card" data-id="${id}">
        <div class="card-head">
          <span class="badge ${escapeHtml(item.type || 'OTHER')}">${escapeHtml(item.type || 'OTHER')}</span>
          <span class="host" title="${url}">${escapeHtml(hostOf(item.url))}</span>
          <time>${escapeHtml(formatTime(item.time))}</time>
        </div>
        <div class="url playable" data-action="play" data-id="${id}" title="Click to play in VLC">${url}</div>
        ${meta ? `<div class="meta">${meta}</div>` : ''}
        <div class="card-actions">
          <button class="mini" data-action="send-to-app" data-id="${id}" title="Send this stream to the Stream URL Extractor app and play it in-app">Send to app</button>
          <button class="mini play" data-action="play-new" data-id="${id}" title="Open in a separate VLC window">▶ New window</button>
          <button class="mini play alt" data-action="play-same" data-id="${id}" title="Replace what is playing in the existing VLC window">▶ Same window</button>
          <button class="mini" data-action="copy-url" data-id="${id}">Copy URL</button>
          <button class="mini" data-action="copy-headers" data-id="${id}">Headers</button>
          <button class="mini" data-action="mpv" data-id="${id}" title="Copy command for PowerShell 7.3 or newer">mpv (PowerShell)</button>
          <button class="mini" data-action="ffmpeg" data-id="${id}" title="Copy command for PowerShell 7.3 or newer">ffmpeg (PowerShell)</button>
          <button class="mini" data-action="open" data-id="${id}">Open</button>
          <button class="mini danger" data-action="delete" data-id="${id}" title="Remove this entry">✕</button>
        </div>
        <details><summary>Request headers</summary><pre>${escapeHtml(headerText(item))}</pre></details>
      </article>`;
  }).join('');
}

async function loadState() {
  const state = await chrome.storage.local.get({ settings: {}, streams: [] });
  settings = { ...settings, ...(state.settings || {}) };
  streams = Array.isArray(state.streams) ? state.streams : [];
  render();
}

async function removeEntry(id) {
  await chrome.storage.local.set({ streams: streams.filter(item => item.id !== id) });
  toast('Entry removed');
}

async function scanTab() {
  if (!settings.captureEnabled) return toast('Resume capture before scanning');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id == null) return toast('No active tab');
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const found = new Set();
        document.querySelectorAll('video,audio,source,track,embed,object').forEach((el) => {
          for (const attr of ['src', 'data-src', 'data-url', 'data-video', 'href']) {
            const value = el.getAttribute && el.getAttribute(attr);
            if (value && /^https?:\/\//i.test(value.trim())) found.add(value.trim());
          }
          if (el.currentSrc && /^https?:\/\//i.test(el.currentSrc)) found.add(el.currentSrc.trim());
        });
        return { urls: [...found], pageUrl: location.href, title: document.title || '' };
      }
    });
    const data = results && results[0] && results[0].result;
    if (!data || !data.urls.length) return toast('No media URLs found in this tab');
    await chrome.runtime.sendMessage({ type: 'MEDIA_FOUND', ...data });
    toast(`Found ${data.urls.length} media URL${data.urls.length === 1 ? '' : 's'}`);
  } catch (_) {
    toast('Cannot scan this page (browser-internal pages are blocked)');
  }
}

function exportJson() {
  const payload = JSON.stringify({
    exportedAt: new Date().toISOString(),
    streams
  }, null, 2);
  const blob = new Blob([payload], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `stream-urls-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast('JSON exported');
}

listEl.addEventListener('click', async (event) => {
  const control = event.target.closest('[data-action]');
  if (!control) return;
  const item = getById(control.dataset.id);
  if (!item) return;
  switch (control.dataset.action) {
    case 'play': return playInVlc(item, 'new');
    case 'send-to-app': return sendToApp(item);
    case 'play-new': return playInVlc(item, 'new');
    case 'play-same': return playInVlc(item, 'same');
    case 'copy-url': return copyText(item.url, 'URL');
    case 'copy-headers': return copyText(headerText(item), 'Headers');
    case 'mpv':
    case 'ffmpeg':
      try { return copyText(control.dataset.action === 'mpv' ? mpvCommand(item) : ffmpegCommand(item), 'PowerShell 7.3+ command'); }
      catch (_) { return toast('Command contains unsupported control characters'); }
    case 'open':
      try { await chrome.tabs.create({ url: item.url, active: false }); }
      catch (_) { toast('Could not open URL'); }
      return;
    case 'delete': return removeEntry(item.id);
  }
});

searchEl.addEventListener('input', render);

pauseBtn.addEventListener('click', async () => {
  const next = !settings.captureEnabled;
  await chrome.storage.local.set({
    settings: { ...settings, captureEnabled: next }
  });
  toast(next ? 'Capture resumed' : 'Capture paused');
});

focusBtn.addEventListener('click', async () => {
  const next = !settings.focusMode;
  await chrome.storage.local.set({
    settings: { ...settings, focusMode: next }
  });
  toast(next ? 'Focus: current stream only' : 'Focus off: showing all captured URLs');
});

document.getElementById('copyAllBtn').addEventListener('click', () => {
  if (!streams.length) return toast('Nothing to copy');
  copyText(streams.map(item => item.url).join('\n'), `${streams.length} URLs`);
});

document.getElementById('exportBtn').addEventListener('click', exportJson);

document.getElementById('clearBtn').addEventListener('click', async () => {
  if (!streams.length) return toast('Already empty');
  if (!window.confirm('Clear all captured URLs?')) return;
  await chrome.storage.local.set({ streams: [] });
  toast('Cleared');
});

document.getElementById('scanBtn').addEventListener('click', scanTab);

document.getElementById('optionsBtn').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.streams || changes.settings)) loadState();
});

loadState();

'use strict';

const captureEl = document.getElementById('captureEnabled');
const focusEl = document.getElementById('focusMode');
const stopEl = document.getElementById('stopOnPlay');
const redactEl = document.getElementById('redactSensitive');
const maxEl = document.getElementById('maxEntries');
const statusEl = document.getElementById('status');

const DEFAULTS = {
  captureEnabled: true,
  redactSensitive: true,
  maxEntries: 300,
  focusMode: false,
  stopOnPlay: true
};

let settings = { ...DEFAULTS };

function status(message) {
  statusEl.textContent = message;
  clearTimeout(status._timer);
  status._timer = setTimeout(() => { statusEl.textContent = ''; }, 2500);
}

async function load() {
  const stored = await chrome.storage.local.get('settings');
  settings = { ...DEFAULTS, ...(stored.settings || {}) };
  captureEl.checked = !!settings.captureEnabled;
  focusEl.checked = !!settings.focusMode;
  stopEl.checked = settings.stopOnPlay !== false;
  redactEl.checked = !!settings.redactSensitive;
  maxEl.value = settings.maxEntries;
  document.getElementById('extensionId').textContent = chrome.runtime.id;
}

document.getElementById('saveBtn').addEventListener('click', async () => {
  let max = Number(maxEl.value);
  if (!Number.isFinite(max)) max = DEFAULTS.maxEntries;
  max = Math.min(2000, Math.max(20, Math.floor(max)));
  maxEl.value = max;
  settings = {
    captureEnabled: captureEl.checked,
    focusMode: focusEl.checked,
    stopOnPlay: stopEl.checked,
    redactSensitive: redactEl.checked,
    maxEntries: max
  };
  await chrome.storage.local.set({ settings });
  status('Settings saved');
});

document.getElementById('clearBtn').addEventListener('click', async () => {
  if (!window.confirm('Clear all captured URLs?')) return;
  await chrome.storage.local.set({ streams: [] });
  status('Captured URLs cleared');
});

load();

/* Native messaging host for Stream URL Extractor.
 *
 * Receives { type: 'play', url, referer, mode } from the popup, makes sure the
 * local proxy is running, then either opens a new VLC window or replaces the
 * stream in the most recently launched one.
 *
 * Each VLC window started here gets its own HTTP control port. state.json
 * points at the newest one so 'same' mode can control it reliably.
 */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const { spawn, fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');

const BASE_CONTROL_PORT = 18765;
let PASSWORD = randomBytes(32).toString('hex');
const { resolveVlc } = require('./vlc-path');
let VLC;
const ROOT = path.resolve(__dirname, '..');
const PROXY_SCRIPT = path.join(ROOT, 'tools', 'stream-proxy.js');
const STATE_PATH = path.join(__dirname, 'state.json');

function readMessage() {
  const header = Buffer.alloc(4);
  let offset = 0;
  while (offset < 4) {
    const count = fs.readSync(0, header, offset, 4 - offset, null);
    if (count === 0) return null;
    offset += count;
  }
  const length = header.readUInt32LE(0);
  if (!length || length > 1024 * 1024) return null;
  const body = Buffer.alloc(length);
  offset = 0;
  while (offset < length) {
    const count = fs.readSync(0, body, offset, length - offset, null);
    if (count === 0) return null;
    offset += count;
  }
  try { return JSON.parse(body.toString('utf8')); }
  catch (_) { return null; }
}

function sendMessage(object) {
  const body = Buffer.from(JSON.stringify(object), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  fs.writeSync(1, Buffer.concat([header, body]));
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function portOpen(port, timeout = 400) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    let finished = false;
    const finish = (open) => {
      if (finished) return;
      finished = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

function pidAlive(pid) {
  if (!pid || !Number.isFinite(Number(pid))) return false;
  try { process.kill(Number(pid), 0); return true; }
  catch (_) { return false; }
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); }
  catch (_) { return null; }
}

function writeState(state) {
  try { fs.writeFileSync(STATE_PATH, JSON.stringify(state)); }
  catch (_) { /* playback still works without persistence */ }
}

async function findFreePort() {
  for (let port = BASE_CONTROL_PORT; port < BASE_CONTROL_PORT + 20; port++) {
    if (!(await portOpen(port))) return port;
  }
  throw Error('No free VLC control port');
}

function httpCommand(port, command, input) {
  return new Promise((resolve) => {
    let target = `http://127.0.0.1:${port}/requests/status.xml?command=${command}`;
    if (input) target += `&input=${encodeURIComponent(input)}`;
    const request = http.get(target, {
      headers: {
        Authorization: 'Basic ' + Buffer.from(`:${PASSWORD}`).toString('base64')
      }
    }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode === 200));
    });
    request.on('error', () => resolve(false));
    request.setTimeout(3000, () => { request.destroy(); resolve(false); });
  });
}

async function launchManaged(url, referer) {
  const port = await findFreePort();
  const args = [
    '--no-one-instance',
    '--extraintf', 'http',
    '--http-host', '127.0.0.1',
    '--http-port', String(port),
    '--http-password', PASSWORD,
    url
  ];
  const player = spawn(VLC, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false
  });
  await new Promise((resolve, reject) => { player.once('spawn', resolve); player.once('error', reject); });
  player.unref();
  writeState({ port, pid: player.pid, password: PASSWORD });

  for (let attempt = 0; attempt < 12; attempt++) {
    if (await httpCommand(port, '')) return port;
    await delay(250);
  }
  throw Error('VLC control interface did not become ready');
}

async function sendToManaged(port, url) {
  await httpCommand(port, 'pl_empty');
  let accepted = await httpCommand(port, 'in_play', url);
  if (!accepted) accepted = await httpCommand(port, 'in_play', url);
  return accepted;
}

async function main() {
  const message = readMessage();
  if (!message || message.type !== 'play' || typeof message.url !== 'string') {
    sendMessage({ ok: false, error: 'Invalid request' });
    return;
  }

  const mode = message.mode === 'same' ? 'same' : 'new';
  VLC = resolveVlc();
  const referer = typeof message.referer === 'string' ? message.referer : '';
  if (/\.mpd(?:[?#]|$)/i.test(message.url)) throw Error('DASH playback is not supported by the helper');
  const localUrl = await new Promise((resolve, reject) => {
    const proxy = fork(PROXY_SCRIPT, [], { detached: true, stdio: ['ignore','ignore','ignore','ipc'], windowsHide: true });
    const timer = setTimeout(() => { proxy.kill(); reject(Error('Proxy startup timeout')); }, 10000);
    proxy.once('error', error => { clearTimeout(timer); reject(error); });
    proxy.once('exit', () => { clearTimeout(timer); reject(Error('Proxy exited before startup')); });
    proxy.once('message', result => {
      clearTimeout(timer);
      if (!result.ok) { proxy.kill(); reject(Error(result.error)); return; }
      proxy.unref(); resolve(result.url);
    });
    proxy.send({ url: message.url, referer });
  });

  if (mode === 'same') {
    const state = readState();
    if (state && typeof state.password === 'string' && pidAlive(state.pid) && await portOpen(state.port)) {
      PASSWORD = state.password;
      const accepted = await sendToManaged(state.port, localUrl);
      sendMessage({ ok: accepted, mode, reused: true });
      return;
    }
    await launchManaged(localUrl, referer);
    sendMessage({ ok: true, mode, reused: false });
    return;
  }

  await launchManaged(localUrl, referer);
  sendMessage({ ok: true, mode, reused: false });
}

main()
  .then(() => process.exit(0))
  .catch(error => {
    sendMessage({ ok: false, error: error.message });
    process.exit(0);
  });

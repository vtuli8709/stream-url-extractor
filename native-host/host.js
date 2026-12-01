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
const LOG_PATH = path.join(__dirname, 'host.log');

function log(...parts) {
  try { fs.appendFileSync(LOG_PATH, `${new Date().toISOString()} ${parts.join(' ')}\n`); }
  catch (_) { /* logging is best-effort */ }
}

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

function quoteWindows(arg) {
  return '"' + String(arg).replace(/"/g, '\\"') + '"';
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
  const vlcLog = path.join(__dirname, 'vlc-log.txt');
  args.push('--file-logging', '--logfile', vlcLog, '--log-verbose=2');
  log('spawn VLC', VLC, args.map(a => String(a).slice(0, 120)).join(' '));

  let vlcPid = null;
  if (process.platform === 'win32') {
    // Firefox launches native hosts in a Windows Job Object that kills child
    // processes on exit. `start` opens VLC in a NEW process outside that job.
    // `start` opens VLC in a NEW process outside any Windows Job Object.
    // Pass `start`, an empty title, and args as separate argv entries.
    const launcher = spawn('cmd.exe', ['/d', '/c', 'start', '""', VLC, ...args], { detached: true, stdio: 'ignore', windowsHide: false });
    launcher.unref();
    log('VLC started via Windows start', VLC);
  } else {
    const player = spawn(VLC, args, { detached: true, stdio: 'ignore', windowsHide: false });
    await new Promise((resolve, reject) => {
      player.once('spawn', resolve);
      player.once('error', error => { log('spawn error', error.message); reject(error); });
    });
    player.unref();
    vlcPid = player.pid;
    log('VLC spawned pid', String(player.pid));
    player.once('exit', (code, signal) => log('VLC exited', `code=${code}`, `signal=${signal || ''}`));
  }

  // Readiness is proven by VLC's local HTTP control port, not a PID.
  writeState({ port, pid: vlcPid, password: PASSWORD });
  for (let attempt = 0; attempt < 16; attempt++) {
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

  log('invoked', JSON.stringify({ type: message.type, mode: message.mode, url: String(message.url || '').slice(0, 200), referer: message.referer || '' }));
  const mode = message.mode === 'same' ? 'same' : 'new';
  VLC = resolveVlc();
  log('resolved VLC', VLC);
  const referer = (typeof message.referer === 'string' && message.referer) ? message.referer : (process.env.STREAM_REFERER || '');
  const userAgent = typeof message.userAgent === 'string' ? message.userAgent : '';
  if (/\.mpd(?:[?#]|$)/i.test(message.url)) throw Error('DASH playback is not supported by the helper');
  const localUrl = await new Promise((resolve, reject) => {
    const proxy = fork(PROXY_SCRIPT, [], { detached: true, stdio: ['ignore','ignore','ignore','ipc'], windowsHide: true });
    const timer = setTimeout(() => { proxy.kill(); reject(Error('Proxy startup timeout')); }, 10000);
    proxy.once('error', error => { clearTimeout(timer); reject(error); });
    proxy.once('exit', () => { clearTimeout(timer); reject(Error('Proxy exited before startup')); });
    proxy.once('message', result => {
      clearTimeout(timer);
      log('proxy message', JSON.stringify(result).slice(0, 500));
      if (!result.ok) { proxy.kill(); reject(Error(result.error)); return; }
      proxy.unref(); resolve(result.url);
    });
    proxy.send({ url: message.url, referer, userAgent });
  });

  if (mode === 'same') {
    const state = readState();
    if (state && typeof state.password === 'string' && (pidAlive(state.pid) || await portOpen(state.port)) && await portOpen(state.port)) {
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
  .then(() => { /* let Node exit naturally; do NOT kill the detached VLC child */ })
  .catch(error => {
    log('ERROR', error.message);
    sendMessage({ ok: false, error: error.message });
    process.exit(0);
  });

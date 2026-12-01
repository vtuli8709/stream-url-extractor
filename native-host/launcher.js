/* Persistent local VLC launcher.
 * Run separately (not by Firefox):  node native-host/launcher.js
 * The short-lived Firefox native host forwards requests here. Because this
 * process is NOT a child of Firefox's Windows Job Object, VLC it spawns is
 * not killed when Firefox finishes the native messaging call.
 */
'use strict';

const http = require('node:http');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { resolveVlc } = require('./vlc-path');
const { startSession } = require('../tools/stream-proxy');

const LISTEN_PORT = Number(process.env.STREAM_LAUNCHER_PORT || 17876);
const BASE_CONTROL_PORT = 18765;
const __dirname_local = __dirname;
const STATE_PATH = path.join(__dirname_local, 'state.json');
const VLC_LOG = path.join(__dirname_local, 'vlc-log.txt');

const VLC = resolveVlc();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function portOpen(port, timeout = 400) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    let finished = false;
    const finish = open => { if (!finished) { finished = true; socket.destroy(); resolve(open); } };
    socket.setTimeout(timeout);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

async function findFreePort() {
  for (let port = BASE_CONTROL_PORT; port < BASE_CONTROL_PORT + 20; port++) {
    if (!(await portOpen(port))) return port;
  }
  throw Error('No free VLC control port');
}

function httpCommand(port, command, input, password) {
  return new Promise((resolve) => {
    let target = `http://127.0.0.1:${port}/requests/status.xml?command=${command}`;
    if (input) target += `&input=${encodeURIComponent(input)}`;
    const req = http.get(target, { headers: { Authorization: 'Basic ' + Buffer.from(`:${password}`).toString('base64') } }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode === 200));
    });
    req.on('error', () => resolve(false));
    req.setTimeout(3000, () => { req.destroy(); resolve(false); });
  });
}

function readState() { try { return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')); } catch (_) { return null; } }
function writeState(s) { try { fs.writeFileSync(STATE_PATH, JSON.stringify(s)); } catch (_) {} }

function quoteWindows(arg) { return '"' + String(arg).replace(/"/g, '\\"') + '"'; }

async function launchVlc(url, password, port) {
  const args = [
    '--no-one-instance',
    '--extraintf', 'http',
    '--http-host', '127.0.0.1',
    '--http-port', String(port),
    '--http-password', password,
    url,
    '--file-logging', '--logfile', VLC_LOG, '--log-verbose=2'
  ];
  if (process.platform === 'win32') {
    // This process is not in Firefox's job; `start` opens VLC in a new process.
    spawn('cmd.exe', ['/d', '/c', 'start', '""', VLC, ...args], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  } else {
    spawn(VLC, args, { detached: true, stdio: 'ignore' }).unref();
  }
  for (let attempt = 0; attempt < 16; attempt++) {
    if (await httpCommand(port, '', null, password)) return;
    await delay(250);
  }
  throw Error('VLC control interface did not become ready');
}

async function play(message) {
  if (typeof message.url !== 'string' || !message.url) throw Error('Missing url');
  if (/\.mpd(?:[?#]|$)/i.test(message.url)) throw Error('DASH playback is not supported by the helper');
  const mode = message.mode === 'same' ? 'same' : 'new';

  if (mode === 'same') {
    const state = readState();
    if (state && typeof state.password === 'string' && await portOpen(state.port)) {
      const session = await startSession(message.url, message.referer || '', message.userAgent || '');
      await httpCommand(state.port, 'pl_empty', null, state.password);
      const accepted = await httpCommand(state.port, 'in_play', session.url, state.password);
      return { ok: accepted, mode, reused: true };
    }
  }

  const session = await startSession(message.url, message.referer || '', message.userAgent || '');
  const port = await findFreePort();
  const password = randomBytes(32).toString('hex');
  await launchVlc(session.url, password, port);
  writeState({ port, pid: null, password });
  return { ok: true, mode, reused: false };
}

const server = http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/play') { res.writeHead(404); return res.end(); }
  let body = '';
  req.on('data', chunk => { body += chunk; if (body.length > 1024 * 1024) req.destroy(); });
  req.on('end', async () => {
    try {
      const message = JSON.parse(body || '{}');
      const result = await play(message);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: error.message }));
    }
  });
});

server.listen(LISTEN_PORT, '127.0.0.1', () => {
  console.log(`Persistent launcher on http://127.0.0.1:${LISTEN_PORT}; VLC=${VLC}`);
});

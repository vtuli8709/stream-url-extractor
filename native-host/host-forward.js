/* Firefox native messaging host.
 * Firefox runs this short-lived host in a Windows Job Object that kills child
 * processes on exit. So this host does NOT spawn VLC. It only forwards the
 * request to a separate persistent local launcher you start yourself.
 */
'use strict';

const fs = require('node:fs');
const http = require('node:http');

const LAUNCHER_PORT = Number(process.env.STREAM_LAUNCHER_PORT || 17876);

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

const message = readMessage();
if (!message || message.type !== 'play' || typeof message.url !== 'string') {
  sendMessage({ ok: false, error: 'Invalid request' });
  process.exit(0);
}

const payload = JSON.stringify(message);
const request = http.request({
  host: '127.0.0.1',
  port: LAUNCHER_PORT,
  path: '/play',
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
}, (response) => {
  let data = '';
  response.on('data', chunk => { data += chunk; });
  response.on('end', () => {
    try { sendMessage(JSON.parse(data || '{"ok":false,"error":"Empty launcher response"}')); }
    catch (_) { sendMessage({ ok: false, error: 'Bad launcher response' }); }
    process.exit(0);
  });
});

request.on('error', (error) => {
  sendMessage({
    ok: false,
    error: `Persistent launcher not running on 127.0.0.1:${LAUNCHER_PORT}. Start it with setup-native-host-firefox.ps1. ${error.message}`
  });
  process.exit(0);
});
request.setTimeout(20000, () => { request.destroy(); sendMessage({ ok: false, error: 'Launcher timeout' }); process.exit(0); });
request.end(payload);

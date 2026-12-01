'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
function resolveVlc({ configPath = path.join(__dirname, 'config.json'), env = process.env,
  exists = value => { try { return fs.statSync(value).isFile(); } catch { return false; } },
  read = value => fs.readFileSync(value, 'utf8'),
  run = (file, args) => execFileSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'pipe'] }) } = {}) {
  const valid = value => typeof value === 'string' && path.win32.isAbsolute(value) &&
    path.win32.basename(value).toLowerCase() === 'vlc.exe' && !/[\r\n\0"]/.test(value) && exists(value);
  let config;
  try { config = JSON.parse(read(configPath)); } catch (_) { /* fresh installation */ }
  if (config?.vlcPath) {
    if (!valid(config.vlcPath)) throw Error('Saved VLC path is unavailable. Rerun setup-native-host.ps1 -VlcPath <path-to-vlc.exe>.');
    return config.vlcPath;
  }
  for (const key of [
    'HKCU\\Software\\VideoLAN\\VLC', 'HKLM\\Software\\VideoLAN\\VLC',
    'HKLM\\Software\\WOW6432Node\\VideoLAN\\VLC',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\vlc.exe',
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\vlc.exe'
  ]) {
    try {
      const output = run('reg.exe', ['query', key, '/ve']);
      const match = /REG_(?:EXPAND_)?SZ\s+(.+)/i.exec(output);
      if (match) {
        let value = match[1].trim().replace(/^"|"$/g, '').replace(/%([^%]+)%/g, (_, name) => env[name] || `%${name}%`);
        if (!/vlc\.exe$/i.test(value)) value = path.win32.join(value, 'vlc.exe');
        if (valid(value)) return value;
      }
    } catch (_) { /* next registration */ }
  }
  for (const base of [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, 'Programs')]) {
    if (!base) continue;
    const value = path.win32.join(base, 'VideoLAN', 'VLC', 'vlc.exe');
    if (valid(value)) return value;
  }
  try { for (const value of run('where.exe', ['vlc.exe']).trim().split(/\r?\n/)) if (valid(value)) return value; } catch (_) {}
  throw Error('VLC not found. Install VLC or run setup-native-host.ps1 -VlcPath <path-to-vlc.exe>.');
}
module.exports = { resolveVlc };
if (require.main === module) {
  try { console.log(resolveVlc()); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

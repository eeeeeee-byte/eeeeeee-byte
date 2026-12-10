// Development run: `npm run dev` (in dj-deck/).
// Starts the server on port 7374 (the installed app uses 7373, so both can exist side by side),
// restarts it when server.js changes, and opens an app window with its own dev profile.
// Edits in public/ only need a page refresh (Ctrl+R) in that window.
'use strict';
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const PORT = 7374;
const PROFILE = path.join(process.env.LOCALAPPDATA, 'DJ Deck', 'dev-profile');
const env = { ...process.env, DJDECK_PORT: String(PORT), DJDECK_PROFILE: PROFILE, DJDECK_STAY: '1' };

spawnSync(process.execPath, [path.join(__dirname, 'prepare-profile.js')], { env, stdio: 'inherit' });

const server = spawn(process.execPath, ['--watch', path.join(__dirname, 'server.js')], { env, stdio: 'inherit' });
process.on('SIGINT', () => { server.kill(); process.exit(0); });

const edge = [
  path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  path.join(process.env.ProgramFiles || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
].find((p) => fs.existsSync(p));

setTimeout(() => {
  if (!edge) return console.log(`Open http://127.0.0.1:${PORT}/ in Edge or Chrome`);
  spawn(edge, [
    `--app=http://127.0.0.1:${PORT}/`, `--user-data-dir=${PROFILE}`, '--window-size=1500,960',
    '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required',
  ], { detached: true, stdio: 'ignore' }).unref();
  console.log('Dev window opened. Ctrl+R in it after editing public/ files; Ctrl+C here to stop the server.');
}, 900);

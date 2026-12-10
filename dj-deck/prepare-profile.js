// Run by launch.vbs before the window opens: lets DJ Deck's own page (http://127.0.0.1:7373) use MIDI
// in its private Edge profile, so the XDJ-AERO works without a permission prompt.
// Only this one local address gets these permissions.
'use strict';
const fs = require('fs');
const path = require('path');

// The dev copy (npm run dev / F5 in VS Code) uses its own port and profile: DJDECK_PORT, DJDECK_PROFILE.
const port = Number(process.env.DJDECK_PORT) || 7373;
const profile = process.env.DJDECK_PROFILE || path.join(process.env.LOCALAPPDATA, 'DJ Deck', 'window-profile');
const dir = path.join(profile, 'Default');
const file = path.join(dir, 'Preferences');
const origin = `http://127.0.0.1:${port},*`;

fs.mkdirSync(dir, { recursive: true });
let prefs = {};
try { prefs = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run: new file */ }

const now = String((Date.now() + 11644473600000) * 1000);   // Chromium time: microseconds since 1601
prefs.profile = prefs.profile || {};
prefs.profile.content_settings = prefs.profile.content_settings || {};
const ex = prefs.profile.content_settings.exceptions = prefs.profile.content_settings.exceptions || {};

let changed = false;
// media_stream_mic: Edge only reveals sound-output names (needed to pick speakers/headphones) once this is allowed.
// DJ Deck never records; it only lists the outputs.
for (const kind of ['midi', 'midi_sysex', 'media_stream_mic']) {
  ex[kind] = ex[kind] || {};
  if (!ex[kind][origin] || ex[kind][origin].setting !== 1) { ex[kind][origin] = { last_modified: now, setting: 1 }; changed = true; }
}
if (changed) fs.writeFileSync(file, JSON.stringify(prefs));
console.log(changed ? 'MIDI allowed for DJ Deck' : 'MIDI already allowed');

// `npm run install-app` (in dj-deck/): copies this source into the installed app that the
// desktop shortcut runs (%LOCALAPPDATA%\Programs\DJ Deck). Close DJ Deck first, then reopen it.
'use strict';
const fs = require('fs');
const path = require('path');

const dest = path.join(process.env.LOCALAPPDATA, 'Programs', 'DJ Deck');
const files = ['server.js', 'launch.vbs', 'prepare-profile.js', 'dj-deck.ico',
  'public/index.html', 'public/app.js', 'public/style.css', 'public/player-worklet.js'];

fs.mkdirSync(path.join(dest, 'public'), { recursive: true });
for (const f of files) {
  fs.copyFileSync(path.join(__dirname, f), path.join(dest, f));
  console.log('copied', f);
}
console.log(`\nInstalled to ${dest}. Close and reopen DJ Deck to use the new version.`);

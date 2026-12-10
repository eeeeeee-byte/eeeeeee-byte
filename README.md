# DJ tools

| Folder / file | What it is |
|---|---|
| `dj-deck/` | **DJ Deck**: two-deck DJ app for the Pioneer XDJ-AERO (waveforms, mixer, MIDI, headphone cue) |
| `yt-to-mp3.js` | The `yt-to-mp3` command: saves the YouTube tabs open in Firefox as MP3, tagged with Camelot key + BPM |
| `yt-to-mp3-hotkey.ahk` | AutoHotkey script: Ctrl+K runs `yt-to-mp3` |
| `SongFinder.cs` | Source of `Song Finder.exe` |
| `MidiMon.cs`, `PlayTo.cs`, `IconMaker.cs` | Small helper tools (MIDI monitor, audio output test, icon generator) |

## DJ Deck

How it runs: `launch.vbs` starts `server.js` with Node (serves the app and the songs in
`Music\yt-to-mp3`), then opens an Edge window in app mode on `http://127.0.0.1:7373/`.
The browser code is in `dj-deck/public/`:

- `app.js`: decks, mixer, waveform analysis and drawing, XDJ-AERO MIDI mapping, library
- `player-worklet.js`: the audio player (speed, scratch, loops)
- `index.html`, `style.css`: layout and look

### Working on it in VS Code

- **F5** → *DJ Deck (debug)*: server + Edge window with breakpoints in `server.js` and `public/app.js`.
- **Terminal → Run Task → DJ Deck: run dev**: same thing without the debugger. Server restarts
  when `server.js` changes; press **Ctrl+R** in the window after editing `public/` files.
- The dev copy uses port **7374** and its own browser profile, so the installed app is not affected.
- Only one program can use the XDJ-AERO at a time: close the installed DJ Deck and rekordbox
  before testing the controller in the dev window.
- When happy: close DJ Deck, then **Run Task → DJ Deck: install to app** (copies the source to
  `%LOCALAPPDATA%\Programs\DJ Deck`, which the desktop shortcut runs).

From a terminal instead:

```powershell
cd dj-deck
npm run dev          # dev server + window
npm run install-app  # update the installed app
```

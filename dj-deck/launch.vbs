' DJ Deck launcher: starts the local music server (hidden) and opens the app window in Edge.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)

nodeExe = sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node.exe"
sh.Run """" & nodeExe & """ """ & appDir & "\prepare-profile.js""", 0, True
sh.Run """" & nodeExe & """ """ & appDir & "\server.js""", 0, False
WScript.Sleep 900

edge = sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Microsoft\Edge\Application\msedge.exe"
If Not fso.FileExists(edge) Then edge = sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Microsoft\Edge\Application\msedge.exe"
profileDir = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\DJ Deck\window-profile"
sh.Run """" & edge & """ --app=http://127.0.0.1:7373/ --user-data-dir=""" & profileDir & """ --window-size=1500,960 --no-first-run --no-default-browser-check --autoplay-policy=no-user-gesture-required", 1, False

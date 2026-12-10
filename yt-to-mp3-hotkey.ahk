#Requires AutoHotkey v2.0
#SingleInstance Ignore   ; if it's already running, a second launch does nothing

; yt-to-mp3 hotkey
; Press Ctrl+K from ANY window: the YouTube video showing in Firefox is saved as MP3
; in Music\yt-to-mp3\<Camelot key>\.
; Note: this takes Ctrl+K over in every app while the script runs.
; A scheduled task ("yt-to-mp3 hotkey") starts it at login and restarts it within
; a minute if it ever stops. To turn it off for good: open Task Scheduler, disable
; that task, then right-click the green "H" tray icon > Exit.

A_IconTip := "yt-to-mp3: Ctrl+K saves the Firefox YouTube video as MP3"
LogFile := A_Temp "\yt-to-mp3-hotkey.log"

Log(msg) {
    global LogFile
    try FileAppend FormatTime(, "yyyy-MM-dd HH:mm:ss") "  " msg "`n", LogFile, "UTF-8"
}

Log("hotkey script started")

^k:: {
    ff := WinExist("ahk_class MozillaWindowClass ahk_exe firefox.exe")   ; most recently used Firefox window
    if !ff {
        Log("Ctrl+K pressed, but Firefox isn't open")
        TrayTip "Firefox isn't open.", "yt-to-mp3", "Iconx"
        return
    }

    ; The window title is the title of the tab on screen, e.g.
    ; "(3) Song name - YouTube — Mozilla Firefox". yt-to-mp3 uses it to pick exactly
    ; that tab. Nothing is clicked or typed in Firefox, so playback isn't disturbed.
    title := WinGetTitle(ff)
    Log("Ctrl+K pressed, Firefox window title: " title)
    TrayTip "Getting the video from Firefox...", "yt-to-mp3"

    ; Pass the title through an environment variable: no quoting problems.
    EnvSet "YT_TO_MP3_TITLE", title

    ; Run in a PowerShell window so you can see progress. It closes itself after a
    ; success, and waits for Enter if something went wrong so you can read the error.
    ps := "yt-to-mp3; $c = $LASTEXITCODE; Add-Content -Encoding utf8 -LiteralPath '" LogFile "' ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  yt-to-mp3 finished, exit code ' + $c); if ($c) { Read-Host 'Something went wrong. Press Enter to close' } else { Start-Sleep 5 }"
    try {
        Run 'powershell.exe -NoLogo -Command "' ps '"'
    } catch as e {
        Log("could not start PowerShell: " e.Message)
        TrayTip "Couldn't start the download.", "yt-to-mp3", "Iconx"
    }
    EnvSet "YT_TO_MP3_TITLE"   ; clear it again
}

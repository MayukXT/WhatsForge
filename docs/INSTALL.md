# Installing WhatsForge

Windows 10 or 11, and the WhatsApp Desktop app from the Microsoft Store. If you use WhatsApp in a browser, or an older `.exe` build of WhatsApp, WhatsForge cannot attach to it.

Sign in to WhatsApp at least once before installing. The installer looks for a WhatsApp profile, and a client that has never been opened does not have one yet.

## Install

1. Download `WhatsForge-Setup.exe` and double-click it.
2. The window shows what it found — your WhatsApp version, whether it is running, and whether WhatsForge is already installed. Check the install folder, change it if you like, and leave **Start WhatsForge when I sign in** ticked unless you have a reason not to.
3. Click **Install**. Windows asks for permission once. Approve it.
4. When it offers to restart WhatsApp, let it. This takes about five seconds and you stay signed in.
5. Look for the bold **W** in WhatsApp's left sidebar, just above your profile picture.

If the W is not there, see [When it doesn't work](#when-it-doesnt-work) below.

## What it actually changes

Three things, all of them per-user and all of them reversible:

- **A folder.** `%LOCALAPPDATA%\Programs\WhatsForge` by default, holding the WhatsForge program and its plugins. Nothing is written into WhatsApp's own folder — that folder is signed and read-only, and touching it would break WhatsApp's updates.
- **One Windows setting, for WhatsApp only.** It tells the browser engine inside WhatsApp to accept a local connection. This is the part that needs the administrator prompt: the setting lives in a protected area of the registry even though it only applies to your own account. WhatsForge sets it for the three WhatsApp executables by name and never for anything else.
- **A startup entry**, if you left the box ticked. It appears in Task Manager → Startup as *WhatsForge*, where you can turn it off without uninstalling.

WhatsApp's own files, the code WhatsApp's servers send, your chats and your account are untouched.

## The tray icon

WhatsForge runs as a small background program with an icon in the notification area. Its menu shows whether WhatsApp is currently loaded, and offers:

- **Restart WhatsApp** — the usual fix after WhatsApp updates itself.
- **Open WhatsForge setup…** — the same window as the installer, in its installed state.
- **Quit** — stops WhatsForge until the next time you sign in. Plugins stop working while it is not running; nothing else changes.

## Repair

Run the installer again, or use the tray menu, and click **Repair**. This rewrites the program files, puts the Windows setting back, and reconnects. It is the right thing to try after a Windows update, after WhatsApp updates, or if the W disappears.

## Uninstall

Either:

- Run the installer again and click **Uninstall**, or
- Settings → Apps → Installed apps → WhatsForge → Uninstall.

It stops the background program, removes the Windows setting (one administrator prompt), removes the startup entry, the Start Menu shortcut and the folder. WhatsApp needs one restart afterwards to go fully back to normal — the installer offers it.

Your WhatsForge settings live in `%LOCALAPPDATA%\WhatsForge` and are left behind on purpose, so reinstalling does not lose your plugin configuration. Delete that folder by hand if you want nothing left.

## When it doesn't work

Open a terminal and run:

```
"%LOCALAPPDATA%\Programs\WhatsForge\whatsforge.exe" --doctor
```

It prints what it can see and needs no administrator rights:

```
WhatsForge 0.1.0
  core in this binary  3385bee355e4
  installed            yes  (0.1.0, C:\Users\you\AppData\Local\Programs\WhatsForge)
  starts with Windows  yes
  running              yes
  log                  C:\Users\you\AppData\Local\WhatsForge\logs\loader.log

WhatsApp
  version              2.2631.102.0
  running              yes
  debugging switches   in place
  accepting plugins    yes
  core in the page     3385bee355e4
```

What the lines mean when they go wrong:

| Line | Meaning | Fix |
|---|---|---|
| `debugging switches  missing` | the Windows setting is not there | **Repair** |
| `accepting plugins  no` | the setting is there but WhatsApp started before it was | restart WhatsApp |
| `core in the page  not in the page` | WhatsForge is not loaded | check `running`; if no, start WhatsForge from the Start Menu |
| `running  no` | the background program is not going | Start Menu → WhatsForge, and tick the startup box in setup |
| `version  not installed` | WhatsApp Desktop was not found | install it from the Microsoft Store, sign in, then repair |

The log at `%LOCALAPPDATA%\WhatsForge\logs\loader.log` records what WhatsForge did and any errors. It deliberately contains no message text, no contact names, no phone numbers and no account identifiers — it is safe to paste into a bug report.

## Known rough edges

- **WhatsApp updates itself and the W vanishes.** Restart WhatsApp from the tray menu. WhatsApp replaces its own process on update and WhatsForge has to reconnect.
- **Windows Defender SmartScreen warns about the download.** The installer is not code-signed yet. "More info" → "Run anyway", or check the hash published with the release.
- **The install folder must be somewhere you can write.** Program Files needs administrator rights for every write, not just the first, so the installer defaults to your own app data folder.

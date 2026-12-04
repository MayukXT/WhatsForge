# WhatsForge

A plugin platform for the official WhatsApp Desktop client on Windows.

WhatsForge adds a panel to WhatsApp's sidebar where you turn features on and off. Plugins are built from WhatsApp's own interface components, so they look and behave like parts of the app rather than something pasted on top.

> **Experimental.** The Windows loader, settings panel, 17 first-party plugins, and runtime custom plugin loading are implemented. Features that depend on WhatsApp's private modules can become unavailable after a WhatsApp update; the panel surfaces status alerts and failed capability checks.

## How it works, briefly

WhatsApp for Windows is a native shell around an embedded browser that runs WhatsApp Web. WhatsForge loads its own code into that page and changes behaviour at runtime.

The installed application, its files, and the code WhatsApp's servers send are left intact. Nothing is copied into WhatsApp's folder; changes apply to the running page.

Installing changes one per-user Windows setting, which needs an administrator prompt once. After that, a small WhatsForge process runs with your session and loads the mod into WhatsApp each time you open it. Uninstalling removes the setting, the process and the folder, and WhatsApp goes back to normal.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Installing

Windows 10 or 11 with WhatsApp Desktop from the Microsoft Store, signed in at least once.

Download `WhatsForge-Setup.exe`, run it, pick a folder, click **Install**, approve the one administrator prompt, and let it restart WhatsApp. The WhatsForge icon appears in WhatsApp's sidebar above your profile picture (showing a numbered red warning badge if alerts need attention, or a green download badge when an update is ready).

The same executable is the installer, the background program and the repair/uninstall window — running it again on an installed machine shows what it found and offers **Repair** and **Uninstall**. `whatsforge.exe --doctor` prints a diagnosis and needs no administrator rights.

Full instructions, what it changes, and what to do when it breaks: [docs/INSTALL.md](docs/INSTALL.md).

## Bundled plugins

WhatsForge ships 17 first-party plugins seeded into `%LOCALAPPDATA%\WhatsForge\plugins\` (plus runtime support for your own custom plugin folders) covering privacy, media, utility, and focus workflows:

- **Ghost mode** — hold read receipts, typing indicators, online presence, and view-status receipts; includes local reading tracking (green unseen vs amber held counts) and one-click manual read actions.
- **Anti-revoke & edit history** — keep deleted messages, edit revisions, stickers, and media locally in a durable Windows Rewind Storage vault (`8 GB` default limit, configurable down to `1 GB` or `Unlimited`, with `.wfrw` backup/restore), featuring compact in-bubble **Rewind** / **Un-rewind** controls, `↖` inline version replacement for single-screenshot previews, and a full Version history drawer.
- **Focus mode** — left-rail Focus sheet with Timer, Pomodoro cycles, recurring schedules, Strict Study Lock blackout overlay, and native call, toast, sound, and taskbar silencing.
- **Bypass ACP** — unlock local copy, forward, media download, received-message display, and chat export controls in Advanced Chat Privacy (ACP / ACP2) chats while keeping Chat Info indicators intact.
- **Media downloads** — batch-save selected photos, videos, documents, albums, avatars, and status media using Windows' native folder chooser or browser directory writes.
- **Allow Virtual Input Devices** — enable OBS Virtual Camera, DroidCam, VB-Cable, and VoiceMeeter directly inside WhatsApp Desktop calls and soften overly strict camera resolution locks.
- **Better Chat** — highlight replies and `@mentions` across message rows like Discord, plus double-click empty message space to reply or edit.
- **Discord Presence** — show WhatsApp Desktop activity in Discord Rich Presence with separate group vs. 1-on-1 privacy controls and auto-hide when unfocused.
- **IgnoreThem** — locally collapse messages from selected contacts with toggleable Show/Hide strips and quick controls in Contact Info and message menus.
- **Clean links** — strip tracking parameters from pasted and typed URLs above the composer with per-link Undo.
- **Detailed timestamps** — show full date and second-level timestamps inline on bubbles and chat rows.
- **Sound Board** — assign custom uploaded notification sounds per contact or globally.
- **Audio speed** — expand voice-note playback speeds from `0.25x` to `4x` with keyboard shortcuts.
- **Direct message** — start chats with unsaved phone numbers from the chat list action bar.
- **Unlimited pins** — remove client-side pinned-chat caps.
- **Scroll lock** — stay anchored at your scroll position when arriving messages or media load.
- **Copy tools & verification codes** — restore local text selection and show one-click copy chips for authentication codes in restricted messages.

## Writing plugins

A plugin is one object describing what it needs and what it adds:

```ts
import { definePlugin } from "@whatsforge/core";

export default definePlugin({
    id: "monospace-messages",
    name: "Monospace messages",
    description: "Use a monospace font for message text.",
    authors: ["you"],
    version: "1.0.0",
    category: "appearance",
    permissions: ["ui"],
    start(ctx) {
        ctx.style("#main .selectable-text { font-family: monospace; }");
    }
});
```

Drop a folder containing `index.js` directly into `%LOCALAPPDATA%\WhatsForge\plugins\` (via **Add plugin** + **Refresh** in the Plugins tab) to load custom plugins at runtime without rebuilding, or place TypeScript plugins under `packages/userplugins/` for workspace builds. Full reference and build steps: [docs/PLUGIN-API.md](docs/PLUGIN-API.md).

## Please read before using

WhatsApp does not endorse this project, and third-party modifications may conflict with WhatsApp's Terms of Service. Using WhatsForge is your decision.

What we do about that:

- No part of WhatsApp's protocol is reimplemented. Every message is sent and received by WhatsApp's own code.
- Plugins declare what they can do — read messages, send messages, use the network — and you see it before enabling one.
- No general or automated message-sending API is exposed (`Bypass ACP` requests `messages:send` solely to keep WhatsApp's native forwarding button available in ACP-restricted chats). Ghost Mode can change read receipts and presence when enabled.
- WhatsForge has no telemetry or cloud account. Settings and history stay local; update checks contact GitHub Releases only, and opening external links contacts those websites.

There are no guarantees of safety, and we do not make any. [docs/SAFETY.md](docs/SAFETY.md) explains what the actual risks are and how the design tries to limit them.

## Platform support

Windows only, targeting the Microsoft Store build of WhatsApp Desktop. macOS WhatsApp is a native Catalyst application with no equivalent hook, and there is no official Linux client.

## Licence

MIT. See [LICENSE](LICENSE).

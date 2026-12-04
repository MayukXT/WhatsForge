<div align="center">
  <img src="assets/icons/whatsforge-128.png" width="96" height="96" alt="WhatsForge icon" />
  <h1>WhatsForge</h1>
  <p>
    <strong>Customize WhatsApp Desktop on Windows with built-in plugins, deleted-message Rewind history, Focus timers, custom themes, and accent colors.</strong>
  </p>
  <p>
    <a href="https://github.com/MayukXT/WhatsForge/releases/tag/v0.1.11"><img src="https://img.shields.io/badge/release-v0.1.11-25d366?style=for-the-badge" alt="Latest release v0.1.11" /></a>
    <img src="https://img.shields.io/badge/platform-Windows%2010%20%2F%2011-0078D4?style=for-the-badge&logo=windows" alt="Windows 10 and 11" />
    <img src="https://img.shields.io/badge/plugins-17%20built--in%20%2B%20custom-1b1e20?style=for-the-badge" alt="17 built-in plugins plus custom plugins" />
    <img src="https://img.shields.io/badge/built%20with-TypeScript%20%26%20Rust-f5a623?style=for-the-badge" alt="TypeScript and Rust" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-4f5b66?style=for-the-badge" alt="MIT License" /></a>
  </p>
  <p>
    <a href="https://github.com/MayukXT/WhatsForge/releases/download/v0.1.11/WhatsForge-Setup.exe">Download Installer (.exe)</a> •
    <a href="#how-to-install">How to Install</a> •
    <a href="#screenshots">Screenshots</a> •
    <a href="#how-to-use-whatsforge">How to Use</a> •
    <a href="#all-17-built-in-plugins">Plugins</a> •
    <a href="#for-developers">For Developers</a>
  </p>
</div>

---

WhatsForge places a native settings panel straight inside the official **WhatsApp Desktop** app on Windows. Turn tools on or off in one click, personalize your theme and accent colors, and recover deleted or edited messages — without modifying WhatsApp's installed files or creating external accounts.

> **Good to know:** Everything stays locally on your computer. Your saved settings, custom sounds, themes, and Rewind message history live on disk under `%LOCALAPPDATA%\WhatsForge` rather than in any cloud account.

---

## Why People Use WhatsForge

- **Runs inside the official WhatsApp Desktop app:** Keep using the Microsoft Store version of WhatsApp you already trust — no web wrappers or sketchy clones.
- **Instant toggles, zero hassle:** Turn any plugin on or off, search by name, or change settings (`>`) and see changes take effect immediately.
- **Make WhatsApp look yours:** Switch between built-in themes, pick any accent color, adjust chat bubble corner roundness, or drop your own `.css` themes into the themes folder.
- **Built-in alerts & easy updates:** Helpful sidebar badges let you know when something needs attention or when a new update is ready inside the **About** tab.

---

## Screenshots

### Browse & Toggle All Plugins
Turn features on or off, filter by category (*Privacy*, *Media*, *Productivity*, *Utility*, *Custom*), search quickly, open per-plugin settings with `>`, or add custom plugins with one click.

<div align="center">
  <img src="assets/screenshots/plugins-overview.png" alt="WhatsForge Plugins tab showing search, category pills, Add plugin button, and built-in plugin toggles" width="90%" />
</div>

### Change Appearance & Accent Colors
Pick a theme (*WhatsApp dark*, *True black*, *Catppuccin Mocha*, *Dracula*), switch accent colors live across WhatsApp and WhatsForge, adjust bubble corners, or load custom `.css` themes.

<div align="center">
  <img src="assets/screenshots/appearance-and-accents.png" alt="WhatsForge Appearance tab showing Theme presets, Accent color swatches, Themes folder, and Bubble corners slider" width="90%" />
</div>

---

## How to Install

### What You Need

- **Windows 10 or Windows 11**
- **WhatsApp Desktop from the Microsoft Store**, already signed in *(browser WhatsApp Web and older standalone installers are not supported)*

### Quick 5-Step Setup

1. Download **`WhatsForge-Setup.exe`** from the [**v0.1.11 Releases page**](https://github.com/MayukXT/WhatsForge/releases/tag/v0.1.11).
   > *Note: Because the installer isn't paid code-signed yet, Windows Defender SmartScreen may show a blue prompt. Choose **More info → Run anyway** to continue.*
2. Double-click `WhatsForge-Setup.exe` and keep the default install folder (or pick your own).
3. Click **Install** and approve the **single** Windows administrator prompt *(used once to allow WhatsApp's built-in WebView to load local plugins)*.
4. Let the installer restart WhatsApp *(takes a few seconds and keeps you logged in)*.
5. Look for the **WhatsForge icon** on the left sidebar of WhatsApp, right above your profile picture.

### Setup & Uninstall Tips

- **Keep sign-in startup turned on:** In **WhatsForge → General**, leaving **Manage WhatsApp startup at sign-in** enabled ensures WhatsForge attaches automatically whenever Windows starts.
- **Repairing or uninstalling:** Open `WhatsForge-Setup.exe` again (or go to Windows **Settings → Apps → Installed apps → WhatsForge**) anytime to repair or remove it cleanly.

---

## How to Use WhatsForge

1. **Open the panel:** Click the **WhatsForge icon** on the bottom-left sidebar of WhatsApp.
2. **Switch features on or off:** Under **Plugins**, toggle any plugin switch on or off. Click `>` on any card to configure its options, or click **Add plugin** to drop in custom plugins.
3. **Customize colors & look:** Open **Appearance** to choose a **Theme**, click any **Accent** color circle, drag **Corner radius** to round or sharpen message bubbles, or drop `.css` files into **Open themes folder**.
4. **Stay protected & up to date:** Check **Backup & restore** to export or import settings, **Diagnostics** if something needs a quick check, and **About** for one-click updates.

---

## All 17 Built-in Plugins

<details open>
<summary><strong>Privacy & Message Recovery</strong></summary>

- **Anti-revoke & edit history (`anti-revoke`):** Keeps deleted messages, earlier message edits, stickers, and media in a local **Windows Rewind Storage** vault (`8 GB` default, configurable up to `Unlimited`), with in-chat **Rewind** badges, **Version history** drawer, and `.wfrw` backup/restore.
- **Ghost mode & stealth (`ghost-mode`):** Hide read receipts (blue ticks), typing indicators, online status, and status views — with local unseen/read tracking and manual one-click read controls.
- **Bypass ACP (`bypass-acp`):** Unlocks native copy, download, forwarding, received-message visibility, and chat export inside Advanced Chat Privacy (ACP / ACP2) chats.
- **IgnoreThem (Discord-style ignore) (`ignore-them`):** Collapse messages from chosen contacts behind quiet **Show/Hide** strips right from Contact Info or message menus.
- **Copy tools & verification codes (`bypass-msg-restrictions`):** Restore text selection on restricted messages and add a quick one-click copy chip for OTP / verification codes.

</details>

<details open>
<summary><strong>Focus, Calls & Sound</strong></summary>

- **Focus mode (`focus-mode`):** Dedicated left-rail Focus screen with Countdown Timers, Pomodoro work/break cycles, recurring schedules, a Study Lock blackout screen, and native call/notification silencing.
- **Allow Virtual Input Devices (`allow-virtual-devices`):** Lets virtual cameras and microphones like **OBS Virtual Camera**, **DroidCam**, **VB-Cable**, and **VoiceMeeter** work inside WhatsApp Desktop calls.
- **Custom notification sounds (`sound-board`):** Upload up to 50 custom chimes (`.mp3`, `.wav`, `.ogg`, `.m4a`, `.webm`, `.flac`) and pick different tones globally or per contact.
- **Discord Presence (`discord-presence`):** Shows WhatsApp activity on Discord Rich Presence over a local named pipe with automatic unfocus hiding and phone-number privacy filtering.

</details>

<details open>
<summary><strong>Chats, Media & Quality-of-Life</strong></summary>

- **Better Chat (`better-chat`):** Discord-style highlights when someone `@mentions` or replies to you, plus double-clicking beside a bubble to reply or edit your own message.
- **Better Downloads (`media-vault`):** Download selected photos, videos, documents, albums, and status media straight into chosen folders using Windows' native folder picker.
- **Clean links (`clean-urls`):** Automatically strips tracking parameters (`utm_*`, `fbclid`, etc.) when pasting links, with a quick **Undo** option.
- **Detailed timestamps (`detailed-timestamps`):** Shows exact dates and seconds beneath messages and in chat previews.
- **Voice note playback speed+ (`audio-speed`):** Smoothly speeds up or slows down voice notes from `0.25x` to `4.0x` with quick controls.
- **Chat with unsaved number (`direct-message`):** Start a WhatsApp chat with any phone number right from the top bar without saving a contact first.
- **Extended chat pin limit (`unlimited-pins`):** Raises the local chat pin limit up to 100 where WhatsApp supports it.
- **Hold my place (`scroll-lock`):** Stops chat scroll jumps when new messages or media load while you are reading above.

</details>

---

## Troubleshooting

| Issue | What to Do |
|---|---|
| **WhatsForge disappeared after a WhatsApp update** | Right-click the WhatsForge icon in your Windows tray and select **Restart WhatsApp**. |
| **Want to run a health check** | Run `"%LOCALAPPDATA%\Programs\WhatsForge\whatsforge.exe" --doctor` in PowerShell or Command Prompt. |
| **A custom plugin broke something** | Remove its folder from `%LOCALAPPDATA%\WhatsForge\plugins\` and press **Refresh** in **WhatsForge → Plugins**. |

More help: [**Installation & Troubleshooting Guide**](docs/INSTALL.md)

---

## For Developers

### Add a Custom Plugin (No Rebuild Needed)

1. Open **WhatsForge → Plugins** and click **Add plugin** (opens `%LOCALAPPDATA%\WhatsForge\plugins\`).
2. Create a folder like `my-plugin/` with an `index.js` file:

```js
const { definePlugin } = require("@whatsforge/core");

module.exports = definePlugin({
    id: "monospace-messages",
    name: "Monospace messages",
    description: "Use a monospace font for chat message text.",
    authors: ["you"],
    version: "1.0.0",
    category: "appearance",
    permissions: ["ui"],
    start(ctx) {
        ctx.style("#main .selectable-text { font-family: monospace; }");
    }
});
```

3. Click **Refresh** inside **WhatsForge → Plugins** to load it right away. *(Deleting a built-in plugin folder there also stays remembered across updates.)*

### Build from Source

Requires **Node.js 22+**, **pnpm**, and **Rust** with Windows MSVC build tools:

```powershell
pnpm install --frozen-lockfile
pnpm check        # Biome lint & formatting
pnpm typecheck    # TypeScript checks (core + plugins)
pnpm test         # Vitest unit & regression suites
cargo test --manifest-path packages/loader/Cargo.toml
node scripts/build-release.mjs
```

`node scripts/build-release.mjs` builds the bundles, Rust loader, `dist/WhatsForge-Setup.exe`, and `version.json`.

### Project Structure

| Path | Role |
|---|---|
| `packages/core` | Injected runtime: module registry, hook engine, Notification Center, host bridges, panel UI |
| `packages/plugins` | 17 built-in plugins + shared identity/surface/message helpers + Vitest test suites |
| `packages/loader` | Single self-contained Rust executable: installer GUI, tray resident loader, CDP injector, Rewind Vault, WinHTTP updater, Discord IPC |
| `scripts` | Build helpers, dev attach/inspect tooling, icon generation, release packager |
| `docs` | Technical documentation ([Architecture](docs/ARCHITECTURE.md), [Install](docs/INSTALL.md), [Plugin API](docs/PLUGIN-API.md), [Safety](docs/SAFETY.md)) |

---

## Safety & Transparency

WhatsApp does not endorse WhatsForge, and third-party client modifications may conflict with WhatsApp's Terms of Service. Using WhatsForge is your own choice.

- **No protocol reimplementation:** WhatsApp handles all encryption, connections, and message delivery using its own official client code.
- **No automated sending:** WhatsForge provides no automated or bulk messaging API (`Bypass ACP` uses `messages:send` strictly so WhatsApp's native forward action stays enabled in ACP chats).
- **Zero telemetry:** Nothing phones home; the only automatic outbound requests are HTTPS checks against GitHub Releases when checking for or downloading updates.

Read more in [**docs/SAFETY.md**](docs/SAFETY.md).

---

## License

Licensed under the [**MIT License**](LICENSE).

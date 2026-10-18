# WhatsForge

A plugin platform for the official WhatsApp Desktop client on Windows.

WhatsForge adds a panel to WhatsApp's sidebar where you turn features on and off. Plugins are built from WhatsApp's own interface components, so they look and behave like parts of the app rather than something pasted on top.

> **Experimental.** The Windows loader, settings panel, and 17 bundled plugins are implemented. Features that depend on WhatsApp's private modules can become unavailable after a WhatsApp update; the panel reports failed capability checks.

## How it works, briefly

WhatsApp for Windows is a native shell around an embedded browser that runs WhatsApp Web. WhatsForge loads its own code into that page and changes behaviour at runtime.

The installed application, its files, and the code WhatsApp's servers send are left intact. Nothing is copied into WhatsApp's folder; changes apply to the running page.

Installing changes one per-user Windows setting, which needs an administrator prompt once. After that, a small WhatsForge process runs with your session and loads the mod into WhatsApp each time you open it. Uninstalling removes the setting, the process and the folder, and WhatsApp goes back to normal.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Installing

Windows 10 or 11 with WhatsApp Desktop from the Microsoft Store, signed in at least once.

Download `WhatsForge-Setup.exe`, run it, pick a folder, click **Install**, approve the one administrator prompt, and let it restart WhatsApp. A bold **W** appears in WhatsApp's sidebar above your profile picture.

The same executable is the installer, the background program and the repair/uninstall window — running it again on an installed machine shows what it found and offers **Repair** and **Uninstall**. `whatsforge.exe --doctor` prints a diagnosis and needs no administrator rights.

Full instructions, what it changes, and what to do when it breaks: [docs/INSTALL.md](docs/INSTALL.md).

## Reading and downloads

In **Media downloads**, enable **Download all selected attachments** and select the messages you want. The existing download button opens a folder chooser starting in Downloads. Mixed photos, videos and documents save individually, including supported album children. Existing filenames receive numbered copies; failed files can be retried separately.

Ghost's manual receipt mode separates reading on this device from sending receipts. Reading through a message marks it and earlier messages locally. Green counts what remains; yellow counts locally read messages whose receipts are held, and the chat timestamp follows that color. New green messages temporarily replace the yellow count. Returning to a conversation resumes at the saved local position when its history is available. Previously unrecorded scroll positions cannot be reconstructed.

IgnoreThem adds **Ignore** beside a contact's call/search buttons and **Ignore user** in message menus. Ignored messages collapse locally and can be revealed with **Show**.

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

Save it as `packages/userplugins/monospace-messages/index.ts` and rebuild. Plugins are compiled into the core; there is no runtime plugin installer yet. Full reference and build steps: [docs/PLUGIN-API.md](docs/PLUGIN-API.md).

## Please read before using

WhatsApp does not endorse this project, and third-party modifications may conflict with WhatsApp's Terms of Service. Using WhatsForge is your decision.

What we do about that:

- No part of WhatsApp's protocol is reimplemented. Every message is sent and received by WhatsApp's own code.
- Plugins declare what they can do — read messages, send messages, use the network — and you see it before enabling one.
- No bundled plugin sends outgoing chat messages, and no general message-sending API is exposed. Ghost Mode can change read receipts and presence when enabled.
- WhatsForge has no telemetry or cloud account. Settings and history stay local; opening external links contacts those websites.

There are no guarantees of safety, and we do not make any. [docs/SAFETY.md](docs/SAFETY.md) explains what the actual risks are and how the design tries to limit them.

## Platform support

Windows only, targeting the Microsoft Store build of WhatsApp Desktop. macOS WhatsApp is a native Catalyst application with no equivalent hook, and there is no official Linux client.

## Licence

MIT. See [LICENSE](LICENSE).

# Architecture

## What WhatsApp Desktop is

WhatsApp for Windows (Microsoft Store, `5319275A.WhatsAppDesktop`) is a .NET/WinUI 3 application that hosts a **WebView2** control and loads WhatsApp Web inside it. The window frame, notifications and calling are native; everything else you interact with — the nav rail, chat list, conversation pane, settings — is WhatsApp Web's React application running in the embedded browser.

That single fact shapes the whole design. There is no local script bundle to edit and no writable application directory: the package is signed, installed read-only, and updates itself. So WhatsForge does not modify WhatsApp. It runs its own code *alongside* WhatsApp's, in the same page, and changes behaviour at runtime.

## Design rules

1. **Nothing WhatsApp ships is modified.** Not the installed package, not the files on disk, not a single byte of the JavaScript or CSS the servers send. WhatsApp's own integrity checks stay intact and keep passing.
2. **Everything is reversible.** Enabling and disabling a plugin takes effect immediately, without restarting WhatsApp, because every hook is a wrapper that can be unwrapped.
3. **It has to look like it belongs.** WhatsForge's interface is built from WhatsApp's own React components and styled with WhatsApp's own design tokens. Themes, text size, language and right-to-left layouts follow automatically, because there is no parallel styling system to keep in sync.
4. **Failure is contained.** A plugin that breaks turns itself off. It does not take WhatsApp with it, and it never lets an exception escape into WhatsApp's code. DOM-start races, timers, listeners, and observers are guarded at the shared context boundary.
5. **Nothing leaves your machine.** No telemetry, no analytics, no accounts. Settings are local.

## The three layers

```
┌──────────────────────────────────────────────────────────────┐
│ WhatsApp Desktop  (signed, untouched)                        │
│  WinUI shell ──► WebView2 ──► web.whatsapp.com               │
└──────────────────────────────────────────────────────────────┘
        ▲                                   ▲
        │ one registry value                │ runs in the page
        │                                   │
┌───────┴────────────────┐        ┌─────────┴──────────────────┐
│ Loader        (Rust)   │        │ Core          (TypeScript) │
│ install / uninstall    │        │ module registry & finders  │
│ doctor / update        │◄──────►│ hook engine                │
│ optional native bridge │  JSON  │ UI anchor registry         │
└────────────────────────┘        │ settings store             │
                                  │ plugin manager             │
                                  └─────────┬──────────────────┘
                                            │
                                  ┌─────────┴──────────────────┐
                                  │ Plugins                    │
                                  └────────────────────────────┘
```

### Loader

A single self-contained executable, and the only part of WhatsForge that is not JavaScript.

Installing writes one per-user Windows setting that asks the embedded browser to open a local control channel when — and only when — WhatsApp starts. That setting lives in a policy area Windows keeps read-only for normal users, so installing and uninstalling each need an administrator prompt once; running WhatsForge afterwards does not.

The loader then runs with the user's session, waits for WhatsApp, and hands the core over that channel before WhatsApp's own scripts run. It re-attaches by itself after a WhatsApp restart, a WhatsApp update, or sleep. Nothing is copied into WhatsApp's directory, and uninstalling removes the setting, the loader and one folder.

Because the channel is local and powerful, the loader keeps it bound to the loopback interface, never on a fixed port, and shuts it down with WhatsApp.

It also provides `doctor` (checks the install and reports what is wrong in plain language), handles updates, holds settings and installed plugins on disk, and optionally exposes a permissioned bridge for plugins that ask for filesystem or database access.

### Core

Loads before WhatsApp's own scripts and sets up, in order:

**Module registry.** WhatsApp Web is built from thousands of named modules, registered through a global `define` call as the page loads. Core wraps that call before WhatsApp's own code runs, so it ends up with a map of every module in the app. The names are meaningful and stable across releases — `WAWebSendMsgChatAction`, `WAWebChatCollection` — so a plugin asks for what it wants by name, and anyone reading the plugin can see exactly which part of WhatsApp it touches. Matching on a module's exports or its source text exists as a fallback for when a name changes.

**Hook engine.** The primary way plugins change behaviour: wrap a function on a module's exports, keep the original, restore it on unhook. Wrappers are exception-tight and individually attributed, so a misbehaving plugin is identifiable and removable at runtime.

**UI anchor registry.** Core-owned named mount points are preferred where available. Some first-party media and compatibility surfaces currently use narrowly scoped guarded DOM selectors because WhatsApp does not expose every native slot; they fail closed and are cleaned up on stop rather than affecting core.

**Design token bridge.** Reads WhatsApp's CSS custom properties so plugin styles reference the same colours, radii and spacing the host uses.

**Settings store.** A typed schema per plugin renders its own settings UI; values persist locally and changes are reactive.

**Plugin manager.** Resolves dependencies, enforces declared permissions, starts plugins at the right lifecycle stage, and isolates failures.

**Capability gate.** Plugins probe the WhatsApp exports and shapes they require before starting. If a capability is missing, the plugin stays installed but inert and the WhatsForge panel explains why. Half-working is worse than off.

**Panel stability.** The WhatsForge panel uses a fixed responsive navigation
width, keeps the native rail measurement stable during one open session, and
reconciles its mount if WhatsApp replaces the main-region DOM during a React
render. A real window resize is the only normal event that recalculates the
native rail inset. The rail also listens to WhatsApp's active-chat model event,
so a chat opened by a native notification cannot remain hidden behind the panel;
a conversation-header observer is a guarded fallback when that private event
surface changes.

### Plugins

Declarative objects: metadata, permissions, settings schema, hooks, UI contributions, styles, and `start`/`stop`. See [PLUGIN-API.md](PLUGIN-API.md).

## Where WhatsForge appears

A WhatsForge entry in WhatsApp's left nav rail, rendered with the same component the native entries use, opening a panel that matches WhatsApp's own settings surfaces. From there: enable/disable plugins, per-plugin settings, import/export configuration, and uninstall.

## Permissions and risk

Plugins declare what they need — reading messages, sending messages, filesystem, network hosts. Core derives a risk level from that and shows it. Anything that can send or automate messages is disabled until explicitly confirmed and is rate-limited by core, because automated messaging is the behaviour most likely to get a WhatsApp account restricted. See [SAFETY.md](SAFETY.md).

## Repository layout

```
packages/core       mod runtime injected into WhatsApp Web
packages/plugins    first-party plugins
packages/loader     Rust loader: install/uninstall/doctor/update, native bridge
docs/               documentation
```

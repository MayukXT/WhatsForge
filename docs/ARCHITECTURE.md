# Architecture

## What WhatsApp Desktop is

WhatsApp for Windows (Microsoft Store, `5319275A.WhatsAppDesktop`) is a .NET/WinUI 3 application that hosts a **WebView2** control and loads WhatsApp Web inside it. The window frame, notifications and calling are native; everything else you interact with — the nav rail, chat list, conversation pane, settings — is WhatsApp Web's React application running in the embedded browser.

That single fact shapes the whole design. There is no local script bundle to edit and no writable application directory: the package is signed, installed read-only, and updates itself. So WhatsForge does not modify WhatsApp. It runs its own code *alongside* WhatsApp's, in the same page, and changes behaviour at runtime.

## Design rules

1. **Nothing WhatsApp ships is modified.** Not the installed package, not the files on disk, not a single byte of the JavaScript or CSS the servers send. This avoids rewriting the resources those integrity checks inspect; future compatibility is not guaranteed.
2. **Everything is reversible.** Enabling and disabling a plugin takes effect immediately, without restarting WhatsApp, because every hook is a wrapper that can be unwrapped.
3. **It has to look like it belongs.** WhatsForge's interface is built from WhatsApp's own React components and styled with WhatsApp's own design tokens. The panel uses the host's React and design tokens. Plugin DOM surfaces need their own compatibility and accessibility checks.
4. **Failure is contained.** Startup failures tear down the plugin; guarded callbacks contain plugin errors, and failing hook wrappers fall through to the original call. Host-function exceptions retain their original behaviour. Direct page access and unmanaged async callbacks remain the plugin author's responsibility.
5. **Local settings and history.** No telemetry, analytics, or cloud account. External links still contact their destinations.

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
│ doctor / repair        │◄──────►│ hook engine                │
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

It provides `doctor`, install/repair/uninstall, managed sign-in startup orchestration, GitHub Release update checks and self-updating (`--apply-ota`), a configuration-editor handoff, a local Discord Rich Presence pipe bridge, bounded CSS theme discovery, a `%LOCALAPPDATA%\WhatsForge\plugins\` runtime loader (pre-seeded with first-party plugins and removable by folder), and a native Rewind Vault (`%LOCALAPPDATA%\WhatsForge\rewind\`) with configurable limits and `.wfrw` backup/restore. User settings, portable preferences, Focus schedules/sessions, and uploaded Sound Board audio persist outside WhatsApp's WebView origin under `%LOCALAPPDATA%\WhatsForge\state\` (with a primary file, backup copy, and `localStorage` pre-hydration at `document_start`), so account logouts and app updates preserve them.

### Core

Loads before WhatsApp's own scripts and sets up, in order:

**Native module lifecycle.** Plugins subscribe to known module execution through `ctx.onModule`, with factory arity/source preserved and subscriptions removed on stop. This lets lazy native integrations attach without repeating module scans. Public host React helpers resolve direct, default, and named components; the unsaved-number header action uses a native WDS sibling. Factory transforms and independent React roots remain owned by core. Hook attachment returns a success result for capability diagnostics, and disposed contexts reject late resource creation.

**Module registry.** WhatsApp Web is built from thousands of named modules, registered through a global `define` call as the page loads. Core wraps that call before WhatsApp's own code runs, so it ends up with a map of every module in the app. The names are meaningful but can change across releases — `WAWebSendMsgChatAction`, `WAWebChatCollection` — so a plugin asks for what it wants by name, and anyone reading the plugin can see exactly which part of WhatsApp it touches. Matching on a module's exports or its source text exists as a fallback for when a name changes.

**Hook engine.** The primary way plugins change behaviour: wrap a function on a module's exports, keep the original, restore it on unhook. Wrappers are exception-tight and individually attributed, so a misbehaving plugin is identifiable and removable at runtime.

**UI anchor registry.** Core-owned named mount points are preferred where available. Some first-party media and compatibility surfaces currently use narrowly scoped guarded DOM selectors because WhatsApp does not expose every native slot; they fail closed and are cleaned up on stop rather than affecting core.

**Design token bridge.** Reads WhatsApp's CSS custom properties so plugin styles reference the same colours, radii and spacing the host uses.

**Settings store.** A typed schema per plugin renders its own settings UI; values persist locally and changes are reactive.

**Plugin manager.** Resolves dependencies, validates permission declarations, reconciles saved enable/options state, and retries missing-module startup after module registration. Its helper methods guard callbacks and clean up owned resources. Compiled plugins are trusted code, not sandboxed extensions.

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

Objects with metadata, permission declarations, a settings schema, compatibility checks, and synchronous lifecycle callbacks. Context helpers install hooks, styles, and listeners. See [PLUGIN-API.md](PLUGIN-API.md).

## Where WhatsForge appears

A WhatsForge entry in WhatsApp's left nav rail, rendered with the same component the native entries use, opening a panel that matches WhatsApp's own settings surfaces. From there: enable/disable plugins, per-plugin settings, appearance, import/export configuration, and diagnostics. Uninstall is available in the native installer.

## Permissions and risk

Plugins declare what they need — reading messages, reading/storing message history, sending/forwarding capability (`Bypass ACP` only, for unlocking native forwards), presence overrides (`Ghost Mode`), native desktop bridges, or network hosts. Core derives a risk level from permissions plus an explicit account-risk tier (`none`, `low`, `critical`), exposes no general automated sending or rate-limiting service, and surfaces live Notification Center warnings when attention is needed. Permission declarations inform users but do not sandbox third-party code. See [SAFETY.md](SAFETY.md).

## Repository layout

```
packages/core       mod runtime injected into WhatsApp Web
packages/plugins    first-party plugins
packages/loader     Rust loader: install/repair/uninstall/doctor, fixed native operations
docs/               documentation
```

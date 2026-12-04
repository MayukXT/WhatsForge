# Plugin API

WhatsForge loads plugins both from the `%LOCALAPPDATA%\WhatsForge\plugins\` runtime folder (seeded on startup with first-party plugins, or user-added custom folders with `index.js`) and from the built TypeScript plugin catalogue under `packages/plugins/`. The plugin API is exported from `packages/core/src/api.ts`; its types are in `packages/core/src/plugins/types.ts`.

## Add a plugin

Create `packages/userplugins/monospace-messages/index.ts`:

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

For runtime installation without rebuilding, place a folder with an `index.js` (`const { definePlugin } = require("@whatsforge/core"); module.exports = definePlugin(...)`) into `%LOCALAPPDATA%\WhatsForge\plugins\` (use **Add plugin** + **Refresh** in the Plugins view). For workspace builds, discovery compiles each direct child folder with an `index.ts` under `packages/plugins/` and `packages/userplugins/`. Personal plugins in `packages/userplugins/` are ignored by Git. Use a unique, stable kebab-case `id`; changing it changes the settings key. Plugins are disabled by default unless `enabledByDefault` is explicitly set.

On Windows, install Node.js 22 or later, the pnpm version in `package.json`, and Rust with the MSVC toolchain and Visual Studio C++ build tools. Then, from the repository root:

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm build:installer
```

The last command creates `dist/WhatsForge-Setup.exe`. Run it to install or repair, then enable your plugin in WhatsForge. `pnpm dev` builds the development core; `pnpm attach` injects it into an installed debugging-enabled WhatsApp and can reload the page, so use a test account and save your draft first.

## Definition

Required fields are `id`, `name`, `description`, `authors`, `version`, `category`, and `permissions`.

- `category`: `privacy`, `appearance`, `media`, `productivity`, `utility`, or `developer`.
- `tags` and `searchTerms`: optional strings used by plugin search.
- `dependencies`: other plugin IDs to start first. Stop tears down dependent plugins first.
- `compatibility(ctx)`: a synchronous, side-effect-free probe returning `true` or a short reason the plugin cannot run. `undefined` permits startup. If a required module is not registered yet, core retries after later module definitions. An incompatible export stays inactive with a visible reason.
- `start(ctx)`, `stop(ctx)`, `settingsChanged(ctx)`: synchronous lifecycle callbacks. Do not return promises; register cleanup immediately and guard/catch asynchronous work yourself.
- `accountRisk`: `none`, `low`, or `critical`; may raise the permission-derived warning. `caveat` explains limitations.
- `required`: reserved for core surfaces. Do not use it to prevent a user from disabling a custom feature.

The former `hooks`, `patches`, `contributes`, `events`, `startAt`, and `OptionType` examples described a proposed API. They are not supported. Use the context methods below.

## Settings

`settings` maps option keys to schemas. All have `type`, `label`, and `default`. Supported types:

| Type | Additional fields |
| --- | --- |
| `boolean` | Boolean default |
| `string` | `placeholder`, `multiline`, `validate(value)` returning `true` or a reason |
| `select` | `choices: [{ value, label }]` |
| `number` | Optional `min`, `max`, `step` |
| `slider` | Required `min`, `max`; optional `step`, `unit` |

Optional `hint` explains an option; `when(values)` controls visibility and `parent` names a parent option for indentation. `ctx.settings` is read-only and reflects saved values with schema defaults. Validate values at use, especially after importing configuration. `settingsChanged` is called on live changes, including imports and reset. `reloadNeeded: true` stops and starts the plugin, not the WhatsApp page.

Changing an option does not enable a disabled plugin. The master switch stops plugins; appearance and the settings panel remain available.

## Context methods

| Method | Behaviour |
| --- | --- |
| `module(name)` / `alias(name)` | Resolve a registered WhatsApp module or curated alias; return `undefined` if unavailable. Never guess names through the host's `require`. |
| `onModule(name, handler)` | Bind a future module after its factory executes and before its importer resumes. Already registered modules resolve once their declared dependencies are present, outside the definition stack. Detached on stop. |
| `wrap(target, key, wrapper, label?)` | Wrap an exported function; returns `false` if the hook was refused. `wrapper(original, ...args)` can delegate to the next wrapper/original; core restores the property on teardown. |
| `onMessage(event, handler)` | Listen to `added`, `edited`, or `deleted` message events. Requires `messages:read`. Core detaches on stop. |
| `messageId(message)` | Read a stable message ID, or `undefined` for an unsupported shape. |
| `style(css)` | Add a stylesheet; returns a function that replaces its CSS. Removed on stop. |
| `bodyClass(name)` | Add a class when the body is ready; remove it on stop. |
| `listen(target, type, handler, options?)` | Register a guarded event listener, removed on stop. |
| `observe(target, options, callback)` | Register a guarded mutation observer, disconnected on stop. |
| `interval(callback, milliseconds)` | Register a guarded repeating timer, cancelled on stop. |
| `timeout(callback, milliseconds)` | Schedule a guarded one-shot callback, cancelled on stop. |
| `reportFeature(name, state, detail)` | Report `waiting`, `ready`, `inactive`, `degraded`, or `unsupported` for one capability. Avoid message content and account identifiers. |
| `dispose(cleanup)` | Register synchronous cleanup, run in reverse order on stop. |
| `inScope(chatOrJid)` | Apply shared chat-scope options; import `SCOPE_OPTIONS` to expose them. |
| `log.debug/info/warn/error` | Log diagnostics without message bodies, contacts, or identifiers. |

Register cleanup for directly created DOM nodes, timers, and external resources. Remove decoration markers before detaching controls, so re-enabling can recreate them. Async completions must check whether their plugin or UI is still active. Do not mutate WhatsApp's served code or insert script elements.

Use `onModule` for modules loaded after startup instead of polling `module()` on a timer. Handlers are synchronous, receive the actual exports object (including a replaced `module.exports`), and run once per exports object for each subscription. Only named subscriptions wrap factories, preserving factory arity and source searches. Callback failures are isolated from WhatsApp. After teardown, the context refuses new hooks, subscriptions, listeners, observers, styles, timers and module reads.

## Native React elements

Plugins can import `h`, `fragment`, `react`, `component` and the `HostReact` type from `@whatsforge/core`. These use WhatsApp's React instance. `component(name, exportName?)` supports direct component exports, `default` exports and named exports. Unavailable components return `undefined`; `h` returns `null` when React or the element type is absent.

Bind a verified component export through `onModule` and `wrap`, call the native component once, and return its element alongside a native WDS element. The bundled unsaved-number plugin demonstrates this using `WAWebNewChatMenuBarItem.react.default`. Preserve native disabled state, keyboard order and the original action. Catch contribution errors locally and return the original element. A `ready` hook is an attachment check, not proof of a live client interaction.

Factory transforms, ReactDOM and independent roots remain core internals. Existing shared dialog/menu adapters retain their contracts; a component name or illustrative recipe alone does not establish a native modal or menu API.

Feature availability is separate from saved enablement and lifecycle state. `ready` means the required integration is attached, not that every server-mediated operation has succeeded. Repeated interval failures back off and appear in feature diagnostics. Notification plugins share `blockNotifications`, `notificationsBlocked`, `onNotificationPolicyChange`, and `refreshNotificationPolicy`; native alert eligibility still decides whether an incoming message should sound. `isRecentIncoming` checks freshness/backfill, not direction; consumers must check sender direction separately.

## Permissions and limits

Declarations drive the displayed risk level: `ui`, `chats:read`, `messages:read`, `messages:store`, `presence:write`, `messages:send`, `native`, `net:<host>`, and `fs:<folder>`. Unknown permissions and wildcard network/filesystem declarations are refused. `messages:bulk` is not supported.

These declarations are not a sandbox. Compiled plugins run in the WhatsApp page and must be reviewed before building. Core gates its message-event adapter, but cannot prevent arbitrary JavaScript from accessing page globals.

The context does **not** currently expose general network, filesystem, database, or automated message-sending services. Loader bridges expose specific bounded operations (settings editor, CSS themes folder, plugin folder rescan, Rewind Storage vault RPC, Discord RPC pipe, OTA check/install, and disk state sync). Adding a permission alone does not create an API; `Bypass ACP` declares `messages:send` solely for unlocking native forwarding in ACP chats, and no plugin performs automated messaging.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the runtime layers and [SAFETY.md](SAFETY.md) for the current boundaries.

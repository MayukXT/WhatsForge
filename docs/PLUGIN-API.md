# Plugin API

> **Status: implementation reference.** The first-party plugins use the narrower runtime surface in `packages/core/src/plugins/types.ts`; the older declarative examples below remain illustrative.

A plugin is a single default-exported object. It declares what it needs and what it contributes; it does not go looking for things itself. That is what keeps plugins alive across WhatsApp releases — when WhatsApp changes, core changes, and plugins usually don't.

```ts
// packages/plugins/hideTypingIndicator/index.ts
import { definePlugin, OptionType } from "@whatsforge/core";

export default definePlugin({
    name: "HideTypingIndicator",
    description: "Stop sending typing notifications to the person you're chatting with.",
    authors: ["you"],
    tags: ["Privacy"],

    permissions: ["messages:read"],

    settings: {
        onlyInGroups: {
            type: OptionType.BOOLEAN,
            label: "Only in group chats",
            default: false
        }
    },

    hooks: [{
        find: { byName: "WAWebPresenceChatAction" },
        wrap: "markComposing",
        with: (original, ctx) => function (...args) {
            if (ctx.settings.onlyInGroups && !ctx.chat.isGroup) return original.apply(this, args);
            return Promise.resolve();
        }
    }]
});
```

No `start()` needed — a plugin that only installs hooks is fully described by data, and core can enable and disable it without the plugin participating.

## `PluginDef`

```ts
interface PluginDef {
    name: string;                      // unique, PascalCase
    description: string;               // one sentence, user-facing
    authors: string[];
    version?: string;
    tags?: PluginTag[];                // Privacy | Appearance | Chat | Media | Utility | Notifications | Developers | Fun
    searchTerms?: string[];

    required?: boolean;                // core plugins the user cannot disable
    enabledByDefault?: boolean;        // default false
    dependencies?: string[];           // other plugin names, started first

    permissions?: Permission[];        // see below — drives the risk badge and the consent prompt
    accountRisk?: "none" | "low" | "critical"; // raises, never lowers, the derived risk tier
    compatibility?(ctx: PluginContext): true | string | undefined; // reason to stay installed but inert

    settings?: SettingsSchema;
    hooks?: Hook[];
    contributes?: Contributions;
    styles?: string | string[];
    events?: EventHandlers;
    patches?: Patch[];                 // advanced, see the end of this document

    startAt?: "init" | "modulesReady" | "appReady";   // default "modulesReady"
    start?(ctx: PluginContext): void | Promise<void>;
    stop?(ctx: PluginContext): void | Promise<void>;
}
```

`stop()` must undo everything `start()` did. Anything declared as data (`hooks`, `contributes`, `styles`, `events`) is torn down by core automatically, which is why declaring is preferred over doing.

## Permissions

Declared, not requested at runtime. Core derives the plugin's risk badge from this list and shows it before the plugin is enabled.

| Permission | Grants | Risk |
|---|---|---|
| `ui` | contribute to UI anchors, inject styles | safe |
| `messages:read` | observe incoming/outgoing messages in the current session | safe |
| `messages:store` | persist message content locally | caution |
| `chats:read` | read chat and contact metadata | safe |
| `presence:write` | change what presence/typing/read signals this client sends | **risky / critical warning** |
| `messages:send` | send a message on the user's behalf | **risky** |
| `messages:bulk` | send to more than one recipient | **refused in v1** |
| `net:<host>` | network requests to one named host | caution |
| `fs:<scope>` | read/write inside one WhatsForge-owned folder | caution |
| `native` | talk to the loader's native bridge | caution |

Rules core enforces, so plugins cannot get them wrong:

- No first-party plugin requests `messages:send`; adding one requires a separate security review. The shipped plugins never call the outgoing message action.
- `net:*` and `fs:*` must name a concrete host or folder. Wildcards are rejected at build time.
- A plugin using an undeclared capability is stopped, not silently allowed.

Reasoning behind these choices is in [SAFETY.md](SAFETY.md).

## Finding things: `find`

WhatsApp Web is built from named modules registered as the page loads. The names are minified in their bodies but not in their identifiers, and they are stable across releases, so a plugin usually just names what it wants.

```ts
type Find =
    | { byName: string }               // module by its registered name — prefer this
    | { alias: string }                // a stable alias maintained by core
    | { byProps: string[] }            // module exporting all of these keys
    | { byCode: string | RegExp }      // module whose source contains this
    | { byStoreName: string }          // a named WhatsApp store
    | { byComponent: string };         // a React component by display name
```

`byName` is the everyday form:

```ts
find: { byName: "WAWebSendMsgChatAction" }
```

It is also the form that makes a plugin auditable — a reviewer can read the name and know which part of WhatsApp is being touched, which matters when the permission being granted is access to someone's messages. The first-party plugins currently use narrowly scoped, guarded DOM selectors where a native anchor is not yet exposed; those selectors are treated as optional surfaces and are never allowed to become a dependency for the core app.

`alias` points at core's curated map. Use it for anything more than one plugin needs, so that a WhatsApp rename is one fix in core rather than a fix in every plugin. `byProps`, `byCode`, `byStoreName` and `byComponent` are fallbacks — reach for them when a name has changed under you, then ask for an alias.

Resolution is lazy: nothing is looked up until first use, and an unresolved find returns `undefined`. A compatibility probe can use that result to keep the plugin installed but inert with an explanation in the panel rather than throwing.

## Changing behaviour: `hooks`

```ts
interface Hook {
    find: Find;
    wrap: string;                                   // exported function to wrap
    with(original: Function, ctx: HookContext): Function;
    when?(ctx: PluginContext): boolean;             // re-evaluated when settings change
}
```

The wrapper receives the original and returns a replacement. Core stores the original, restores it on unhook, and catches anything the wrapper throws — a throwing wrapper disables the plugin and surfaces an error in the panel instead of breaking WhatsApp.

Hooks are the primary mechanism. They are reversible, attributable, and they never alter code that WhatsApp delivered.

## Contributing UI: `contributes`

```ts
interface Contributions {
    navRail?: NavRailItem;                  // an entry in WhatsApp's left rail
    settingsTab?: SettingsTab;              // a tab inside the WhatsForge panel
    chatHeader?: HeaderButton[];            // buttons next to the chat title
    composer?: ComposerButton[];            // buttons in the message composer
    messageHoverActions?: MessageAction[];  // the row that appears on message hover
    messageContextMenu?: ContextMenuItem[];
    messageAccessory?: MessageAccessory;    // rendered under a message bubble
    chatListItem?: ChatListDecoration;      // badge/decoration on a chat list row
    modal?: Record<string, ModalComponent>;
}
```

Each contribution renders through WhatsApp's own components, obtained from core:

```ts
import { WA } from "@whatsforge/core";

const { Button, IconButton, Panel, ListRow, Tooltip, Modal } = WA.components;
const { React, useChat, useTheme } = WA.runtime;
```

Two consequences worth stating plainly: plugin UI inherits WhatsApp's theme, spacing, focus rings, keyboard behaviour and RTL handling for free; and plugins never contain a CSS selector for WhatsApp's DOM. If an anchor cannot be resolved on the running build, that contribution is simply absent — core never falls back to injecting loose markup, because that is what makes a mod look bolted on.

## Settings

A schema, not a UI. Core renders it, persists it, and gives the plugin a reactive object.

```ts
const enum OptionType { BOOLEAN, SELECT, NUMBER, SLIDER, STRING, COLOR, CUSTOM }

interface Option {
    type: OptionType;
    label: string;                        // user-facing
    description?: string;
    default: unknown;
    options?: { label: string; value: unknown }[];   // SELECT
    min?: number; max?: number; step?: number;       // NUMBER / SLIDER
    placeholder?: string;                            // STRING
    restartNeeded?: boolean;                         // default false — aim for false
    hidden?(values: Record<string, unknown>): boolean;
    validate?(value: unknown): true | string;
}
```

Read through `ctx.settings.<key>`. Writes are persisted and reactive: `when()` predicates re-evaluate and affected hooks are installed or removed without a reload.

## Events

```ts
interface EventHandlers {
    "message:received"?(msg: Message): void;
    "message:sent"?(msg: Message): void;
    "message:revoked"?(ref: MessageRef): void;
    "chat:opened"?(chat: Chat): void;
    "chat:closed"?(chat: Chat): void;
    "presence:changed"?(e: PresenceEvent): void;
    "connection:changed"?(state: ConnectionState): void;
    "theme:changed"?(theme: Theme): void;
}
```

Core owns the subscriptions to WhatsApp's internals and normalises the payloads, so plugins see a stable shape rather than whatever WhatsApp's minified objects look like this month. Handlers are registered on start and removed on stop.

## Lifecycle

| Stage | When | Available |
|---|---|---|
| `init` | before WhatsApp's scripts run | settings, styles, nothing else |
| `modulesReady` | module table populated, app not yet mounted | finds, hooks — **the default** |
| `appReady` | WhatsApp's UI has mounted | UI anchors, events, stores |

Ordering within a stage follows `dependencies`.

## Styles

```ts
styles: `
    .wf-badge {
        background: var(--wf-accent, var(--teal-primary));
        border-radius: var(--wf-radius-sm);
        font: inherit;
    }
`
```

Injected as a constructed stylesheet scoped to the plugin, removed on stop. Use WhatsApp's CSS custom properties for anything visual; hardcoded colours are how a mod ends up looking wrong in the theme you didn't test.

## `PluginContext`

```ts
interface PluginContext {
    settings: Record<string, any>;      // reactive
    logger: Logger;                     // namespaced, never logs message content
    storage: KeyValueStore;             // per-plugin, local
    net?: NetClient;                    // present only with net:<host>
    fs?: FileStore;                     // present only with fs:<scope>
    native?: NativeBridge;              // present only with native
    wa: WhatsAppApi;                    // curated read/act surface
    onDispose(fn: () => void): void;    // anything core can't tear down for you
}
```

The implementation context is safe to call at `document_start`: stylesheet
insertion falls back to the document root and waits for the DOM if necessary;
body classes, listeners, observers, and intervals are cleaned up and their
runtime failures are contained to the plugin. Plugins should still guard their
own user-triggered DOM work and treat missing WhatsApp capabilities as a normal
inert state.

## Advanced: `patches`

Rewrites a module's source before it first runs, in memory. Same idea as Vencord's patches.

```ts
patches: [{
    find: { byCode: ".USER_MENTION)" },
    replacement: { match: /(\w+)\.color=(\w+)/, replace: "$1.color=$self.tint($2)" },
    when: ctx => ctx.settings.enabled
}]
```

This is available because some things genuinely cannot be done by wrapping an export. It is not the default, and core does not use it, for one reason: a `match` that silently stops matching after a WhatsApp release is the single most common way a mod breaks. Prefer a hook. If you need a patch, add a capability probe and expect to maintain it; the first-party runtime does not use source patches for plugin behavior.

Both hooks and patches operate on code already in memory. Neither modifies anything WhatsApp delivered, and neither adds a script element to the page.

## Conventions

```
packages/plugins/<pluginName>/
    index.ts        the definePlugin default export
    styles.css      optional, imported as a string
    README.md       what it does and any caveat
```

Plugins are discovered at build time — adding the folder is enough. Third-party plugins live in `packages/userplugins/` (gitignored) and are compiled into your own build.

Checklist before opening a PR: `stop()` fully reverses `start()`; no raw selectors against WhatsApp's DOM; no hardcoded colours; permissions are the minimum that works; no message content in logs; behaves sensibly when the account is offline.

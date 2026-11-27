/**
 * What a plugin is allowed to say about itself.
 *
 * The shape here is deliberately narrow. A plugin declares data — what it needs,
 * what it offers, what it can be configured with — and core does the rest. The
 * two things it specifically may *not* do are decide its own risk level (that is
 * derived from `permissions`) and render its own settings UI (that is derived
 * from `settings`).
 */
import type { MessageEvent, MessageLike } from "../modules/messages";

export type PluginRisk = "safe" | "caution" | "risky";

/**
 * Account-safety metadata is intentionally separate from permissions. A
 * plugin can be technically read-only while still changing what WhatsApp
 * reports to other people. Core uses this only to make the warning stricter;
 * it can never make a permission look safer.
 */
export type PluginAccountRisk = "none" | "low" | "critical";
/**
 * Capabilities, declared up front rather than requested at runtime. The list is
 * what the user is shown before they switch a plugin on, and it is what the risk
 * badge is computed from. See `permissions.ts` for the plain-language wording
 * and the risk each one carries.
 */
export type Permission =
    | "ui"
    | "chats:read"
    | "messages:read"
    | "messages:store"
    | "presence:write"
    | "messages:send"
    | "native"
    | `net:${string}`
    | `fs:${string}`;

/** Drives the category pills in the panel. Exactly one per plugin. */
export type PluginCategory = "privacy" | "appearance" | "media" | "productivity" | "utility" | "developer";

export const CATEGORIES: readonly { id: PluginCategory; label: string }[] = [
    { id: "privacy", label: "Privacy" },
    { id: "appearance", label: "Appearance" },
    { id: "media", label: "Media" },
    { id: "productivity", label: "Productivity" },
    { id: "utility", label: "Utility" },
    { id: "developer", label: "Developer" }
];

interface OptionBase {
    /** User-facing, sentence case, no jargon. */
    label: string;
    /** One short line under the label. Skip it if the label already says it. */
    hint?: string;
    /**
     * Shown only when this is true, re-evaluated on every settings change. Use
     * it for sub-options that only mean something under a parent toggle.
     */
    when?: (values: Record<string, unknown>) => boolean;
    /**
     * Optional parent option key. Core uses this to make dependent settings
     * visibly subordinate without giving plugins permission to render markup.
     */
    parent?: string;
    /**
     * Set this only when the option genuinely cannot be applied live. Aim for
     * never: a plugin that has to be restarted to change a checkbox has a bug in
     * its `stop()`.
     */
    reloadNeeded?: boolean;
}

export interface BooleanOption extends OptionBase {
    type: "boolean";
    default: boolean;
}

export interface SelectOption extends OptionBase {
    type: "select";
    default: string;
    choices: readonly { value: string; label: string }[];
}

export interface StringOption extends OptionBase {
    type: "string";
    default: string;
    placeholder?: string;
    multiline?: boolean;
    validate?: (value: string) => true | string;
}

export interface NumberOption extends OptionBase {
    type: "number";
    default: number;
    min?: number;
    max?: number;
    step?: number;
}

export interface SliderOption extends OptionBase {
    type: "slider";
    default: number;
    min: number;
    max: number;
    step?: number;
    /** Appended to the displayed value, e.g. `px`. */
    unit?: string;
}

export type PluginOption = BooleanOption | SelectOption | StringOption | NumberOption | SliderOption;

export type SettingsSchema = Record<string, PluginOption>;

/** Resolved values, keyed the same way as the schema. */
export type SettingsValues = Record<string, unknown>;

export interface PluginLogger {
    debug(message: string, ...rest: unknown[]): void;
    info(message: string, ...rest: unknown[]): void;
    warn(message: string, ...rest: unknown[]): void;
    error(message: string, ...rest: unknown[]): void;
}

export type FeatureState = "waiting" | "ready" | "inactive" | "degraded" | "unsupported";
export interface FeatureStatus {
    name: string;
    state: FeatureState;
    detail: string;
}

/**
 * Everything a plugin is given, and the only way it should reach the page.
 *
 * Every method that creates something also remembers how to undo it. That is
 * the whole point: `stop()` is core's job, not the plugin's, so a plugin cannot
 * leave a hook or a stylesheet behind when the user switches it off.
 */
export interface PluginContext {
    readonly id: string;
    /** Live: reads reflect the current value, with the schema default as fallback. */
    readonly settings: SettingsValues;
    readonly log: PluginLogger;
    /** Availability of a specific feature, distinct from successful plugin startup. */
    reportFeature(name: string, state: FeatureState, detail: string): void;

    /** Wraps `target[key]`. Returns false if refused. Unhooked automatically on stop. */
    wrap(
        target: Record<string, unknown>,
        key: string,
        wrapper: (original: (...args: unknown[]) => unknown, ...args: unknown[]) => unknown,
        label?: string
    ): boolean;

    /** Resolves a module by its registered name, or `undefined`. */
    module(name: string): Record<string, unknown> | undefined;
    /** Resolves one of core's curated aliases, or `undefined`. */
    alias(name: string): Record<string, unknown> | undefined;

    /**
     * Bind to a named module after its factory runs, before its importer resumes.
     * Existing modules resolve once declared dependencies exist. Detached on stop;
     * future factories retain their arity and are never executed at define time.
     */
    onModule(name: string, handler: (exports: Record<string, unknown>) => void): void;

    /**
     * Messages arriving, being edited, and being deleted, off WhatsApp's own
     * collection. Detached on stop.
     *
     * Needs `messages:read` — asking without it logs and does nothing, so a
     * plugin cannot read the account's messages while showing a `safe` badge.
     */
    onMessage(event: MessageEvent, handler: (msg: MessageLike) => void): void;

    /** A stable id for a message model, or `undefined` if its shape changed. */
    messageId(msg: MessageLike | undefined): string | undefined;

    /**
     * Adds a stylesheet and returns a function that rewrites it. Removed on stop.
     * Rewriting beats adding a second sheet when an option changes — otherwise a
     * slider being dragged leaves a sheet on the page per frame.
     */
    style(css: string): (css: string) => void;
    /** Adds a class to `<body>`. Removed on stop. */
    bodyClass(name: string): void;

    listen<K extends keyof DocumentEventMap>(
        target: EventTarget,
        type: K | string,
        handler: (event: Event) => void,
        options?: AddEventListenerOptions
    ): void;
    observe(target: Node, init: MutationObserverInit, callback: MutationCallback): void;
    interval(fn: () => void, ms: number): void;
    timeout(fn: () => void, ms: number): void;

    /** For anything core cannot tear down for you. */
    dispose(fn: () => void): void;

    /**
     * True when the plugin should act on this chat, given its own scope options.
     * One implementation for every plugin — see `scope.ts`.
     */
    inScope(chatOrJid: unknown): boolean;
}

export interface PluginDef {
    /** Stable, kebab-case. This is the storage key, so renaming it loses settings. */
    id: string;
    /** Display name. */
    name: string;
    /** One sentence, user-facing, says what it does for them. */
    description: string;
    authors: string[];
    version: string;
    category: PluginCategory;
    /** Visible chips, and part of the search index. */
    tags?: string[];
    /** Invisible search aliases — the words a user would type, not ours. */
    searchTerms?: string[];

    permissions: Permission[];
    settings?: SettingsSchema;

    /** Additional account-safety warning, never a reduction of permission risk. */
    accountRisk?: PluginAccountRisk;

    /** Default false. Anything that changes what WhatsApp sends stays off. */
    enabledByDefault?: boolean;
    /** Cannot be switched off in the panel. Core surfaces only. */
    required?: boolean;
    /** Other plugin ids, started first. */
    dependencies?: string[];

    /** One short line shown next to the risk badge, if the risk needs explaining. */
    caveat?: string;

    /**
     * A cheap, side-effect-free capability probe. Returning a string keeps the
     * plugin installed but starts it in inert mode when WhatsApp changed shape.
     */
    compatibility?: (ctx: PluginContext) => true | string | undefined;

    start?(ctx: PluginContext): void;
    stop?(ctx: PluginContext): void;
    /** Called when any of this plugin's options change while it is running. */
    settingsChanged?(ctx: PluginContext): void;
}

/**
 * Identity function. It exists for the type checking and for the grep: every
 * plugin file ends in one of these, so `definePlugin` finds all of them.
 */
export function definePlugin(def: PluginDef): PluginDef {
    return def;
}

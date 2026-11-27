/**
 * The plugin registry: what exists, what is running, and what happens when the
 * user flips a switch.
 *
 * Toggling is live. Nothing here reloads WhatsApp, and nothing asks the plugin
 * to remember what it did — `stop()` is the context's undo list plus
 * `unhookAll`, so a plugin that only declares things needs no `stop()` at all.
 */
import { log } from "../log";
import { onDefine } from "../modules/registry";
import { settingsStore } from "../state/settings";
import { createContext, type Live } from "./context";
import { problemsWith, riskOf } from "./permissions";
import type { PluginDef, PluginRisk } from "./types";

export type PluginOrigin = "builtin" | "custom";

export interface Entry {
    readonly def: PluginDef;
    readonly risk: PluginRisk;
    readonly origin: PluginOrigin;
    readonly folder?: string | undefined;
    /** Present only while running. */
    live?: Live | undefined;
    /** Set when start() threw, so the panel can say why instead of lying. */
    failure?: string | undefined;
}

const entries = new Map<string, Entry>();
const waitingForModules = new Set<string>();
let retryQueued = false;

onDefine(() => {
    if (!waitingForModules.size || retryQueued) return;
    // Haste may register a whole bundle synchronously. Let it finish before a
    // capability probe requires anything, and retry in a microtask so plugins
    // arm before the next macrotask turn.
    retryQueued = true;
    queueMicrotask(() => {
        retryQueued = false;
        if (!waitingForModules.size) return;
        for (const id of [...waitingForModules]) {
            if (isEnabled(id) && settingsStore.getGeneral().enabled) start(id);
            else waitingForModules.delete(id);
        }
        settingsStore.refresh();
    });
});

export function register(
    def: PluginDef,
    meta?: { origin?: PluginOrigin | undefined; folder?: string | undefined }
): boolean {
    if (entries.has(def.id)) {
        log.warn("plugin", `${def.id} is already registered — ignoring the second one`);
        return false;
    }

    const problems = problemsWith(def.permissions);
    if (problems.length > 0) {
        // Refusing to register is the point: a permission core does not
        // understand is a capability nobody reviewed.
        log.error("plugin", `${def.id} refused: ${problems.join("; ")}`);
        return false;
    }

    const permissionRisk = riskOf(def.permissions);
    const risk =
        def.accountRisk === "critical"
            ? "risky"
            : def.accountRisk === "low" && permissionRisk === "safe"
              ? "caution"
              : permissionRisk;
    entries.set(def.id, {
        def,
        risk,
        origin: meta?.origin ?? "builtin",
        ...(meta?.folder ? { folder: meta.folder } : {})
    });
    return true;
}

export function unregister(id: string): void {
    stop(id);
    waitingForModules.delete(id);
    entries.delete(id);
}

export function get(id: string): Entry | undefined {
    return entries.get(id);
}

export function all(): Entry[] {
    return [...entries.values()];
}

export function isRunning(id: string): boolean {
    return entries.get(id)?.live !== undefined;
}

export function failureOf(id: string): string | undefined {
    return entries.get(id)?.failure;
}

export function featuresOf(id: string) {
    return [...(entries.get(id)?.live?.features.values() ?? [])];
}

/** The user's choice if they have made one, the plugin's default otherwise. */
export function isEnabled(id: string): boolean {
    const entry = entries.get(id);
    if (!entry) return false;
    if (entry.def.required) return true;
    return settingsStore.pluginChoice(id) ?? entry.def.enabledByDefault ?? false;
}

export function start(id: string, seen: Set<string> = new Set()): void {
    if (!settingsStore.getGeneral().enabled) return;
    const entry = entries.get(id);
    if (!entry || entry.live) return;

    if (seen.has(id)) {
        log.error("plugin", `dependency cycle involving ${id}`);
        return;
    }
    seen.add(id);

    for (const dependency of entry.def.dependencies ?? []) {
        if (!entries.has(dependency)) {
            entry.failure = `needs ${dependency}, which is not installed`;
            log.warn("plugin", `${id} not started: ${entry.failure}`);
            return;
        }
        start(dependency, seen);
        if (!isRunning(dependency)) {
            if (waitingForModules.has(dependency)) waitingForModules.add(id);
            entry.failure = `needs ${dependency}, which failed to start`;
            log.warn("plugin", `${id} not started: ${entry.failure}`);
            return;
        }
    }

    const live = createContext(entry.def);
    waitingForModules.delete(id);
    try {
        const compatibility = entry.def.compatibility?.(live.ctx);
        if (compatibility && compatibility !== true) {
            if (live.missingModules.size) waitingForModules.add(id);
            live.teardown();
            entry.failure = `unsupported WhatsApp capability: ${compatibility}`;
            log.warn("plugin", `${id} kept installed but inactive: ${entry.failure}`);
            return;
        }
        entry.def.start?.(live.ctx);
        entry.live = live;
        entry.failure = undefined;
        log.debug("plugin", `started ${id}`);
    } catch (err) {
        // A plugin that threw halfway through start() may already have hooked
        // something, so tear down before giving up on it.
        try {
            entry.def.stop?.(live.ctx);
        } catch (stopErr) {
            log.error("plugin", `${id} threw while recovering from start failure`, stopErr);
        }
        live.teardown();
        entry.failure = err instanceof Error ? err.message : String(err);
        log.error("plugin", `${id} failed to start`, err);
    }
}

export function stop(id: string): void {
    waitingForModules.delete(id);
    const entry = entries.get(id);
    if (!entry?.live) return;

    // Anything depending on this has to go first, or it is left running against
    // a plugin that no longer exists.
    for (const other of entries.values()) {
        if (other.live && other.def.dependencies?.includes(id)) stop(other.def.id);
    }

    const live = entry.live;
    entry.live = undefined;
    try {
        entry.def.stop?.(live.ctx);
    } catch (err) {
        log.error("plugin", `${id} threw while stopping`, err);
    }
    // Runs regardless: the whole point is that cleanup does not depend on the
    // plugin behaving.
    live.teardown();
    log.debug("plugin", `stopped ${id}`);
}

export function toggle(id: string, enabled: boolean): void {
    const entry = entries.get(id);
    if (entry?.def.required && !enabled) return;

    // Tear down first on disable. The store notifies panel subscribers
    // synchronously, so persisting the off-state before cleanup briefly lets a
    // stale hook observe the new setting and continue acting during the same
    // event turn. The plugin is inert before the UI is told it is off.
    if (!enabled) {
        stop(id);
        settingsStore.setPluginEnabled(id, false);
        return;
    }

    settingsStore.setPluginEnabled(id, true);
    start(id);
}

/**
 * Applies a settings change without a restart.
 *
 * `reloadNeeded` options are the exception, and they get a stop/start rather
 * than a page reload — which is still invisible to the user, just heavier.
 */
export function optionsChanged(id: string, changed: readonly string[]): void {
    const entry = entries.get(id);
    if (!entry) return;
    if (!entry.live) {
        if (isEnabled(id)) start(id);
        return;
    }

    const heavy = changed.some(key => entry.def.settings?.[key]?.reloadNeeded);
    if (heavy) {
        const runningBefore = all()
            .filter(other => other.live)
            .map(other => other.def.id);
        stop(id);
        start(id);
        for (const previous of runningBefore) {
            if (isEnabled(previous)) start(previous);
        }
        return;
    }

    try {
        entry.def.settingsChanged?.(entry.live.ctx);
    } catch (err) {
        log.error("plugin", `${id} threw on a settings change`, err);
        // A settings handler may have applied half of a new configuration before
        // failing. Recreate the context so all registered cleanup and hooks return
        // to a known state, then let the compatibility probe decide whether the
        // new WhatsApp shape is safe to run.
        stop(id);
        if (isEnabled(id)) start(id);
    }
}

/** Everything off, in one call — the master switch and teardown both use it. */
export function stopAll(): void {
    waitingForModules.clear();
    retryQueued = false;
    for (const entry of entries.values()) {
        if (entry.live) stop(entry.def.id);
    }
}

export function startEnabled(): void {
    if (!settingsStore.getGeneral().enabled) return;
    for (const entry of entries.values()) {
        if (isEnabled(entry.def.id)) start(entry.def.id);
    }
}

/**
 * Search text for one plugin.
 *
 * `searchTerms` exists so a plugin can be found by the word a user would type
 * rather than the one we chose: somebody looking for "blue ticks" should land on
 * the read-receipts plugin without knowing we called it that.
 */
export function searchIndex(def: PluginDef): string {
    return [def.name, def.description, def.category, ...(def.tags ?? []), ...(def.searchTerms ?? [])]
        .join(" ")
        .toLowerCase();
}

export function matches(def: PluginDef, query: string): boolean {
    if (!query) return true;
    const haystack = searchIndex(def);
    // Every word has to appear somewhere, in any order — "privacy typing" finds
    // ghost mode, which a single-substring match would not.
    return query
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .every(word => haystack.includes(word));
}

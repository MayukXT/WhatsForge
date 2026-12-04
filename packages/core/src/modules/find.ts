import { log } from "../log";
import { ALIASES } from "./aliases";
import { allRecords, getRecord, isInstalled, isLateInjected, moduleCount, requireModule } from "./registry";

export type Find =
    | { byName: string }
    | { alias: string }
    | { byProps: string[] }
    | { byCode: string | RegExp }
    | { byStoreName: string }
    | { byComponent: string };

export interface Resolution {
    /** The module's exports, or undefined if nothing matched. */
    exports: Record<string, unknown> | undefined;
    /** Registered name of whatever matched, for error messages and the panel. */
    name: string | undefined;
    /** Why it failed, when it did. */
    reason?: string;
}

function hasAllProps(value: unknown, props: readonly string[]): value is Record<string, unknown> {
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
    return props.every(p => p in (value as object));
}

/**
 * Resolves a module by name without asking for one that does not exist.
 *
 * `require("nope")` does not merely return undefined: WhatsApp's Haste runtime
 * throws, and Meta's ErrorUtils catches and *reports* it first — measured, a
 * mistyped module name showed up as `Requiring unknown module "react-dom"` in
 * WhatsApp's own error channel. So a name we recorded is required directly, and
 * anything we never saw defined is refused locally.
 *
 * The registry is only authoritative when we hooked `__d` in time. On a late
 * injection it is empty or partial, so fall through to `require()` rather than
 * pretending nothing exists.
 */
function resolveByName(name: string): Resolution {
    if (isInstalled() && !isLateInjected() && !getRecord(name)) {
        return { exports: undefined, name: undefined, reason: `no module named "${name}"` };
    }
    if (!isInstalled() && moduleCount() > 0 && !getRecord(name)) {
        return { exports: undefined, name: undefined, reason: `no module named "${name}"` };
    }

    const exports = requireModule<Record<string, unknown>>(name);
    if (exports) return { exports, name };
    return {
        exports: undefined,
        name: undefined,
        reason: getRecord(name)
            ? `module "${name}" is defined but require() returned nothing`
            : `no module named "${name}"`
    };
}

/**
 * Source-text search over recorded factories.
 *
 * Deliberately does not execute anything to test a candidate: a module's
 * factory may set up state WhatsApp expects to control the timing of, so we
 * narrow by source first and only then require the one candidate.
 */
function searchSource(predicate: (source: string) => boolean): string[] {
    const hits: string[] = [];
    for (const record of allRecords()) {
        if (predicate(record.source)) hits.push(record.name);
    }
    return hits;
}

function resolveByCode(needle: string | RegExp): Resolution {
    const test =
        typeof needle === "string" ? (s: string) => s.includes(needle) : (s: string) => needle.test(s);
    const hits = searchSource(test);
    if (hits.length === 0)
        return { exports: undefined, name: undefined, reason: `no module source matched ${needle}` };
    if (hits.length > 1)
        log.debug("find", `byCode ${needle} matched ${hits.length} modules, taking ${hits[0]}`);
    return resolveByName(hits[0]!);
}

function resolveByProps(props: readonly string[]): Resolution {
    if (props.length === 0)
        return { exports: undefined, name: undefined, reason: "byProps needs at least one key" };

    // Exported keys survive minification, so they appear literally in the
    // factory source. That makes the source a cheap pre-filter.
    const hits = searchSource(source => props.every(p => source.includes(p)));
    for (const name of hits) {
        const exports = requireModule<Record<string, unknown>>(name);
        if (hasAllProps(exports, props)) return { exports, name };
    }
    return {
        exports: undefined,
        name: undefined,
        reason: `no module exports all of [${props.join(", ")}] (${hits.length} source candidates)`
    };
}

function resolveByStoreName(storeName: string): Resolution {
    const found = resolveByProps([storeName]);
    if (!found.exports) return { ...found, reason: `no module exports a store named "${storeName}"` };
    return found;
}

function resolveByComponent(displayName: string): Resolution {
    const hits = searchSource(source => source.includes(displayName));
    for (const name of hits) {
        const exports = requireModule<Record<string, unknown>>(name);
        if (!exports) continue;
        for (const value of Object.values(exports)) {
            if (typeof value !== "function") continue;
            const label = (value as { displayName?: string }).displayName ?? value.name;
            if (label === displayName) return { exports, name };
        }
    }
    return { exports: undefined, name: undefined, reason: `no component named "${displayName}"` };
}

export function resolve(find: Find): Resolution {
    if ("byName" in find) return resolveByName(find.byName);
    if ("alias" in find) {
        const target = ALIASES[find.alias];
        if (!target) return { exports: undefined, name: undefined, reason: `unknown alias "${find.alias}"` };
        return resolveByName(target);
    }
    if ("byCode" in find) return resolveByCode(find.byCode);
    if ("byProps" in find) return resolveByProps(find.byProps);
    if ("byStoreName" in find) return resolveByStoreName(find.byStoreName);
    if ("byComponent" in find) return resolveByComponent(find.byComponent);
    return { exports: undefined, name: undefined, reason: `unrecognised find: ${JSON.stringify(find)}` };
}

export function describe(find: Find): string {
    const [key, value] = Object.entries(find)[0] ?? ["?", "?"];
    return `${key}: ${Array.isArray(value) ? `[${value.join(", ")}]` : String(value)}`;
}

/**
 * Defers a lookup until something actually touches the result. Plugins declare
 * what they want at load time, long before WhatsApp has defined it.
 */
export function lazy<T extends object>(get: () => T | undefined, label: string): T {
    let cached: T | undefined;
    const load = () => {
        if (cached === undefined) cached = get();
        if (cached === undefined) throw new Error(`WhatsForge: ${label} is not available`);
        return cached;
    };
    return new Proxy({} as T, {
        get: (_t, prop) => Reflect.get(load(), prop),
        set: (_t, prop, value) => Reflect.set(load(), prop, value),
        has: (_t, prop) => Reflect.has(load(), prop),
        ownKeys: () => Reflect.ownKeys(load()),
        // The proxy target is an empty object it never sees, so every descriptor
        // has to come back configurable or Object.keys() trips the invariant
        // check and throws inside whatever WhatsApp code is iterating us.
        getOwnPropertyDescriptor: (_t, prop) => {
            const descriptor = Reflect.getOwnPropertyDescriptor(load(), prop);
            return descriptor ? { ...descriptor, configurable: true } : undefined;
        },
        getPrototypeOf: () => Reflect.getPrototypeOf(load())
    });
}

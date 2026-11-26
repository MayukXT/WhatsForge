import { DEV, log } from "../log";

/**
 * Function wrapping, with enough bookkeeping that a plugin can be switched off
 * again cleanly.
 *
 * Two rules shape this file:
 *
 * 1. A wrapper that throws must not take WhatsApp with it. Every wrapper call
 *    sits inside a `try`, and on failure the call falls through to whatever was
 *    being wrapped. On a send path that is the difference between "my plugin is
 *    broken" and "my messages stopped sending and nobody said why".
 * 2. Unhooking has to work in any order. Several plugins may wrap the same
 *    function and the user may disable the middle one, so the property is
 *    replaced exactly once by a dispatcher that reads a live list — rather than
 *    each hook remembering "the previous value" and restoring it later, which
 *    only unwinds correctly in reverse.
 */

/** Receives the next function in the chain, then the original arguments. */
export type Wrapper = (original: (...args: unknown[]) => unknown, ...args: unknown[]) => unknown;

export interface HookHandle {
    readonly owner: string;
    readonly label: string;
    /** False for refused or removed hooks. */
    readonly active: boolean;
    /** Idempotent. Removes only this hook, leaving any others on the same function. */
    unhook(): void;
}

type AnyFn = (...args: unknown[]) => unknown;

interface Hook {
    readonly owner: string;
    readonly label: string;
    readonly wrapper: Wrapper;
}

interface Site {
    readonly target: Record<string, unknown>;
    readonly key: string;
    readonly original: AnyFn;
    /** The descriptor we displaced, so the property can be put back as it was. */
    readonly descriptor: PropertyDescriptor | undefined;
    hooks: Hook[];
    /** The composed hooks, rebuilt only when the list changes. */
    chain: AnyFn | undefined;
}

const sites = new WeakMap<object, Map<string, Site>>();
const active = new Set<Site>();

const TIMING_LIMIT = 512;
const dispatchSamples = new Array<number>(TIMING_LIMIT);
let dispatchSampleCount = 0;
let dispatchSampleCursor = 0;
let lastDispatchSample = 0;
let sampleTick = 0;

const clock: () => number =
    typeof performance !== "undefined" && typeof performance.now === "function"
        ? () => performance.now()
        : () => Date.now();

function recordDispatchSample(milliseconds: number): void {
    if (!Number.isFinite(milliseconds)) return;
    const sample = Math.max(0, milliseconds);
    dispatchSamples[dispatchSampleCursor] = sample;
    lastDispatchSample = sample;
    if (dispatchSampleCount < TIMING_LIMIT) {
        dispatchSampleCount += 1;
    }
    dispatchSampleCursor = (dispatchSampleCursor + 1) % TIMING_LIMIT;
}

/**
 * Runs one hook around `inner`.
 *
 * The `original` handed to the wrapper records whether it was reached. If the
 * wrapper calls through and *then* throws, its side effects have already
 * happened — calling `inner` a second time as a fallback would send a second
 * message. So the recorded result is reused instead.
 */
function invoke(hook: Hook, inner: AnyFn, thisArg: unknown, args: unknown[]): unknown {
    let reached = false;
    let result: unknown;
    let hostThrew = false;
    let hostError: unknown;
    const sampled = dispatchSampleCount < 64 || (++sampleTick & 7) === 0;
    const started = sampled ? clock() : 0;

    const original = function (this: unknown, ...passed: unknown[]) {
        reached = true;
        // A plugin calling `original(...)` as a bare function has no receiver,
        // so fall back to the one the call site used.
        const receiver = this === undefined || this === globalThis ? thisArg : this;
        try {
            result = inner.apply(receiver, passed);
        } catch (err) {
            hostThrew = true;
            hostError = err;
            throw err;
        }
        return result;
    };

    try {
        const wrapper = hook.wrapper as AnyFn;
        switch (args.length) {
            case 0:
                return wrapper.call(thisArg, original);
            case 1:
                return wrapper.call(thisArg, original, args[0]);
            case 2:
                return wrapper.call(thisArg, original, args[0], args[1]);
            case 3:
                return wrapper.call(thisArg, original, args[0], args[1], args[2]);
            default:
                return wrapper.apply(thisArg, [original, ...args]);
        }
    } catch (err) {
        if (hostThrew) throw hostError;
        log.error("hooks", `${hook.owner} wrapping ${hook.label}`, err);
        if (DEV) throw err;
        return reached ? result : inner.apply(thisArg, args);
    } finally {
        if (sampled) {
            // This is deliberately named dispatch latency rather than WhatsApp
            // slowdown: the sample includes the host function when a plugin calls
            // through. It is a useful health signal, not a claim about total app
            // performance.
            recordDispatchSample(clock() - started);
        }
    }
}

function chainOf(site: Site): AnyFn {
    if (site.chain) return site.chain;

    // Innermost is the original; each hook wraps the composition before it, so
    // the most recently added hook ends up outermost.
    let inner: AnyFn = site.original;
    for (const hook of site.hooks) {
        const next = inner;
        inner = function (this: unknown, ...args: unknown[]) {
            return invoke(hook, next, this, args);
        };
    }

    site.chain = inner;
    return inner;
}
function refuse(key: string, why: string): undefined {
    log.error("hooks", `cannot hook "${key}": ${why}`);
    return undefined;
}

/** Finds or creates the single dispatcher for one property. */
function siteFor(target: Record<string, unknown>, key: string): Site | undefined {
    const table = sites.get(target);
    const existing = table?.get(key);
    if (existing) return existing;

    const current = target[key];
    if (typeof current !== "function") return refuse(key, `it is ${typeof current}, not a function`);
    if (Object.isFrozen(target)) return refuse(key, "the module is frozen");

    // Classes throw when called without `new`, and a dispatcher that forwards a
    // plain call cannot help with that. Constructors are out of scope.
    if (/^class[\s{]/.test(String(current))) return refuse(key, "it is a class, not a plain function");

    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (descriptor && !descriptor.configurable && !descriptor.writable) {
        return refuse(key, "the property is neither writable nor configurable");
    }
    if (descriptor?.get) {
        // Reading it above already ran the getter, so laziness is spent either
        // way; from here on the property is a plain value.
        log.debug("hooks", `${key} was an accessor — replacing it with a value property`);
    }

    const original = current as AnyFn;
    const site: Site = { target, key, original, descriptor, hooks: [], chain: undefined };

    const dispatcher = function (this: unknown, ...args: unknown[]) {
        return chainOf(site).apply(this, args);
    };
    // Keep the shape of what we replaced: WhatsApp reads `.length` off some
    // callbacks, and a wrong `name` makes every stack trace below here lie.
    Object.defineProperty(dispatcher, "name", { value: original.name, configurable: true });
    Object.defineProperty(dispatcher, "length", { value: original.length, configurable: true });
    // Several of these exports carry statics or a `prototype` alongside the call.
    Object.assign(dispatcher, original);

    try {
        Object.defineProperty(target, key, {
            configurable: descriptor?.configurable ?? true,
            enumerable: descriptor?.enumerable ?? true,
            writable: true,
            value: dispatcher
        });
    } catch {
        return refuse(key, "the host rejected replacing this export");
    }

    const owned = table ?? new Map<string, Site>();
    owned.set(key, site);
    sites.set(target, owned);
    active.add(site);
    return site;
}
/** Puts the property back the way we found it. Only called when no hooks remain. */
function teardown(site: Site): void {
    if (site.descriptor) Object.defineProperty(site.target, site.key, site.descriptor);
    // No own descriptor means the function was inherited, so deleting ours
    // re-exposes the prototype's rather than shadowing it with a copy.
    else delete site.target[site.key];

    sites.get(site.target)?.delete(site.key);
    active.delete(site);
}

/**
 * Wraps `target[key]`. The wrapper is called with the next function in the
 * chain followed by the original arguments, and is free not to call it.
 *
 * `label` is what shows up in logs and in the debug panel — pass something a
 * user can recognise, like `WAWebPresenceChatAction.markComposing`.
 */
export function wrap(
    owner: string,
    target: Record<string, unknown>,
    key: string,
    wrapper: Wrapper,
    label = key
): HookHandle {
    const site = siteFor(target, key);
    // Refusals are logged, not thrown: one unhookable function should not stop a
    // plugin from installing the rest of its hooks.
    if (!site) return { owner, label, active: false, unhook: () => undefined };

    const hook: Hook = { owner, label, wrapper };
    site.hooks.push(hook);
    site.chain = undefined;
    log.debug("hooks", `${owner} wrapped ${label}`);

    let live = true;
    return {
        owner,
        label,
        get active() {
            return site.hooks.includes(hook);
        },
        unhook() {
            if (!live) return;
            live = false;
            const i = site.hooks.indexOf(hook);
            if (i >= 0) site.hooks.splice(i, 1);
            site.chain = undefined;
            if (site.hooks.length === 0) teardown(site);
        }
    };
}

/** Removes every hook belonging to one plugin. Returns how many came off. */
export function unhookAll(owner: string): number {
    let removed = 0;
    for (const site of [...active]) {
        const kept = site.hooks.filter(h => h.owner !== owner);
        if (kept.length === site.hooks.length) continue;
        removed += site.hooks.length - kept.length;
        site.hooks = kept;
        site.chain = undefined;
        if (kept.length === 0) teardown(site);
    }
    return removed;
}

export function activeHooks(): Array<{ owner: string; label: string; key: string }> {
    const out: Array<{ owner: string; label: string; key: string }> = [];
    for (const site of active) {
        for (const hook of site.hooks) out.push({ owner: hook.owner, label: hook.label, key: site.key });
    }
    return out;
}

export function hookCount(): number {
    let n = 0;
    for (const site of active) n += site.hooks.length;
    return n;
}

export interface HookPerformanceSnapshot {
    readonly samples: number;
    readonly lastMs: number;
    readonly p50Ms: number;
    readonly p95Ms: number;
    readonly maxMs: number;
}

function percentile(sorted: readonly number[], fraction: number): number {
    if (sorted.length === 0) return 0;
    const index = Math.min(sorted.length - 1, Math.ceil((sorted.length - 1) * fraction));
    return sorted[index] ?? 0;
}

/** A small, bounded snapshot for Diagnostics; no raw call data is retained. */
export function performanceSnapshot(): HookPerformanceSnapshot {
    const sorted = dispatchSamples.slice(0, dispatchSampleCount).sort((a, b) => a - b);
    return {
        samples: dispatchSampleCount,
        lastMs: lastDispatchSample,
        p50Ms: percentile(sorted, 0.5),
        p95Ms: percentile(sorted, 0.95),
        maxMs: sorted.at(-1) ?? 0
    };
}

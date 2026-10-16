import { guarded } from "../guard";
import { log } from "../log";

export type Factory = (...args: unknown[]) => unknown;

/** WhatsApp's Haste module registration signature: `__d(name, deps, factory, priority)`. */
type DefineFn = (name: string, deps: unknown, factory: Factory, priority?: number) => unknown;

export interface ModuleRecord {
    readonly name: string;
    readonly deps: readonly string[] | null;
    readonly priority: number | undefined;
    readonly factory: Factory;
    /** `String(factory)`, computed on first read and cached. */
    readonly source: string;
}

/**
 * Lets a plugin substitute a module's factory before WhatsApp ever runs it.
 * Returning the factory unchanged is the normal case; only `patches` uses this.
 *
 * A substitute must accept and forward whatever Haste passes. Arity is handled
 * for you — see `matchArity`.
 */
export type FactoryTransform = (record: ModuleRecord, factory: Factory) => Factory;

const records = new Map<string, ModuleRecord>();
const transforms: Array<{ owner: string; transform: FactoryTransform }> = [];
const defineListeners = new Set<(record: ModuleRecord) => void>();

let realDefine: DefineFn | undefined;
let installed = false;
let seen = 0;

function makeRecord(name: string, deps: unknown, factory: Factory, priority?: number): ModuleRecord {
    let source: string | undefined;
    return {
        name,
        deps: Array.isArray(deps) ? (deps as string[]) : null,
        priority,
        factory,
        // Thousands of modules go through here on every load; stringifying them
        // all up front costs more than every byCode search we will ever run.
        get source() {
            if (source === undefined) {
                try {
                    source = String(factory);
                } catch {
                    source = "";
                }
            }
            return source;
        }
    };
}

const notify = guarded("registry.notify", (record: ModuleRecord) => {
    for (const listener of defineListeners) {
        try {
            listener(record);
        } catch (err) {
            // One bad listener must not stop the others, and must not stop the
            // module from being defined.
            log.error("registry.listener", record.name, err);
        }
    }
});

/**
 * Gives a substituted factory the same `length` as the one it replaces.
 *
 * Measured on 2.2631.102.0, and it cost an afternoon: Haste decides how to
 * invoke a factory from its arity. A `(...args)` wrapper reports `length === 0`,
 * gets called with a different argument convention, and the module comes out
 * subtly wrong — the symptom is WhatsApp's own error boundary replacing the
 * entire app with "Unexpected error occurred", with no exception anywhere,
 * because ErrorGuard has already logged something else and gone quiet.
 *
 * `Function.prototype.length` is configurable, so this is a one-line fix that
 * every transform gets for free rather than having to remember.
 */
function matchArity(substitute: Factory, original: Factory): Factory {
    if (substitute.length === original.length) return substitute;
    try {
        Object.defineProperty(substitute, "length", {
            value: original.length,
            configurable: true
        });
    } catch (err) {
        log.error("registry.transform", "could not match factory arity", err);
    }
    return substitute;
}

function interceptDefine(
    this: unknown,
    name: string,
    deps: unknown,
    factory: Factory,
    priority?: number
): unknown {
    let effective = factory;
    let record = makeRecord(name, deps, factory, priority);

    if (transforms.length > 0 && typeof factory === "function") {
        for (const { owner, transform } of transforms) {
            try {
                const next = transform(record, effective);
                if (typeof next === "function" && next !== effective) {
                    effective = matchArity(next, factory);
                    record = makeRecord(name, deps, effective, priority);
                }
            } catch (err) {
                log.error("registry.transform", `${owner} on ${name}`, err);
            }
        }
    }

    records.set(name, record);
    seen++;
    const result = realDefine?.call(this, name, deps, effective, priority);
    notify(record);
    return result;
}

/**
 * Takes ownership of `window.__d` before WhatsApp's bundle loads.
 *
 * A one-shot wrap is not enough: the page's first inline script installs a stub
 * that queues definitions, and the real Haste runtime replaces it later. So we
 * own the property and keep whatever they assign underneath us.
 */
export function install(): void {
    if (installed) return;

    const existing = (window as unknown as { __d?: DefineFn }).__d;
    if (typeof existing === "function") {
        // Late injection. Everything defined before now is invisible to us and
        // only reachable through require(), which is worth knowing about.
        realDefine = existing;
        log.warn("registry", "__d already existed — injected late, early modules will not be recorded");
    }

    const forwarder = interceptDefine as DefineFn;

    try {
        Object.defineProperty(window, "__d", {
            configurable: true,
            enumerable: true,
            get: () => forwarder,
            set: (value: DefineFn) => {
                if (value !== forwarder) realDefine = value;
            }
        });
    } catch (err) {
        log.warn("registry", "could not define __d getter on window", err);
        return;
    }

    // Trap Object.defineProperty calls on window.__d so WhatsApp 2.2632.100.0+'s
    // inline definition captures the real define function without clobbering
    // WhatsForge's module interception accessor.
    try {
        const originalDefineProperty = Object.defineProperty;
        Object.defineProperty = <T>(
            target: T,
            prop: PropertyKey,
            descriptor: PropertyDescriptor & ThisType<unknown>
        ): T => {
            if (target === window && prop === "__d") {
                if (typeof descriptor.value === "function" && descriptor.value !== forwarder) {
                    realDefine = descriptor.value as DefineFn;
                } else if (typeof descriptor.get === "function") {
                    try {
                        const val = descriptor.get.call(target);
                        if (typeof val === "function" && val !== forwarder) realDefine = val as DefineFn;
                    } catch {
                        // ignore accessor errors during extraction
                    }
                }
                return window as unknown as T;
            }
            return originalDefineProperty.call(Object, target as object, prop, descriptor) as T;
        };
    } catch (err) {
        log.warn("registry", "could not trap Object.defineProperty", err);
    }

    installed = true;
}

/** Best-effort `require(name)`. Returns undefined instead of throwing. */
export function requireModule<T = unknown>(name: string): T | undefined {
    const req = (window as unknown as { require?: (n: string) => unknown }).require;
    if (typeof req !== "function") return undefined;
    try {
        return (req(name) ?? undefined) as T | undefined;
    } catch (err) {
        log.debug("registry.require", name, err);
        return undefined;
    }
}

export function getRecord(name: string): ModuleRecord | undefined {
    return records.get(name);
}

export function allRecords(): IterableIterator<ModuleRecord> {
    return records.values();
}

export function moduleCount(): number {
    return seen;
}

export function isInstalled(): boolean {
    return installed;
}

export function onDefine(listener: (record: ModuleRecord) => void): () => void {
    defineListeners.add(listener);
    return () => defineListeners.delete(listener);
}

export function addTransform(owner: string, transform: FactoryTransform): () => void {
    const entry = { owner, transform };
    transforms.push(entry);
    return () => {
        const i = transforms.indexOf(entry);
        if (i >= 0) transforms.splice(i, 1);
    };
}

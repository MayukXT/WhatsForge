/**
 * The object handed to a plugin's `start()`.
 *
 * Everything here that creates something also records how to undo it. When the
 * user switches a plugin off, core runs the undo list in reverse and the page is
 * back where it started — no leftover hook, no orphan stylesheet, no observer
 * still firing on every DOM mutation for a plugin that is no longer running.
 *
 * That matters more than it sounds. A mod that needs a reload to turn something
 * off is a mod people leave switched on, and a MutationObserver that outlives
 * its plugin is a performance bug nobody can find.
 */
import { unhookAll, wrap } from "../hooks/engine";
import { log } from "../log";
import { resolve } from "../modules/find";
import { messageId, onMessage } from "../modules/messages";
import { onModule } from "../modules/registry";
import { settingsStore } from "../state/settings";
import { inScope } from "./scope";
import type { FeatureStatus, PluginContext, PluginDef, SettingsSchema, SettingsValues } from "./types";

export interface Live {
    readonly ctx: PluginContext;
    readonly missingModules: ReadonlySet<string>;
    readonly features: ReadonlyMap<string, FeatureStatus>;
    /** Runs every undo in reverse, then removes the plugin's hooks. Idempotent. */
    teardown(): void;
}

/**
 * A live view of one plugin's options: current value if the user has set it,
 * schema default otherwise.
 *
 * A plain snapshot object would go stale the moment a sub-option changed, and
 * then a running plugin would keep acting on the old value until it was toggled
 * off and on again — which is exactly the reload-to-apply behaviour this API
 * exists to avoid.
 */
function settingsView(id: string, schema: SettingsSchema | undefined): SettingsValues {
    const keys = () => Object.keys(schema ?? {});
    const read = (key: string): unknown => {
        const stored = settingsStore.getPluginOptions(id);
        if (Object.hasOwn(stored, key)) return stored[key];
        return schema?.[key]?.default;
    };

    return new Proxy(
        {},
        {
            get: (_t, prop) => (typeof prop === "string" ? read(prop) : undefined),
            has: (_t, prop) => typeof prop === "string" && keys().includes(prop),
            ownKeys: () => keys(),
            set: (_t, prop) => {
                log.error(
                    "plugin",
                    `${id} tried to assign settings.${String(prop)} — settings are read-only here`
                );
                return false;
            },
            // Same invariant trap as modules/find.ts: the proxy target is an empty
            // object, so every descriptor has to come back configurable or
            // Object.keys() throws.
            getOwnPropertyDescriptor: (_t, prop) =>
                typeof prop === "string" && keys().includes(prop)
                    ? { value: read(prop), enumerable: true, configurable: true, writable: false }
                    : undefined
        }
    );
}

export function createContext(def: PluginDef): Live {
    const undo: Array<() => void> = [];
    const settings = settingsView(def.id, def.settings);
    const missingModules = new Set<string>();
    const features = new Map<string, FeatureStatus>();
    let refreshQueued = false;
    let intervalCount = 0;
    let torn = false;
    const timeouts = new Set<ReturnType<typeof setTimeout>>();

    /**
     * Core starts at document_start, where the document may exist before its
     * head or body does.  Anything that needs one of those nodes can wait here
     * without making every plugin reinvent the same boot-time race handling.
     * The mutation observer is a fast path for the parser inserting the node;
     * DOMContentLoaded is the final fallback for hosts that do not expose one.
     */
    const waitForDom = (attempt: () => boolean): (() => void) => {
        let stopped = false;
        let observer: MutationObserver | undefined;
        let readyListener: (() => void) | undefined;

        const stop = () => {
            if (stopped) return;
            stopped = true;
            if (readyListener) {
                document.removeEventListener("DOMContentLoaded", readyListener);
                readyListener = undefined;
            }
            observer?.disconnect();
            observer = undefined;
        };

        const tryNow = () => {
            if (stopped || torn) return;
            if (attempt()) stop();
        };

        tryNow();
        if (stopped || torn) return stop;

        readyListener = tryNow;
        document.addEventListener("DOMContentLoaded", readyListener, { once: true });
        if (typeof MutationObserver !== "undefined") {
            try {
                observer = new MutationObserver(tryNow);
                observer.observe(document, { childList: true, subtree: true });
            } catch (err) {
                // The event fallback remains useful even when a host has an
                // unusual document implementation or blocks observation.
                observer = undefined;
                log.warn("plugin", `${def.id} could not watch document readiness`, err);
            }
        }
        return stop;
    };

    const scoped =
        (level: "debug" | "info" | "warn" | "error") =>
        (message: string, ...rest: unknown[]) =>
            log[level](`plugin:${def.id}`, message, ...rest);

    const ctx: PluginContext = {
        id: def.id,
        settings,
        log: { debug: scoped("debug"), info: scoped("info"), warn: scoped("warn"), error: scoped("error") },

        reportFeature(name, state, detail) {
            if (torn) return;
            const previous = features.get(name);
            if (previous?.state === state && previous.detail === detail) return;
            features.set(name, { name, state, detail });
            if (!refreshQueued) {
                refreshQueued = true;
                queueMicrotask(() => {
                    refreshQueued = false;
                    if (!torn) settingsStore.refresh();
                });
            }
        },

        wrap(target, key, wrapper, label) {
            if (torn) return false;
            // The handle is not returned: hooks come off with the plugin, and a
            // plugin holding its own handles is a plugin that can lose one.
            return wrap(def.id, target, key, wrapper, label ?? key).active;
        },

        module(name) {
            if (torn) return undefined;
            const found = resolve({ byName: name });
            if (!found.exports) missingModules.add(name);
            else missingModules.delete(name);
            if (!found.exports)
                ctx.log.debug(`${name} did not resolve — ${found.reason ?? "unknown reason"}`);
            return found.exports;
        },

        alias(name) {
            if (torn) return undefined;
            const found = resolve({ alias: name });
            if (!found.exports) missingModules.add(name);
            else missingModules.delete(name);
            if (!found.exports)
                ctx.log.debug(`alias ${name} did not resolve — ${found.reason ?? "unknown reason"}`);
            return found.exports;
        },

        onModule(name, handler) {
            if (torn) return;
            const off = onModule(name, exports => {
                if (torn) return;
                missingModules.delete(name);
                handler(exports);
            });
            undo.push(off);
        },

        onMessage(event, handler) {
            if (torn) return;
            // The badge is derived from `permissions`, so the permission has to
            // actually gate something or the derivation is a decoration.
            if (!def.permissions.includes("messages:read")) {
                ctx.log.error(`onMessage("${event}") needs the messages:read permission — ignored`);
                return;
            }
            const deliver = (msg: Record<string, unknown>) => {
                if (!torn) handler(msg);
            };
            const off = onMessage(event, deliver);
            if (off) {
                undo.push(off);
                return;
            }
            // Plugins that start at document_start before WAWebMsgCollection runs
            // subscribe as soon as the collection factory executes.
            let detach: (() => void) | undefined;
            const stopWaiting = onModule("WAWebMsgCollection", exports => {
                if (torn || detach) return;
                detach = onMessage(event, deliver, exports);
            });
            undo.push(() => {
                stopWaiting();
                detach?.();
                detach = undefined;
            });
        },

        messageId,

        style(css) {
            if (torn || typeof document === "undefined") return () => undefined;

            let current = css;
            let el: HTMLStyleElement | undefined;
            let cancelWait: () => void = () => undefined;

            const ensure = (): boolean => {
                if (torn) return true;
                const parent = document.head ?? document.documentElement;
                if (!parent) return false;

                // WhatsApp can replace a document fragment during startup.  A
                // rewrite also repairs a style node removed by that transition.
                if (!el || el.isConnected === false) {
                    const next = document.createElement("style");
                    next.dataset.whatsforgePlugin = def.id;
                    try {
                        parent.append(next);
                    } catch (err) {
                        log.warn("plugin", `${def.id} could not attach its stylesheet`, err);
                        return false;
                    }
                    el = next;
                }
                try {
                    el.textContent = current;
                } catch (err) {
                    log.warn("plugin", `${def.id} could not update its stylesheet`, err);
                    return false;
                }
                return true;
            };

            let waiting = false;
            const mount = () => {
                if (ensure()) {
                    cancelWait();
                    cancelWait = () => undefined;
                    waiting = false;
                } else if (!waiting) {
                    waiting = true;
                    cancelWait = waitForDom(() => {
                        const mounted = ensure();
                        if (mounted) waiting = false;
                        return mounted;
                    });
                }
            };

            mount();
            undo.push(() => {
                cancelWait();
                cancelWait = () => undefined;
                waiting = false;
                el?.remove();
                el = undefined;
            });
            return next => {
                current = next;
                mount();
            };
        },

        bodyClass(name) {
            if (torn || typeof document === "undefined") return;

            let applied = false;
            let appliedBody: HTMLElement | undefined;
            let waiting = false;
            let cancelWait: () => void = () => undefined;
            const apply = (): boolean => {
                if (torn) return true;
                const body = document.body;
                if (!body) return false;
                try {
                    body.classList.add(name);
                } catch (err) {
                    ctx.log.warn(`could not add body class ${name}`, err);
                    return false;
                }
                applied = true;
                appliedBody = body;
                return true;
            };
            const ensure = () => {
                if (apply()) {
                    cancelWait();
                    cancelWait = () => undefined;
                    waiting = false;
                } else if (!waiting) {
                    waiting = true;
                    cancelWait = waitForDom(() => {
                        const ready = apply();
                        if (ready) waiting = false;
                        return ready;
                    });
                }
            };

            ensure();
            undo.push(() => {
                cancelWait();
                cancelWait = () => undefined;
                waiting = false;
                if (applied) appliedBody?.classList.remove(name);
                applied = false;
                appliedBody = undefined;
            });
        },

        listen(target, type, handler, options) {
            if (torn) return;
            if (!target || typeof target.addEventListener !== "function") {
                ctx.log.warn(`could not listen for ${String(type)} — target is unavailable`);
                return;
            }
            const safeHandler = (event: Event) => {
                if (torn) return;
                try {
                    handler(event);
                } catch (err) {
                    ctx.log.error(`listener for ${String(type)} failed`, err);
                }
            };
            try {
                target.addEventListener(type as string, safeHandler, options);
            } catch (err) {
                ctx.log.warn(`could not listen for ${String(type)}`, err);
                return;
            }
            undo.push(() => target.removeEventListener(type as string, safeHandler, options));
        },

        observe(target, init, callback) {
            if (torn) return;
            if (typeof MutationObserver === "undefined") {
                ctx.log.warn("MutationObserver is unavailable — observation is disabled");
                return;
            }

            let observer: MutationObserver | undefined;
            const safeCallback: MutationCallback = (records, source) => {
                if (torn) return;
                try {
                    callback(records, source);
                } catch (err) {
                    ctx.log.error("mutation observer callback failed", err);
                }
            };
            const attach = (candidate: Node | null): boolean => {
                if (!candidate) return false;
                try {
                    observer = new MutationObserver(safeCallback);
                    observer.observe(candidate, init);
                } catch (err) {
                    observer?.disconnect();
                    observer = undefined;
                    ctx.log.warn("could not observe the requested node", err);
                }
                return true;
            };

            // A few plugins intentionally observe body.  At document_start,
            // document.body can still be null; attach as soon as it appears.
            let cancelWait: () => void = () => undefined;
            const candidate = target as Node | null;
            if (candidate) {
                attach(candidate);
            } else {
                cancelWait = waitForDom(() => {
                    const attached = attach(document.body);
                    return attached;
                });
            }

            undo.push(() => {
                cancelWait();
                cancelWait = () => undefined;
                observer?.disconnect();
                observer = undefined;
            });
        },

        interval(fn, ms) {
            if (torn) return;
            const feature = `Background check ${++intervalCount}`;
            let failures = 0;
            let retryAfter = 0;
            const tick = () => {
                if (
                    torn ||
                    (typeof document !== "undefined" && document.visibilityState === "hidden") ||
                    Date.now() < retryAfter
                ) {
                    return;
                }
                try {
                    fn();
                    if (failures) {
                        features.delete(feature);
                        settingsStore.refresh();
                    }
                    failures = 0;
                } catch (err) {
                    // Timer exceptions otherwise escape into the host event
                    // loop, where one stale WhatsApp node can destabilize the
                    // whole page instead of only disabling one plugin action.
                    ctx.log.error("interval callback failed", err);
                    failures += 1;
                    ctx.reportFeature(
                        feature,
                        "degraded",
                        "A background action failed; retrying automatically."
                    );
                    if (failures >= 3)
                        retryAfter = Date.now() + Math.min(30_000, ms * 2 ** Math.min(failures, 8));
                }
            };
            const id = setInterval(tick, ms);
            undo.push(() => clearInterval(id));
        },

        timeout(fn, ms) {
            if (torn) return;
            const timer = setTimeout(() => {
                timeouts.delete(timer);
                if (torn) return;
                try {
                    fn();
                } catch (error) {
                    ctx.log.error("timeout callback failed", error);
                }
            }, ms);
            timeouts.add(timer);
        },

        dispose(fn) {
            if (torn) fn();
            else undo.push(fn);
        },

        inScope(subject) {
            return inScope(subject, settings);
        }
    };

    return {
        ctx,
        missingModules,
        features,
        teardown() {
            if (torn) return;
            torn = true;
            for (const timer of timeouts) clearTimeout(timer);
            timeouts.clear();
            features.clear();
            // Reverse order: later work may depend on earlier work still existing.
            for (const fn of undo.reverse()) {
                try {
                    fn();
                } catch (err) {
                    log.error("plugin", `${def.id} failed to clean up`, err);
                }
            }
            undo.length = 0;
            unhookAll(def.id);
        }
    };
}

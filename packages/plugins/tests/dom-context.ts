import type { PluginContext, PluginDef } from "@whatsforge/core";
import { vi } from "vitest";

/** Real DOM/events; host models and interval ticks stay deterministic. */
export function domContext(plugin: PluginDef, options: Record<string, unknown> = {}) {
    const cleanup: Array<() => void> = [];
    const scans: Array<() => void> = [];
    const settings = Object.fromEntries(
        Object.entries(plugin.settings ?? {}).map(([key, option]) => [key, option.default])
    );
    Object.assign(settings, options);
    let observerCallbacks = 0;
    const ctx = {
        settings,
        alias: (name: string) =>
            name === "messages"
                ? { MsgCollection: { get: () => ({ from: "person@c.us" }) } }
                : name === "chats"
                  ? { ChatCollection: { getActive: () => ({ id: "active@g.us", isGroup: true }) } }
                  : undefined,
        module: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
        dispose: (fn: () => void) => cleanup.push(fn),
        interval: (fn: () => void) => scans.push(fn),
        onMessage: () => undefined,
        messageId: (message: { id: string }) => message.id,
        inScope: () => true,
        reportFeature: vi.fn(),
        timeout: (fn: () => void, ms: number) => {
            const timer = setTimeout(fn, ms);
            cleanup.push(() => clearTimeout(timer));
        },
        wrap: (target: Record<string, any>, key: string, wrapper: (...args: any[]) => any) => {
            const original = target[key];
            target[key] = function (this: unknown, ...args: unknown[]) {
                return wrapper(original.bind(this), ...args);
            };
            cleanup.push(() => {
                target[key] = original;
            });
        },
        style: (css: string) => {
            const style = document.createElement("style");
            style.textContent = css;
            document.head.append(style);
            cleanup.push(() => style.remove());
            return (next: string) => {
                style.textContent = next;
            };
        },
        listen: (
            target: EventTarget,
            type: string,
            listener: EventListener,
            opts?: AddEventListenerOptions
        ) => {
            target.addEventListener(type, listener, opts);
            cleanup.push(() => target.removeEventListener(type, listener, opts));
        },
        observe: (target: Node, opts: MutationObserverInit, callback: MutationCallback) => {
            const observer = new MutationObserver((records, current) => {
                observerCallbacks++;
                // A failing feedback-loop regression must fail rather than hang the suite.
                if (observerCallbacks >= 40) return current.disconnect();
                callback(records, current);
            });
            observer.observe(target, opts);
            cleanup.push(() => observer.disconnect());
        }
    } as unknown as PluginContext;
    return {
        ctx,
        start: () => plugin.start?.(ctx),
        scan: () => {
            for (const scan of scans) scan();
        },
        stop: () => {
            plugin.stop?.(ctx);
            for (const fn of cleanup.splice(0).reverse()) fn();
        },
        scans,
        observerCount: () => observerCallbacks
    };
}

export function visibleLayout() {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 800,
        bottom: 700,
        width: 800,
        height: 700,
        toJSON() {
            return undefined;
        }
    }));
    vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(160);
}

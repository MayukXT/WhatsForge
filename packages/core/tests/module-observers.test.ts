import { afterEach, beforeEach, expect, it, vi } from "vitest";

const defineProperty = Object.defineProperty;
beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("window", {});
});
afterEach(() => {
    Object.defineProperty = defineProperty;
    vi.unstubAllGlobals();
});

async function runtime() {
    const registry = await import("../src/modules/registry");
    const factories = new Map<string, (...args: any[]) => unknown>();
    const exports = new Map<string, unknown>();
    const require = vi.fn((name: string) => {
        if (exports.has(name)) return exports.get(name);
        const module = { exports: {} };
        exports.set(name, module.exports);
        factories.get(name)?.(window, require, require, require, undefined, module, module.exports);
        exports.set(name, module.exports);
        return module.exports;
    });
    registry.install();
    const host = window as any;
    host.require = require;
    host.__d = (name: string, _deps: unknown, factory: (...args: any[]) => unknown) => {
        factories.set(name, factory);
    };
    return { registry, factories, exports, require, define: host.__d as (...args: any[]) => unknown };
}

it("waits for native execution, preserves arity/source and binds before imports resume", async () => {
    const r = await runtime();
    const listener = vi.fn(exports => {
        exports.action = () => "plugin";
    });
    r.registry.onModule("Later", listener);
    expect(r.require).not.toHaveBeenCalled();
    const factory = (_a: unknown, _b: unknown, _c: unknown, _d: unknown, _e: unknown, module: any) => {
        module.exports = { action: () => "native" };
    };
    r.define("Later", [], factory);
    expect(listener).not.toHaveBeenCalled();
    expect(r.factories.get("Later")?.length).toBe(factory.length);
    expect(r.registry.getRecord("Later")?.source).toBe(String(factory));
    expect((r.require("Later") as any).action()).toBe("plugin");
    expect(listener).toHaveBeenCalledTimes(1);
});

it("leaves unrelated factories untouched and ignores unsubscribed queued execution", async () => {
    const r = await runtime();
    const listener = vi.fn();
    const off = r.registry.onModule("Watched", listener);
    const factory = () => undefined;
    r.define("Other", [], factory);
    r.define("Watched", [], factory);
    expect(r.factories.get("Other")).toBe(factory);
    off();
    r.require("Watched");
    expect(listener).not.toHaveBeenCalled();
});

it("isolates listener failures and preserves host factory exceptions", async () => {
    const r = await runtime();
    const good = vi.fn();
    r.registry.onModule("Ready", () => {
        throw Error("plugin failure");
    });
    r.registry.onModule("Ready", good);
    r.define("Ready", [], () => undefined);
    expect(() => r.require("Ready")).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
    const hostError = Error("native failure");
    r.registry.onModule("Broken", good);
    r.define("Broken", [], () => {
        throw hostError;
    });
    expect(() => r.require("Broken")).toThrow(hostError);
    expect(good).toHaveBeenCalledTimes(1);
});

it("delivers a registered module to late subscribers once per exports object", async () => {
    const r = await runtime();
    r.define("Ready", [], () => undefined);
    const first = vi.fn();
    const second = vi.fn();
    r.registry.onModule("Ready", first);
    r.registry.onModule("Ready", second);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
});

it("defers a subscription created during definition until declared dependencies are registered", async () => {
    const r = await runtime();
    const listener = vi.fn();
    r.registry.onDefine(record => {
        if (record.name === "Dependent") r.registry.onModule(record.name, listener);
    });
    r.define("Dependent", ["Dependency"], () => undefined);
    await Promise.resolve();
    expect(r.require).not.toHaveBeenCalled();
    r.define("Dependency", [], () => undefined);
    expect(r.require).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(1);
});

it("owns module subscriptions and refuses new work after context teardown", async () => {
    const r = await runtime();
    const { createContext } = await import("../src/plugins/context");
    const live = createContext({
        id: "observe-test",
        name: "Test",
        description: "Test",
        authors: [],
        version: "1",
        category: "utility",
        permissions: []
    });
    const listener = vi.fn();
    live.ctx.onModule("Later", listener);
    r.define("Later", [], () => undefined);
    live.teardown();
    live.ctx.onModule("Later", listener);
    const target = { action: () => "native" };
    const native = target.action;
    expect(live.ctx.wrap(target, "action", () => "late plugin")).toBe(false);
    expect(target.action).toBe(native);
    expect(live.ctx.module("Later")).toBeUndefined();
    r.require("Later");
    expect(listener).not.toHaveBeenCalled();
});

it("uses Haste readiness for bootstrap and cr dependencies absent from the factory map", async () => {
    const r = await runtime();
    r.define("Ready", ["cr:6640", "IntlViewerContext"], () => undefined);
    let deliver: ((exports: unknown) => void) | undefined;
    (window as any).requireLazy = vi.fn((_names, callback) => {
        deliver = callback;
    });
    const listener = vi.fn();
    const off = r.registry.onModule("Ready", listener);
    expect((window as any).requireLazy).toHaveBeenCalledWith(["Ready"], expect.any(Function));
    expect(r.require).not.toHaveBeenCalled();
    const exports = { action: () => "native" };
    deliver?.(exports);
    expect(listener).toHaveBeenCalledExactlyOnceWith(exports);
    off();
    deliver?.({ action: () => "late" });
    expect(listener).toHaveBeenCalledTimes(1);
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("virtual:whatsforge-plugins", () => ({ default: [] }));

const defineProperty = Object.defineProperty;

beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
});

afterEach(() => {
    Object.defineProperty = defineProperty;
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("document-start registry", () => {
    it("does not require guessed modules before the first definition", async () => {
        const { install } = await import("../src/modules/registry");
        const { resolve } = await import("../src/modules/find");
        const require = vi.fn();
        Object.assign(window, { require });
        install();
        expect(resolve({ byName: "NotDefinedYet" }).exports).toBeUndefined();
        expect(require).not.toHaveBeenCalled();
    });

    it("preserves the host receiver and notifies after the module is registered", async () => {
        const registry = await import("../src/modules/registry");
        const host = window as unknown as { __d: (...args: unknown[]) => unknown };
        registry.install();
        let ready = false;
        let receiver: unknown;
        host.__d = function () {
            receiver = this;
            ready = true;
            return 42;
        };
        let observedReady = false;
        registry.onDefine(() => {
            observedReady = ready;
        });
        expect(host.__d("Example", [], () => undefined)).toBe(42);
        expect(observedReady).toBe(true);
        expect(receiver).toBe(host);
    });

    it("survives a host redeclaring the current __d value", async () => {
        const registry = await import("../src/modules/registry");
        const original = vi.fn();
        Object.assign(window, { __d: original });
        registry.install();
        const host = window as unknown as { __d: (...args: unknown[]) => unknown };
        Object.defineProperty(host, "__d", { value: host.__d, configurable: true });
        expect(() => host.__d("Example", [], () => undefined)).not.toThrow();
        expect(original).toHaveBeenCalledTimes(1);
    });
});

describe("plugin feature health and owned timers", () => {
    it("backs off repeated failures and clears degraded status after recovery", async () => {
        const { createContext } = await import("../src/plugins/context");
        const live = createContext({
            id: "health-test",
            name: "Test",
            description: "Test",
            authors: [],
            version: "1",
            category: "utility",
            permissions: []
        });
        const callback = vi.fn(() => {
            throw Error("synthetic failure");
        });
        live.ctx.interval(callback, 100);
        vi.advanceTimersByTime(300);
        expect(callback).toHaveBeenCalledTimes(3);
        expect(live.features.get("Background check 1")?.state).toBe("degraded");
        vi.advanceTimersByTime(700);
        expect(callback).toHaveBeenCalledTimes(3);
        callback.mockImplementation(() => undefined as never);
        vi.advanceTimersByTime(100);
        expect(callback).toHaveBeenCalledTimes(4);
        expect(live.features.has("Background check 1")).toBe(false);
        live.teardown();
        vi.advanceTimersByTime(1000);
        expect(callback).toHaveBeenCalledTimes(4);
    });
    it("cancels one-shot work and rejects late feature reports after teardown", async () => {
        const { createContext } = await import("../src/plugins/context");
        const live = createContext({
            id: "timer-test",
            name: "Test",
            description: "Test",
            authors: [],
            version: "1",
            category: "utility",
            permissions: []
        });
        const callback = vi.fn();
        live.ctx.reportFeature("Surface", "waiting", "Awaiting host");
        live.ctx.timeout(callback, 100);
        live.teardown();
        vi.advanceTimersByTime(1000);
        live.ctx.reportFeature("Late", "ready", "Should be ignored");
        expect(callback).not.toHaveBeenCalled();
        expect(live.features.has("Late")).toBe(false);
    });
});

async function pluginRuntime() {
    const registry = await import("../src/modules/registry");
    const plugins = await import("../src/plugins");
    const { settingsStore } = await import("../src/state/settings");
    registry.install();
    const exports = new Map<string, unknown>();
    Object.assign(window, {
        __d: (name: string) => exports.set(name, { ready: true }),
        require: (name: string) => exports.get(name)
    });
    return { plugins, settingsStore };
}

const definition = {
    id: "startup-fixture",
    name: "Startup fixture",
    description: "Synthetic lifecycle fixture",
    authors: ["test"],
    version: "1.0.0",
    category: "utility" as const,
    permissions: []
};

describe("saved plugin lifecycle", () => {
    it("retries an inactive plugin when its incompatible option changes", async () => {
        const { plugins, settingsStore } = await pluginRuntime();
        const start = vi.fn();
        plugins.register({
            ...definition,
            settings: { unsupported: { type: "boolean", label: "Unsupported feature", default: true } },
            compatibility: ctx => (ctx.settings.unsupported === true ? "unsupported option" : true),
            start
        });
        settingsStore.setPluginEnabled(definition.id, true);
        plugins.initPlugins();
        expect(start).not.toHaveBeenCalled();
        settingsStore.setPluginOptions(definition.id, { unsupported: false });
        expect(start).toHaveBeenCalledTimes(1);
    });

    it("ignores invalid imported enable flags and appearance values", async () => {
        const { settingsStore } = await pluginRuntime();
        settingsStore.importJson(
            JSON.stringify({
                general: { enabled: "false" },
                plugins: { broken: { enabled: "true", options: [] }, invalid: null },
                themes: { accentColor: 5, customCss: {}, bubbleRadius: -200 }
            })
        );
        expect(settingsStore.getGeneral().enabled).toBe(true);
        expect(settingsStore.pluginChoice("broken")).toBeUndefined();
        expect(settingsStore.getPluginOptions("broken")).toEqual({});
        expect(settingsStore.getThemes().customCss).toBe("");
        expect(settingsStore.getThemes().bubbleRadius).toBe(0);
    });

    it("does not restart a waiting plugin after the user disables it", async () => {
        const { plugins, settingsStore } = await pluginRuntime();
        const start = vi.fn();
        plugins.register({
            ...definition,
            compatibility: ctx => (ctx.module("Later") ? true : "waiting"),
            start
        });
        settingsStore.setPluginEnabled(definition.id, true);
        plugins.initPlugins();
        (window as any).__d("Later", [], () => undefined);
        plugins.toggle(definition.id, false);
        await vi.runOnlyPendingTimersAsync();
        expect(start).not.toHaveBeenCalled();
    });

    it("starts a saved plugin when its delayed host module arrives", async () => {
        const { plugins, settingsStore } = await pluginRuntime();
        const start = vi.fn();
        plugins.register({
            ...definition,
            compatibility: ctx => (ctx.module("Later") ? true : "waiting for Later"),
            start
        });
        settingsStore.setPluginEnabled(definition.id, true);
        plugins.initPlugins();
        expect(start).not.toHaveBeenCalled();
        (window as any).__d("Later", [], () => undefined);
        await vi.runOnlyPendingTimersAsync();
        expect(start).toHaveBeenCalledTimes(1);
        expect(plugins.failureOf(definition.id)).toBeUndefined();
    });

    it("keeps plugins off when toggled with the master switch disabled", async () => {
        const { plugins, settingsStore } = await pluginRuntime();
        const start = vi.fn();
        plugins.register({ ...definition, start });
        plugins.initPlugins();
        settingsStore.updateGeneral({ enabled: false });
        plugins.toggle(definition.id, true);
        expect(start).not.toHaveBeenCalled();
        settingsStore.updateGeneral({ enabled: true });
        expect(start).toHaveBeenCalledTimes(1);
    });

    it("applies imported plugin choices and resets running hooks immediately", async () => {
        const { plugins, settingsStore } = await pluginRuntime();
        const start = vi.fn();
        const stop = vi.fn();
        plugins.register({ ...definition, start, stop });
        plugins.initPlugins();
        settingsStore.importJson(JSON.stringify({ plugins: { [definition.id]: { enabled: true } } }));
        expect(start).toHaveBeenCalledTimes(1);
        settingsStore.reset();
        expect(stop).toHaveBeenCalledTimes(1);
        expect(plugins.isRunning(definition.id)).toBe(false);
    });

    it("does not enable an untouched plugin when saving one of its options", async () => {
        const { plugins, settingsStore } = await pluginRuntime();
        plugins.register(definition);
        settingsStore.setPluginOptions(definition.id, { option: true });
        expect(plugins.isEnabled(definition.id)).toBe(false);
    });

    it("re-applies imported options for a plugin that is already running", async () => {
        const { plugins, settingsStore } = await pluginRuntime();
        const changed = vi.fn();
        plugins.register({
            ...definition,
            settings: { option: { type: "boolean", label: "Option", default: false } },
            settingsChanged: changed
        });
        plugins.initPlugins();
        plugins.toggle(definition.id, true);
        settingsStore.importJson(
            JSON.stringify({ plugins: { [definition.id]: { enabled: true, options: { option: true } } } })
        );
        expect(changed).toHaveBeenCalledTimes(1);
    });
});

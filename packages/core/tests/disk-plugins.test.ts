import { afterEach, describe, expect, it, vi } from "vitest";

const originalDefineProperty = Object.defineProperty;

afterEach(() => {
    Object.defineProperty = originalDefineProperty;
    vi.unstubAllGlobals();
    vi.resetModules();
    delete (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.disk_plugins")];
    delete (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.disk_plugins_factories")];
    delete (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.disk_plugins_managed")];
    delete (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.disk_plugins.sync")];
    delete (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.host_state")];
    delete (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.host_state.updated")];
});

describe("disk-backed plugin loader", () => {
    it("loads builtin and custom plugins, hot-reloads hashes, removes deleted folders, and isolates errors", async () => {
        const storage = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => storage.set(k, v),
            removeItem: (k: string) => storage.delete(k)
        });
        vi.stubGlobal("window", {
            localStorage: globalThis.localStorage,
            __d: () => undefined
        });

        const { all, get, getDiskPluginErrors, initDiskPlugins, resetDiskPluginState, syncDiskPlugins } =
            await import("../src/plugins");

        resetDiskPluginState();
        const synced = vi.fn();
        initDiskPlugins(synced);

        const validBuiltin = `
            const { definePlugin } = require("@whatsforge/core");
            module.exports = definePlugin({
                id: "builtin-sample",
                name: "Builtin Sample",
                description: "Built-in plugin loaded from disk",
                authors: ["WhatsForge"],
                version: "1.0.0",
                category: "utility",
                permissions: ["ui"]
            });
        `;
        const validCustom = `
            const { definePlugin } = require("@whatsforge/core");
            module.exports = {
                default: definePlugin({
                    id: "custom-sample",
                    name: "Custom Sample",
                    description: "Custom user plugin",
                    authors: ["User"],
                    version: "1.0.0",
                    category: "productivity",
                    permissions: ["ui"]
                })
            };
        `;
        const syntaxErrorCustom = `this is not valid javascript {{{`;

        syncDiskPlugins([
            {
                folder: "builtin-sample",
                origin: "builtin",
                hash: "h1",
                entry: "index.js",
                code: validBuiltin
            },
            { folder: "custom-sample", origin: "custom", hash: "c1", entry: "index.js", code: validCustom },
            {
                folder: "broken-custom",
                origin: "custom",
                hash: "b1",
                entry: "index.js",
                code: syntaxErrorCustom
            }
        ]);

        expect(synced).toHaveBeenCalledTimes(1);
        expect(get("builtin-sample")?.origin).toBe("builtin");
        expect(get("builtin-sample")?.folder).toBe("builtin-sample");
        expect(get("custom-sample")?.origin).toBe("custom");
        expect(get("custom-sample")?.folder).toBe("custom-sample");
        expect(getDiskPluginErrors()).toEqual([
            expect.objectContaining({
                folder: "broken-custom",
                origin: "custom"
            })
        ]);

        // Hot-reload custom plugin when hash changes & delete builtin-sample (user deleted its folder)
        const updatedCustom = `
            const { definePlugin } = require("@whatsforge/core");
            module.exports = definePlugin({
                id: "custom-sample",
                name: "Custom Sample v2",
                description: "Updated custom user plugin",
                authors: ["User"],
                version: "2.0.0",
                category: "productivity",
                permissions: ["ui"]
            });
        `;
        syncDiskPlugins([
            { folder: "custom-sample", origin: "custom", hash: "c2", entry: "index.js", code: updatedCustom }
        ]);

        expect(get("builtin-sample")).toBeUndefined();
        expect(get("custom-sample")?.def.name).toBe("Custom Sample v2");
        expect(get("custom-sample")?.def.version).toBe("2.0.0");
        expect(all().map(e => e.def.id)).toEqual(["custom-sample"]);
        expect(getDiskPluginErrors()).toEqual([]);

        resetDiskPluginState();
    });

    it("loads CSP-safe registered factories without new Function and rejects invalid custom IDs", async () => {
        const storage = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => storage.set(k, v),
            removeItem: (k: string) => storage.delete(k)
        });
        vi.stubGlobal("window", {
            localStorage: globalThis.localStorage,
            __d: () => undefined
        });

        const { get, getDiskPluginErrors, initDiskPlugins, resetDiskPluginState, syncDiskPlugins } =
            await import("../src/plugins");

        resetDiskPluginState();
        initDiskPlugins(() => undefined);

        const factories: Record<string, unknown> = Object.create(null);
        factories["csp-plugin"] = (_WhatsForge: unknown, definePlugin: (d: unknown) => unknown) => {
            return (_require: unknown, module: { exports: unknown }) => {
                module.exports = definePlugin({
                    id: "csp-plugin",
                    name: "CSP Safe Plugin",
                    description: "Runs without eval",
                    authors: ["WhatsForge"],
                    version: "1.0.0",
                    category: "utility",
                    permissions: ["ui"]
                });
            };
        };
        factories["bad-id-plugin"] = (_WhatsForge: unknown, definePlugin: (d: unknown) => unknown) => {
            return (_require: unknown, module: { exports: unknown }) => {
                module.exports = definePlugin({
                    id: "Bad_Plugin_ID",
                    name: "Bad ID",
                    description: "Should fail ID validation",
                    authors: ["User"],
                    version: "1.0.0",
                    category: "utility",
                    permissions: ["ui"]
                });
            };
        };
        (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.disk_plugins_factories")] =
            factories;

        syncDiskPlugins([
            { folder: "csp-plugin", origin: "builtin", hash: "f1", entry: "index.js" },
            { folder: "bad-id-plugin", origin: "custom", hash: "f2", entry: "index.js" },
            { folder: "syntax-broken", origin: "custom", hash: "f3", entry: "index.js" }
        ]);

        expect(get("csp-plugin")?.def.name).toBe("CSP Safe Plugin");
        expect(get("Bad_Plugin_ID")).toBeUndefined();
        expect(getDiskPluginErrors()).toEqual([
            expect.objectContaining({ folder: "bad-id-plugin" }),
            expect.objectContaining({ folder: "syntax-broken" })
        ]);

        const { getAlerts } = await import("../src/notifications");
        expect(getAlerts().some(alert => alert.id === "custom-plugin-errors")).toBe(true);

        syncDiskPlugins([{ folder: "csp-plugin", origin: "builtin", hash: "f1", entry: "index.js" }]);
        expect(getAlerts().some(alert => alert.id === "custom-plugin-errors")).toBe(false);

        resetDiskPluginState();
    });

    it("restarts an already-enabled plugin when syncDiskPlugins hot-reloads a changed definition", async () => {
        const storage = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => storage.set(k, v),
            removeItem: (k: string) => storage.delete(k)
        });
        vi.stubGlobal("window", {
            localStorage: globalThis.localStorage,
            __d: () => undefined
        });

        const lifecycle: string[] = [];
        const makeFactory =
            (tag: string) =>
            (_api: unknown, definePlugin: (d: unknown) => unknown) =>
            (_r: unknown, m: { exports: unknown }) => {
                m.exports = definePlugin({
                    id: "hot-plugin",
                    name: "Hot Plugin",
                    description: tag,
                    authors: ["WhatsForge"],
                    version: tag === "v1" ? "1.0.0" : "1.0.1",
                    category: "productivity",
                    permissions: ["ui"],
                    enabledByDefault: true,
                    start() {
                        lifecycle.push(`start:${tag}`);
                    },
                    stop() {
                        lifecycle.push(`stop:${tag}`);
                    }
                });
            };
        const g = globalThis as Record<PropertyKey, unknown>;
        g[Symbol.for("whatsforge.disk_plugins_managed")] = true;
        g[Symbol.for("whatsforge.disk_plugins_factories")] = { "hot-plugin": makeFactory("v1") };
        g[Symbol.for("whatsforge.disk_plugins")] = [
            { folder: "hot-plugin", origin: "builtin", hash: "v1", entry: "index.js" }
        ];

        const { initPlugins, isRunning, resetDiskPluginState, syncDiskPlugins } = await import(
            "../src/plugins"
        );
        initPlugins();

        expect(isRunning("hot-plugin")).toBe(true);
        expect(lifecycle).toEqual(["start:v1"]);

        // Push a changed hash while already running: reconcile must start the new definition.
        (g[Symbol.for("whatsforge.disk_plugins_factories")] as Record<string, unknown>)["hot-plugin"] =
            makeFactory("v2");

        syncDiskPlugins([{ folder: "hot-plugin", origin: "builtin", hash: "v2", entry: "index.js" }]);

        expect(isRunning("hot-plugin")).toBe(true);
        expect(lifecycle).toEqual(["start:v1", "stop:v1", "start:v2"]);

        resetDiskPluginState();
    });

    it("restarts running dependents after their dependency hot-reloads", async () => {
        const storage = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => storage.set(k, v),
            removeItem: (k: string) => storage.delete(k)
        });
        vi.stubGlobal("window", {
            localStorage: globalThis.localStorage,
            __d: () => undefined
        });

        const lifecycle: string[] = [];
        const baseFactory =
            (tag: string) =>
            (_api: unknown, definePlugin: (d: unknown) => unknown) =>
            (_r: unknown, m: { exports: unknown }) => {
                m.exports = definePlugin({
                    id: "dep-base",
                    name: "Base",
                    description: tag,
                    authors: ["WhatsForge"],
                    version: "1.0.0",
                    category: "utility",
                    permissions: ["ui"],
                    enabledByDefault: true,
                    start() {
                        lifecycle.push(`base:start:${tag}`);
                    },
                    stop() {
                        lifecycle.push(`base:stop:${tag}`);
                    }
                });
            };
        const childFactory =
            (_api: unknown, definePlugin: (d: unknown) => unknown) =>
            (_r: unknown, m: { exports: unknown }) => {
                m.exports = definePlugin({
                    id: "dep-child",
                    name: "Child",
                    description: "depends on dep-base",
                    authors: ["WhatsForge"],
                    version: "1.0.0",
                    category: "utility",
                    permissions: ["ui"],
                    enabledByDefault: true,
                    dependencies: ["dep-base"],
                    start() {
                        lifecycle.push("child:start");
                    },
                    stop() {
                        lifecycle.push("child:stop");
                    }
                });
            };

        const g = globalThis as Record<PropertyKey, unknown>;
        g[Symbol.for("whatsforge.disk_plugins_managed")] = true;
        g[Symbol.for("whatsforge.disk_plugins_factories")] = {
            "dep-base": baseFactory("v1"),
            "dep-child": childFactory
        };
        g[Symbol.for("whatsforge.disk_plugins")] = [
            { folder: "dep-base", origin: "builtin", hash: "v1", entry: "index.js" },
            { folder: "dep-child", origin: "builtin", hash: "c1", entry: "index.js" }
        ];

        const { initPlugins, isRunning, resetDiskPluginState, syncDiskPlugins } = await import(
            "../src/plugins"
        );
        initPlugins();
        expect(isRunning("dep-base")).toBe(true);
        expect(isRunning("dep-child")).toBe(true);

        (g[Symbol.for("whatsforge.disk_plugins_factories")] as Record<string, unknown>)["dep-base"] =
            baseFactory("v2");
        syncDiskPlugins([
            { folder: "dep-base", origin: "builtin", hash: "v2", entry: "index.js" },
            { folder: "dep-child", origin: "builtin", hash: "c1", entry: "index.js" }
        ]);

        expect(isRunning("dep-base")).toBe(true);
        expect(isRunning("dep-child")).toBe(true);
        expect(lifecycle).toEqual([
            "base:start:v1",
            "child:start",
            "child:stop",
            "base:stop:v1",
            "base:start:v2",
            "child:start"
        ]);
        resetDiskPluginState();
    });
});

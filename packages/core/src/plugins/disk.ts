/**
 * Runtime loader for disk-backed plugins (`%LOCALAPPDATA%\WhatsForge\plugins\`).
 *
 * The Rust loader seeds first-party plugins into the user's plugins folder on
 * install/startup and publishes every discovered folder (built-in and custom)
 * over `whatsforge.disk_plugins`. Core compiles each plugin in isolation so a
 * broken custom plugin reports a clear error without affecting built-in plugins.
 */
import * as coreApi from "../api";
import { log } from "../log";
import { clearAlert, pushAlert } from "../notifications";
import { readHostBinding } from "../state/host-bridge";
import { settingsStore } from "../state/settings";
import { get, type PluginOrigin, register, unregister } from "./manager";
import type { PluginDef } from "./types";

export type DiskPluginFactory = (
    api: typeof coreApi,
    define: typeof coreApi.definePlugin
) => (req: (specifier: string) => unknown, mod: { exports: unknown }, exp: unknown) => unknown;

export interface DiskPluginPayload {
    readonly folder: string;
    readonly origin: PluginOrigin;
    readonly hash: string;
    readonly entry?: string | undefined;
    readonly factory?: DiskPluginFactory | undefined;
    readonly code?: string | undefined;
    readonly error?: string | undefined;
}

export interface DiskPluginError {
    readonly folder: string;
    readonly origin: PluginOrigin;
    readonly message: string;
}

export const DISK_PLUGINS_SYMBOL = Symbol.for("whatsforge.disk_plugins");
export const DISK_PLUGINS_FACTORIES_SYMBOL = Symbol.for("whatsforge.disk_plugins_factories");
export const DISK_PLUGINS_MANAGED_SYMBOL = Symbol.for("whatsforge.disk_plugins_managed");
export const DISK_PLUGINS_SYNC_SYMBOL = Symbol.for("whatsforge.disk_plugins.sync");

const VALID_PLUGIN_ID = /^[a-z0-9][a-z0-9-]*$/;

export const OPEN_PLUGINS_BINDING = "__whatsforge_open_plugins";
export const REFRESH_PLUGINS_BINDING = "__whatsforge_refresh_plugins";

type BridgeFn = (payload: string) => void;

const loadedByFolder = new Map<string, { id: string; hash: string }>();
let diskErrors: DiskPluginError[] = [];
let onSyncCallback: (() => void) | undefined;

export function getOpenPluginsBridge(): BridgeFn | undefined {
    return readHostBinding(OPEN_PLUGINS_BINDING);
}

export function getRefreshPluginsBridge(): BridgeFn | undefined {
    return readHostBinding(REFRESH_PLUGINS_BINDING);
}

export function isDiskPluginsManaged(): boolean {
    return (globalThis as Record<PropertyKey, unknown>)[DISK_PLUGINS_MANAGED_SYMBOL] === true;
}

export function getDiskPluginErrors(): readonly DiskPluginError[] {
    return diskErrors;
}

function isPluginDef(value: unknown): value is PluginDef {
    if (!value || typeof value !== "object") return false;
    const def = value as Partial<PluginDef>;
    return (
        typeof def.id === "string" &&
        def.id.trim().length > 0 &&
        typeof def.name === "string" &&
        def.name.trim().length > 0 &&
        typeof def.description === "string" &&
        Array.isArray(def.authors) &&
        typeof def.version === "string" &&
        typeof def.category === "string" &&
        Array.isArray(def.permissions)
    );
}

function resolveFactory(payload: DiskPluginPayload): DiskPluginFactory | undefined {
    if (typeof payload.factory === "function") return payload.factory;
    const factories = (globalThis as Record<PropertyKey, unknown>)[DISK_PLUGINS_FACTORIES_SYMBOL];
    if (factories && typeof factories === "object") {
        const candidate = (factories as Record<string, unknown>)[payload.folder];
        if (typeof candidate === "function") return candidate as DiskPluginFactory;
    }
    return undefined;
}

function loadDiskPluginCode(payload: DiskPluginPayload): { def?: PluginDef; error?: string } {
    const precompiled = resolveFactory(payload);
    if (!precompiled && !payload.code) {
        return {
            error:
                payload.error ||
                `This custom plugin has a syntax error in ${payload.entry ?? "index.js"} and couldn't be loaded.`
        };
    }
    try {
        const module: { exports: unknown } = { exports: {} };
        const scopedRequire = (specifier: string): unknown => {
            if (specifier === "@whatsforge/core") return coreApi;
            throw new Error(
                `Unsupported import "${specifier}" — plugins may only import from "@whatsforge/core".`
            );
        };
        const sourceUrl = `whatsforge-plugin/${payload.folder}/${payload.entry ?? "index.js"}`;
        const factoryBuilder =
            precompiled ??
            (new Function(
                "WhatsForge",
                "definePlugin",
                `"use strict"; return function(require, module, exports) {\n${payload.code}\n//# sourceURL=${sourceUrl}\n};`
            ) as DiskPluginFactory);

        const factory = factoryBuilder(coreApi, coreApi.definePlugin);
        const returned = factory(scopedRequire, module, module.exports);
        const modExports = module.exports as Record<string, unknown> | undefined;
        const candidate =
            modExports && typeof modExports === "object" && "default" in modExports
                ? modExports.default
                : isPluginDef(modExports)
                  ? modExports
                  : isPluginDef(returned)
                    ? returned
                    : undefined;

        if (!isPluginDef(candidate)) {
            return {
                error: "This plugin didn't return a valid plugin definition (missing required details like id, name, or version)."
            };
        }
        if (!VALID_PLUGIN_ID.test(candidate.id)) {
            return {
                error: "This plugin's ID can only use lowercase letters, numbers, and hyphens (for example: my-plugin)."
            };
        }
        return { def: candidate };
    } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
    }
}

export function syncDiskPlugins(payloads: readonly DiskPluginPayload[], onSynced = onSyncCallback): void {
    const incomingFolders = new Set(payloads.map(item => item.folder));
    for (const [folder, prev] of [...loadedByFolder.entries()]) {
        if (!incomingFolders.has(folder)) {
            unregister(prev.id);
            loadedByFolder.delete(folder);
        }
    }

    const nextErrors: DiskPluginError[] = [];
    for (const item of payloads) {
        const prev = loadedByFolder.get(item.folder);
        if (prev && prev.hash === item.hash && !item.error && get(prev.id)) {
            continue;
        }

        if (prev) {
            unregister(prev.id);
            loadedByFolder.delete(item.folder);
        }

        if (item.error) {
            nextErrors.push({ folder: item.folder, origin: item.origin, message: item.error });
            log.warn("plugins", `${item.folder}: ${item.error}`);
            continue;
        }

        const loaded = loadDiskPluginCode(item);
        if (!loaded.def) {
            const msg = loaded.error ?? "Failed to load plugin";
            nextErrors.push({ folder: item.folder, origin: item.origin, message: msg });
            log.warn("plugins", `${item.folder}: ${msg}`);
            continue;
        }

        const registered = register(loaded.def, { origin: item.origin, folder: item.folder });
        if (!registered) {
            const msg = `Could not register "${loaded.def.id}" (duplicate id or unsupported permission).`;
            nextErrors.push({ folder: item.folder, origin: item.origin, message: msg });
            continue;
        }

        loadedByFolder.set(item.folder, { id: loaded.def.id, hash: item.hash });
    }

    diskErrors = nextErrors;
    if (nextErrors.length > 0) {
        const first = nextErrors[0]!;
        pushAlert({
            id: "custom-plugin-errors",
            severity: "warning",
            title:
                nextErrors.length === 1
                    ? `Plugin "${first.folder}" failed to load`
                    : `${nextErrors.length} plugins failed to load`,
            message: first.message,
            actions: [
                {
                    id: "open-plugins-folder",
                    label: "Open plugins folder",
                    onClick: () => getOpenPluginsBridge()?.("")
                }
            ]
        });
    } else {
        clearAlert("custom-plugin-errors");
    }
    onSynced?.();
    settingsStore.refresh();
}

export function initDiskPlugins(onSynced: () => void): void {
    onSyncCallback = onSynced;
    const g = globalThis as Record<PropertyKey, unknown>;
    g[DISK_PLUGINS_SYNC_SYMBOL] = (payloads: unknown) => {
        if (Array.isArray(payloads)) {
            syncDiskPlugins(payloads as readonly DiskPluginPayload[], onSyncCallback);
        }
    };

    const existing = g[DISK_PLUGINS_SYMBOL];
    if (Array.isArray(existing)) {
        syncDiskPlugins(existing as readonly DiskPluginPayload[], onSyncCallback);
    }
}

/** Test-only helper for resetting in-memory disk loader state across suites. */
export function resetDiskPluginState(): void {
    for (const [, prev] of [...loadedByFolder.entries()]) {
        unregister(prev.id);
    }
    loadedByFolder.clear();
    diskErrors = [];
    onSyncCallback = undefined;
}

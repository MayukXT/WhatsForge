/**
 * WhatsForge Settings and State Management Store.
 *
 * Persistent, reactive configuration engine for plugins, themes, and general mod settings.
 */
import { log } from "../log";
import {
    FOCUS_SESSION_STORAGE_KEY,
    flushHostStateSync,
    HOST_PREFERENCE_KEYS,
    hydrateFromHostState,
    installHostStateUpdateListener,
    notifyHostStateChanged
} from "./host-bridge";
import { type PreferenceBackup, preferenceBackup, preferenceWrites, writePreferences } from "./preferences";
import { RETIRED_PLUGIN_IDS, removeRetiredData } from "./retired";

export interface GeneralSettings {
    /** Master switch for WhatsForge mod platform. */
    enabled: boolean;
    /** Exposes __whatsforge and debugging diagnostics. */
    developerMode: boolean;
    /** Blocks telemetry and error reporting to Meta servers. */
    telemetryBlocker: boolean;
    /** Auto-update preference. */
    autoUpdate: boolean;
    /** Automatically collapse WhatsForge panel and switch to Chats on Escape or nav click. */
    collapseOnNav: boolean;
}

export interface PluginConfig {
    enabled?: boolean;
    options?: Record<string, unknown>;
}

export type PluginSettings = Record<string, PluginConfig>;

export interface ThemeSettings {
    /**
     * A preset id. Not a union: the preset list lives in `ui/theme.ts` next to the
     * colours it applies, and an id that no longer exists falls back to the first
     * preset rather than failing to compile a config the user already has on disk.
     */
    preset: string;
    accentColor: string;
    customCss: string;
    bubbleRadius: number;
    /** A CSS file id discovered in the per-user themes folder, or empty. */
    folderTheme: string;
}

export interface WhatsForgeConfig {
    version: number;
    exportedAt: string;
    general: GeneralSettings;
    plugins: PluginSettings;
    themes: ThemeSettings;
    preferences?: PreferenceBackup;
}

const STORAGE_KEY = "whatsforge.settings";
const BACKUP_STORAGE_KEY = "whatsforge.settings.last-good";
const PLUGIN_ID_MIGRATIONS: Record<string, string> = { "bypass-apc": "bypass-acp" };

/**
 * A fresh tree every call.
 *
 * This used to be a module-level constant, and the setters below write into
 * `state.plugins[id]` in place — so enabling one plugin edited the defaults, and
 * "Reset to defaults" restored whatever the user had last set. Anything handed
 * out from here has to be a copy.
 *
 * Which plugins start enabled is *not* decided here: a plugin declares
 * `enabledByDefault` on its own manifest, so this list cannot drift out of sync
 * with the plugins that actually exist.
 */
export function defaultSettings(): WhatsForgeConfig {
    return {
        version: 1,
        exportedAt: new Date().toISOString(),
        general: {
            enabled: true,
            developerMode: false,
            telemetryBlocker: true,
            autoUpdate: true,
            collapseOnNav: true
        },
        plugins: {},
        themes: {
            preset: "default-dark",
            accentColor: "#25d366",
            // Empty, not a commented-out example. A default that renders as a
            // stylesheet means every user's "custom CSS" box already has content
            // in it, and the export diff never comes out clean.
            customCss: "",
            bubbleRadius: 8,
            folderTheme: ""
        }
    };
}

/** The config is JSON by definition — it is persisted as JSON — so this is exact. */
function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function mergeStoredSettings(data: Partial<WhatsForgeConfig>): WhatsForgeConfig {
    const base = defaultSettings();
    const rawPlugins = data.plugins;
    const rawGeneral = data.general;
    const rawThemes = data.themes;
    const plugins =
        rawPlugins && typeof rawPlugins === "object" && !Array.isArray(rawPlugins) ? rawPlugins : {};
    const general: Partial<GeneralSettings> =
        rawGeneral && typeof rawGeneral === "object" && !Array.isArray(rawGeneral) ? rawGeneral : {};
    const themes: Partial<ThemeSettings> =
        rawThemes && typeof rawThemes === "object" && !Array.isArray(rawThemes) ? rawThemes : {};
    const mergedThemes = { ...base.themes };
    for (const key of ["preset", "accentColor", "customCss", "folderTheme"] as const) {
        if (typeof themes[key] === "string") mergedThemes[key] = themes[key];
    }
    if (typeof themes.bubbleRadius === "number" && Number.isFinite(themes.bubbleRadius)) {
        mergedThemes.bubbleRadius = Math.min(24, Math.max(0, themes.bubbleRadius));
    }
    const mergedGeneral = { ...base.general };
    for (const key of Object.keys(base.general) as Array<keyof GeneralSettings>) {
        if (typeof general[key] === "boolean") mergedGeneral[key] = general[key];
    }
    const mergedPlugins: PluginSettings = {};
    for (const [id, entry] of Object.entries(plugins)) {
        if (RETIRED_PLUGIN_IDS.has(id)) continue;
        const targetId = PLUGIN_ID_MIGRATIONS[id] ?? id;
        if (targetId !== id && Object.hasOwn(plugins, targetId)) continue;
        if (
            !/^[a-z0-9][a-z0-9-]*$/.test(targetId) ||
            !entry ||
            typeof entry !== "object" ||
            Array.isArray(entry)
        )
            continue;
        const config: PluginConfig = {};
        if (typeof entry.enabled === "boolean") config.enabled = entry.enabled;
        if (entry.options && typeof entry.options === "object" && !Array.isArray(entry.options)) {
            config.options = clone(entry.options);
        }
        mergedPlugins[targetId] = config;
    }

    return {
        version: 1,
        exportedAt: typeof data.exportedAt === "string" ? data.exportedAt : base.exportedAt,
        general: mergedGeneral,
        plugins: mergedPlugins,
        themes: mergedThemes
    };
}

function parseStoredSettings(raw: string | null): WhatsForgeConfig | undefined {
    if (!raw) return undefined;
    try {
        const parsed = JSON.parse(raw) as Partial<WhatsForgeConfig>;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
        return mergeStoredSettings(parsed);
    } catch {
        return undefined;
    }
}

type Listener = (config: WhatsForgeConfig) => void;

class SettingsStore {
    private state: WhatsForgeConfig;
    private listeners: Set<Listener> = new Set();
    private activeTab: string = "plugins";
    private isPanelOpen: boolean = false;
    private initialUploadPending: boolean = false;

    constructor() {
        const hydration = hydrateFromHostState();
        this.state = this.load();
        if (hydration.needsInitialUpload) {
            this.initialUploadPending = true;
            queueMicrotask(() => {
                this.flushPendingInitialUpload();
            });
        }
        installHostStateUpdateListener(() => {
            this.state = this.load();
            this.notify();
        });
    }

    public flushPendingInitialUpload(): void {
        if (!this.initialUploadPending) return;
        this.initialUploadPending = false;
        flushHostStateSync(this.state);
    }

    public reloadFromStorage(): void {
        const hydration = hydrateFromHostState();
        this.state = this.load();
        if (hydration.needsInitialUpload) {
            this.initialUploadPending = false;
            flushHostStateSync(this.state);
        } else if (hydration.hydrated) {
            this.initialUploadPending = false;
        }
        this.notify();
    }

    private load(): WhatsForgeConfig {
        const base = defaultSettings();
        try {
            if (typeof window === "undefined" || !window.localStorage) {
                return base;
            }
            try {
                removeRetiredData([STORAGE_KEY, BACKUP_STORAGE_KEY]);
            } catch {
                log.warn("settings", "retired preference cleanup failed; continuing with saved settings");
            }
            const raw = localStorage.getItem(STORAGE_KEY);
            const current = parseStoredSettings(raw);
            if (current) return current;

            // Keep one local, last-known-good snapshot. It covers interrupted
            // writes, malformed imports, and a browser/WebView storage glitch
            // without asking the user to find a file before the panel can open.
            const backup = parseStoredSettings(localStorage.getItem(BACKUP_STORAGE_KEY));
            if (backup) {
                try {
                    localStorage.setItem(STORAGE_KEY, JSON.stringify(backup));
                } catch {
                    // Recovery still succeeds in memory if storage is read-only.
                }
                log.warn("settings", "settings were recovered from the local last-good snapshot");
                return backup;
            }
            return base;
        } catch (err) {
            log.warn("settings", "failed to read settings from localStorage, using defaults", err);
            return base;
        }
    }

    private save(): void {
        this.initialUploadPending = false;
        let wroteLocal = false;
        try {
            if (typeof window !== "undefined" && window.localStorage) {
                const previous = localStorage.getItem(STORAGE_KEY);
                if (parseStoredSettings(previous)) {
                    localStorage.setItem(BACKUP_STORAGE_KEY, previous!);
                }
                const serialized = JSON.stringify(this.state);
                localStorage.setItem(STORAGE_KEY, serialized);
                wroteLocal = true;
                if (!parseStoredSettings(localStorage.getItem(BACKUP_STORAGE_KEY))) {
                    localStorage.setItem(BACKUP_STORAGE_KEY, serialized);
                }
            } else {
                wroteLocal = true;
            }
        } catch (err) {
            log.error("settings", "failed to save settings to localStorage", err);
        }
        if (wroteLocal) notifyHostStateChanged(false, this.state);
        this.notify();
    }

    private notify(): void {
        for (const listener of this.listeners) {
            try {
                listener(this.state);
            } catch (err) {
                log.error("settings", "listener error", err);
            }
        }
    }

    public subscribe(listener: Listener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Re-render subscribers after state that lives outside localStorage changes. */
    public refresh(): void {
        this.notify();
    }

    public get(): WhatsForgeConfig {
        return this.state;
    }

    public getGeneral(): GeneralSettings {
        return this.state.general;
    }

    public updateGeneral(partial: Partial<GeneralSettings>): void {
        this.state.general = { ...this.state.general, ...partial };
        this.save();
    }

    /**
     * `undefined` means "the user has never touched this one", which is not the
     * same as off — the plugin's own `enabledByDefault` decides that, and only
     * the registry knows it.
     */
    public pluginChoice(pluginId: string): boolean | undefined {
        return this.state.plugins[pluginId]?.enabled;
    }

    public isPluginEnabled(pluginId: string, fallback = false): boolean {
        return this.state.plugins[pluginId]?.enabled ?? fallback;
    }

    public setPluginEnabled(pluginId: string, enabled: boolean): void {
        this.state.plugins[pluginId] = {
            ...this.state.plugins[pluginId],
            enabled
        };
        this.save();
    }

    public getPluginOptions(pluginId: string): Record<string, unknown> {
        return this.state.plugins[pluginId]?.options ?? {};
    }

    public setPluginOptions(pluginId: string, options: Record<string, unknown>): void {
        const current = this.state.plugins[pluginId];
        this.state.plugins[pluginId] = {
            ...current,
            options: { ...current?.options, ...options }
        };
        this.save();
    }

    public getThemes(): ThemeSettings {
        return this.state.themes;
    }

    public updateThemes(partial: Partial<ThemeSettings>): void {
        this.state.themes = { ...this.state.themes, ...partial };
        this.save();
    }

    public exportJson(): string {
        const payload: WhatsForgeConfig = {
            ...this.state,
            preferences: preferenceBackup(),
            exportedAt: new Date().toISOString()
        };
        return JSON.stringify(payload, null, 2);
    }

    public importJson(jsonString: string): boolean {
        try {
            const data = JSON.parse(jsonString) as Partial<WhatsForgeConfig>;
            if (!data || typeof data !== "object" || Array.isArray(data)) return false;
            const next = mergeStoredSettings({ ...data, exportedAt: new Date().toISOString() });
            const writes =
                data.preferences === undefined
                    ? new Map<string, string | null>()
                    : preferenceWrites(data.preferences);
            writes.set(STORAGE_KEY, JSON.stringify(next));
            writes.set(BACKUP_STORAGE_KEY, JSON.stringify(this.state));
            writePreferences(writes);
            this.state = next;
            if (typeof window !== "undefined" && typeof window.dispatchEvent === "function")
                window.dispatchEvent(new Event("whatsforge:preferences-changed"));
            notifyHostStateChanged(true, this.state);
            this.notify();
            return true;
        } catch (err) {
            log.error("settings", "invalid JSON import", err);
            return false;
        }
    }

    public reset(): boolean {
        const next = defaultSettings();
        const writes = preferenceWrites({ version: 1, values: {} });
        for (const key of HOST_PREFERENCE_KEYS) writes.set(key, null);
        writes.set(FOCUS_SESSION_STORAGE_KEY, null);
        writes.set(STORAGE_KEY, JSON.stringify(next));
        writes.set(BACKUP_STORAGE_KEY, JSON.stringify(next));
        try {
            writePreferences(writes);
        } catch (error) {
            log.error("settings", "reset failed; existing preferences retained", error);
            return false;
        }
        this.initialUploadPending = false;
        this.state = next;
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function")
            window.dispatchEvent(new Event("whatsforge:preferences-changed"));
        notifyHostStateChanged(true, this.state);
        this.notify();
        return true;
    }

    // UI View State
    public getActiveTab(): string {
        return this.activeTab;
    }

    public setActiveTab(tab: string): void {
        this.activeTab = tab;
        this.notify();
    }

    public isOpen(): boolean {
        return this.isPanelOpen;
    }

    public openPanel(): void {
        this.isPanelOpen = true;
        this.notify();
    }

    public closePanel(): void {
        this.isPanelOpen = false;
        this.notify();
    }

    public togglePanel(): void {
        this.isPanelOpen = !this.isPanelOpen;
        this.notify();
    }
}

export const settingsStore = new SettingsStore();

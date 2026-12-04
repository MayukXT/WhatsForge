/**
 * Bridge between in-page WhatsForge state (localStorage / IndexedDB) and the
 * resident Rust loader's durable disk vault (%LOCALAPPDATA%\WhatsForge\state\).
 *
 * WhatsApp wipes origin localStorage on account logout, and WebView storage can
 * also be reset across updates. Pre-hydrating from `whatsforge.host_state` at
 * document_start and writing through via CDP bindings keeps user settings,
 * enabled plugins, themes, custom sounds, ignored lists, and active Focus Lock
 * durable across every logout and update.
 */

import { PORTABLE_PREFERENCE_KEYS } from "./preferences";

export const HOST_STATE_SYMBOL = Symbol.for("whatsforge.host_state");
export const HOST_STATE_UPDATED_SYMBOL = Symbol.for("whatsforge.host_state.updated");
export const HOST_SOUNDS_SYMBOL = Symbol.for("whatsforge.host_sounds");
export const HOST_SOUNDS_META_SYMBOL = Symbol.for("whatsforge.host_sounds_meta");
export const HOST_SOUNDS_UPDATED_SYMBOL = Symbol.for("whatsforge.host_sounds.updated");
export const HOST_VAULT_READY_SYMBOL = Symbol.for("whatsforge.host_vault_ready");

export const FOCUS_SESSION_STORAGE_KEY = "whatsforge.focus_session";
export const FOCUS_SCHEDULES_STORAGE_KEY = "whatsforge.focus_schedules";
export const GLOBAL_SOUND_STORAGE_KEY = "whatsforge.global_sound";
export const FOCUS_SKIPPED_STORAGE_KEY = "whatsforge.focus_skipped";
export const LOCAL_READING_COMPACT_KEY = "whatsforge.local_reading_compact";
const HOST_PREFERENCE_KEYS = [
    ...new Set([
        ...PORTABLE_PREFERENCE_KEYS,
        GLOBAL_SOUND_STORAGE_KEY,
        FOCUS_SKIPPED_STORAGE_KEY,
        LOCAL_READING_COMPACT_KEY
    ])
] as const;

export { HOST_PREFERENCE_KEYS };

const STATE_TIMESTAMP_KEY = "whatsforge.state.updated_at";
const SETTINGS_KEY = "whatsforge.settings";
const BACKUP_SETTINGS_KEY = "whatsforge.settings.last-good";

export const SAVE_STATE_BINDING = "__whatsforge_save_state";
export const SAVE_SOUND_BINDING = "__whatsforge_save_sound";
export const DELETE_SOUND_BINDING = "__whatsforge_delete_sound";
export const REQUEST_SOUNDS_BINDING = "__whatsforge_request_sounds";

export interface FocusSessionRecord {
    id: string;
    mode: "timer" | "pomodoro" | "schedule";
    strict: boolean;
    phase: "focus" | "short_break" | "long_break";
    startedAt: number;
    endsAt: number;
    focusMinutes: number;
    shortBreakMinutes: number;
    longBreakMinutes: number;
    cycleIndex: number;
    totalCycles: number;
    label: string;
    breakUnlocked: boolean;
    breakPolicy: "prompt" | "auto-unlock" | "strict-break";
    scheduleId?: string;
}

export interface HostStateSnapshot {
    version: number;
    updatedAt: number;
    settings?: unknown;
    preferences?: Record<string, string>;
    focusSession?: FocusSessionRecord | null;
}

export interface HostSoundRecord {
    id: string;
    name: string;
    duration: number;
    base64: string;
}

type GlobalRecord = Record<PropertyKey, unknown>;

let syncTimer: ReturnType<typeof setTimeout> | undefined;
let stateChangedHooksRegistered = false;
let pendingSettingsOverride: unknown;
let pendingSoundRequest: Promise<HostSoundRecord[]> | undefined;

function globals(): GlobalRecord {
    return globalThis as GlobalRecord;
}

export function readHostBinding(name: string): ((payload: string) => void) | undefined {
    const g = globals();
    if (typeof g[name] === "function") return g[name] as (payload: string) => void;
    if (typeof window !== "undefined") {
        const w = window as unknown as Record<string, unknown>;
        if (typeof w[name] === "function") return w[name] as (payload: string) => void;
    }
    return undefined;
}

const binding = readHostBinding;

export function isHostVaultConnected(): boolean {
    const g = globals();
    return Boolean(g[HOST_VAULT_READY_SYMBOL] === true || typeof g[SAVE_STATE_BINDING] === "function");
}

function readLocalTimestamp(): number {
    if (typeof localStorage === "undefined") return 0;
    try {
        const raw = localStorage.getItem(STATE_TIMESTAMP_KEY);
        const parsed = raw ? Number(raw) : 0;
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch {
        return 0;
    }
}

function writeLocalTimestamp(ts: number): void {
    if (typeof localStorage === "undefined") return;
    try {
        localStorage.setItem(STATE_TIMESTAMP_KEY, String(ts));
    } catch {
        // Ignore storage quota failures.
    }
}

function isValidLocalSettingsRaw(raw: string | null): boolean {
    if (!raw) return false;
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
        const obj = parsed as Record<string, unknown>;
        return (
            (obj.general !== undefined && typeof obj.general === "object" && obj.general !== null) ||
            (obj.plugins !== undefined && typeof obj.plugins === "object" && obj.plugins !== null) ||
            (obj.themes !== undefined && typeof obj.themes === "object" && obj.themes !== null)
        );
    } catch {
        return false;
    }
}

function pomodoroFinalEndMs(s: FocusSessionRecord): number {
    let t = s.endsAt;
    const focusMs = Math.max(1, s.focusMinutes) * 60_000;
    const shortMs = Math.max(0, s.shortBreakMinutes) * 60_000;
    const longMs = Math.max(0, s.longBreakMinutes) * 60_000;
    let cycle = Math.max(1, s.cycleIndex);
    const total = Math.max(1, s.totalCycles);
    let phase = s.phase;
    let steps = 0;
    while (steps++ < 64) {
        if (phase === "focus") {
            const isFinal = cycle >= total;
            const shouldLong =
                (isFinal && total >= 2 && longMs > 0) || (!isFinal && cycle % 4 === 0 && longMs > 0);
            if (isFinal && !shouldLong) break;
            const nextBreakMs = shouldLong ? longMs : shortMs;
            if (nextBreakMs > 0) {
                t += nextBreakMs;
                phase = shouldLong ? "long_break" : "short_break";
            } else if (isFinal) {
                break;
            } else {
                cycle += 1;
                t += focusMs;
                phase = "focus";
            }
        } else {
            if (cycle >= total) break;
            cycle += 1;
            t += focusMs;
            phase = "focus";
        }
    }
    return t;
}

export function isFocusSessionPotentiallyActive(session: FocusSessionRecord, nowMs = Date.now()): boolean {
    if (session.endsAt > nowMs) return true;
    if (session.mode === "pomodoro") return pomodoroFinalEndMs(session) > nowMs;
    return false;
}

export function isValidFocusSessionRecord(value: unknown): value is FocusSessionRecord {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const item = value as Partial<FocusSessionRecord>;
    return (
        typeof item.id === "string" &&
        item.id.length > 0 &&
        (item.mode === "timer" || item.mode === "pomodoro" || item.mode === "schedule") &&
        typeof item.strict === "boolean" &&
        (item.phase === "focus" || item.phase === "short_break" || item.phase === "long_break") &&
        typeof item.startedAt === "number" &&
        Number.isFinite(item.startedAt) &&
        typeof item.endsAt === "number" &&
        Number.isFinite(item.endsAt) &&
        typeof item.focusMinutes === "number" &&
        typeof item.shortBreakMinutes === "number" &&
        typeof item.longBreakMinutes === "number" &&
        typeof item.cycleIndex === "number" &&
        typeof item.totalCycles === "number" &&
        typeof item.label === "string" &&
        typeof item.breakUnlocked === "boolean"
    );
}

function parseHostState(raw: unknown): HostStateSnapshot | null {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const obj = raw as Partial<HostStateSnapshot>;
    if (!obj.settings || typeof obj.settings !== "object" || Array.isArray(obj.settings)) return null;
    const updatedAt = typeof obj.updatedAt === "number" && Number.isFinite(obj.updatedAt) ? obj.updatedAt : 0;
    const snapshot: HostStateSnapshot = {
        version: typeof obj.version === "number" ? obj.version : 1,
        updatedAt,
        settings: obj.settings,
        focusSession: isValidFocusSessionRecord(obj.focusSession) ? obj.focusSession : null
    };
    if (obj.preferences && typeof obj.preferences === "object" && !Array.isArray(obj.preferences)) {
        snapshot.preferences = obj.preferences;
    }
    return snapshot;
}

/**
 * Restores durable settings & Focus state into `localStorage` if missing
 * (e.g., after a WhatsApp account logout) or newer than local WebView storage.
 */
export function hydrateFromHostState(rawOverride?: unknown): {
    hydrated: boolean;
    needsInitialUpload: boolean;
} {
    if (typeof localStorage === "undefined") {
        return { hydrated: false, needsInitialUpload: false };
    }
    const rawHost = rawOverride !== undefined ? rawOverride : globals()[HOST_STATE_SYMBOL];
    const host = parseHostState(rawHost);
    const localSettingsRaw = (() => {
        try {
            return localStorage.getItem(SETTINGS_KEY);
        } catch {
            return null;
        }
    })();
    const hasValidLocal = isValidLocalSettingsRaw(localSettingsRaw);

    if (!host) {
        return { hydrated: false, needsInitialUpload: hasValidLocal };
    }

    const localTs = readLocalTimestamp();
    if (hasValidLocal && host.updatedAt <= localTs) {
        return { hydrated: false, needsInitialUpload: host.updatedAt < localTs };
    }

    try {
        const serializedSettings = JSON.stringify(host.settings);
        localStorage.setItem(SETTINGS_KEY, serializedSettings);
        localStorage.setItem(BACKUP_SETTINGS_KEY, serializedSettings);
        if (host.preferences) {
            for (const key of HOST_PREFERENCE_KEYS) {
                const val = host.preferences[key];
                if (typeof val === "string") localStorage.setItem(key, val);
                else localStorage.removeItem(key);
            }
        }
        if (host.focusSession && isFocusSessionPotentiallyActive(host.focusSession, Date.now())) {
            localStorage.setItem(FOCUS_SESSION_STORAGE_KEY, JSON.stringify(host.focusSession));
        } else {
            localStorage.removeItem(FOCUS_SESSION_STORAGE_KEY);
        }
        writeLocalTimestamp(host.updatedAt > 0 ? host.updatedAt : Date.now());
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
            window.dispatchEvent(new Event("whatsforge:preferences-changed"));
        }
        return { hydrated: true, needsInitialUpload: false };
    } catch {
        return { hydrated: false, needsInitialUpload: false };
    }
}

export function collectHostSnapshot(settingsOverride?: unknown): HostStateSnapshot | null {
    if (typeof localStorage === "undefined") return null;
    try {
        const preferences: Record<string, string> = {};
        for (const key of HOST_PREFERENCE_KEYS) {
            const value = localStorage.getItem(key);
            if (value !== null) preferences[key] = value;
        }

        let focusSession: FocusSessionRecord | null = null;
        const focusRaw = localStorage.getItem(FOCUS_SESSION_STORAGE_KEY);
        if (focusRaw) {
            try {
                const parsed = JSON.parse(focusRaw);
                if (isValidFocusSessionRecord(parsed)) focusSession = parsed;
            } catch {
                focusSession = null;
            }
        }

        let settings = settingsOverride;
        if (!settings) {
            const raw = localStorage.getItem(SETTINGS_KEY);
            if (raw) {
                try {
                    settings = JSON.parse(raw);
                } catch {
                    settings = undefined;
                }
            }
        }
        if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
            const existingHost = parseHostState(globals()[HOST_STATE_SYMBOL]);
            if (existingHost?.settings) {
                settings = existingHost.settings;
            } else if (focusSession !== null || Object.keys(preferences).length > 0) {
                settings = { version: 1 };
            } else {
                return null;
            }
        }

        const now = Date.now();
        return {
            version: 1,
            updatedAt: now,
            settings,
            preferences,
            focusSession
        };
    } catch {
        return null;
    }
}

export function flushHostStateSync(settingsOverride?: unknown): boolean {
    if (syncTimer !== undefined) {
        clearTimeout(syncTimer);
        syncTimer = undefined;
    }
    const effectiveOverride = settingsOverride !== undefined ? settingsOverride : pendingSettingsOverride;
    const snapshot = collectHostSnapshot(effectiveOverride);
    if (!snapshot) return false;
    globals()[HOST_STATE_SYMBOL] = snapshot;
    const send = binding(SAVE_STATE_BINDING);
    if (!send) return false;
    try {
        send(JSON.stringify(snapshot));
        pendingSettingsOverride = undefined;
        writeLocalTimestamp(snapshot.updatedAt);
        return true;
    } catch {
        return false;
    }
}

export function notifyHostStateChanged(immediate = false, settingsOverride?: unknown): void {
    if (settingsOverride !== undefined) pendingSettingsOverride = settingsOverride;
    if (immediate) {
        flushHostStateSync(settingsOverride);
        return;
    }
    if (syncTimer !== undefined) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
        syncTimer = undefined;
        flushHostStateSync();
    }, 150);
}

export function readHostFocusSession(): FocusSessionRecord | null {
    if (typeof localStorage !== "undefined") {
        try {
            const raw = localStorage.getItem(FOCUS_SESSION_STORAGE_KEY);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (isValidFocusSessionRecord(parsed)) return parsed;
            }
        } catch {
            // Fall through to host snapshot.
        }
    }
    const host = parseHostState(globals()[HOST_STATE_SYMBOL]);
    return host?.focusSession ?? null;
}

export function saveHostFocusSession(session: FocusSessionRecord | null): void {
    if (typeof localStorage !== "undefined") {
        try {
            if (session) localStorage.setItem(FOCUS_SESSION_STORAGE_KEY, JSON.stringify(session));
            else localStorage.removeItem(FOCUS_SESSION_STORAGE_KEY);
        } catch {
            // Ignore localStorage quota failure; host sync below still persists.
        }
    }
    notifyHostStateChanged(true);
}

export function installHostStateUpdateListener(onRestored: () => void): void {
    if (stateChangedHooksRegistered && typeof globals()[HOST_STATE_UPDATED_SYMBOL] === "function") return;
    stateChangedHooksRegistered = true;
    globals()[HOST_STATE_UPDATED_SYMBOL] = (next: unknown) => {
        const res = hydrateFromHostState(next);
        if (res.hydrated) onRestored();
        else if (res.needsInitialUpload) flushHostStateSync();
    };
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        const flushPending = () => {
            if (syncTimer !== undefined || pendingSettingsOverride !== undefined) flushHostStateSync();
        };
        window.addEventListener("pagehide", flushPending);
        window.addEventListener("beforeunload", flushPending);
    }
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    const chunkSize = 0x8000;
    let binary = "";
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode(...chunk);
    }
    return btoa(binary);
}

export function base64ToArrayBuffer(base64: string): ArrayBuffer {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
}

export interface HostSoundMeta {
    id: string;
    name: string;
    duration: number;
}

export function readHostSoundMeta(): HostSoundMeta[] {
    const raw = globals()[HOST_SOUNDS_META_SYMBOL];
    if (!Array.isArray(raw)) return [];
    return raw.filter(
        (item): item is HostSoundMeta =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as HostSoundMeta).id === "string" &&
            (item as HostSoundMeta).id.length > 0 &&
            typeof (item as HostSoundMeta).name === "string" &&
            typeof (item as HostSoundMeta).duration === "number" &&
            Number.isFinite((item as HostSoundMeta).duration) &&
            (item as HostSoundMeta).duration > 0
    );
}

export function readHostSoundAssets(): HostSoundRecord[] {
    const raw = globals()[HOST_SOUNDS_SYMBOL];
    if (!Array.isArray(raw)) return [];
    return raw.filter(
        (item): item is HostSoundRecord =>
            Boolean(item) &&
            typeof item === "object" &&
            typeof (item as HostSoundRecord).id === "string" &&
            (item as HostSoundRecord).id.length > 0 &&
            typeof (item as HostSoundRecord).name === "string" &&
            typeof (item as HostSoundRecord).base64 === "string" &&
            (item as HostSoundRecord).base64.length > 0 &&
            typeof (item as HostSoundRecord).duration === "number" &&
            Number.isFinite((item as HostSoundRecord).duration) &&
            (item as HostSoundRecord).duration > 0
    );
}

export function requestHostSoundAssets(force = false): Promise<HostSoundRecord[]> {
    const existing = readHostSoundAssets();
    if (!force && existing.length > 0) return Promise.resolve(existing);
    if (pendingSoundRequest) return pendingSoundRequest;
    const send = binding(REQUEST_SOUNDS_BINDING);
    if (!send) return Promise.resolve(existing);
    pendingSoundRequest = new Promise<HostSoundRecord[]>(resolve => {
        const timer = setTimeout(() => resolve(readHostSoundAssets()), 15_000);
        const prev = globals()[HOST_SOUNDS_UPDATED_SYMBOL];
        globals()[HOST_SOUNDS_UPDATED_SYMBOL] = (...args: unknown[]) => {
            clearTimeout(timer);
            if (typeof prev === "function") {
                try {
                    (prev as (...a: unknown[]) => void)(...args);
                } catch {
                    // Ignore previous listener errors.
                }
            }
            resolve(readHostSoundAssets());
        };
        try {
            send("");
        } catch {
            clearTimeout(timer);
            resolve(readHostSoundAssets());
        }
    }).finally(() => {
        pendingSoundRequest = undefined;
    });
    return pendingSoundRequest;
}

export function mirrorHostSoundAsset(asset: {
    id: string;
    name: string;
    duration: number;
    bytes: ArrayBuffer;
}): void {
    const send = binding(SAVE_SOUND_BINDING);
    if (!send) return;
    if (!asset.id || !Number.isFinite(asset.duration) || asset.duration <= 0) return;
    try {
        const record: HostSoundRecord = {
            id: asset.id,
            name: asset.name,
            duration: asset.duration,
            base64: arrayBufferToBase64(asset.bytes)
        };
        const current = readHostSoundAssets().filter(item => item.id !== asset.id);
        current.push(record);
        globals()[HOST_SOUNDS_SYMBOL] = current;
        send(JSON.stringify(record));
    } catch {
        // Best-effort native vault sync.
    }
}

export function deleteHostSoundAsset(id: string): void {
    if (Array.isArray(globals()[HOST_SOUNDS_SYMBOL])) {
        globals()[HOST_SOUNDS_SYMBOL] = readHostSoundAssets().filter(item => item.id !== id);
    }
    if (Array.isArray(globals()[HOST_SOUNDS_META_SYMBOL])) {
        globals()[HOST_SOUNDS_META_SYMBOL] = readHostSoundMeta().filter(item => item.id !== id);
    }
    const send = binding(DELETE_SOUND_BINDING);
    if (!send) return;
    try {
        send(id);
    } catch {
        // Best-effort native vault delete.
    }
}

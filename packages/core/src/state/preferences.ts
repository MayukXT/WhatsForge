/** Portable preferences. Captured history, audio bytes and local reading stay device-local. */
import { RETIRED_PREFERENCE_KEYS } from "./retired";

const KEYS = [
    "whatsforge.custom_sounds",
    "whatsforge.ignored_users",
    "whatsforge.focus_schedules",
    "whatsforge.global_sound"
] as const;
export const PORTABLE_PREFERENCE_KEYS = KEYS;
type Key = (typeof KEYS)[number];
export type PreferenceBackup = { version: 1; values: Partial<Record<Key, unknown>>; warnings?: string[] };
const jid = /^[A-Za-z0-9._:-]+@[A-Za-z0-9._:-]+$/;
const SOUND_VALUE_RE = /^(whatsapp-default|marimba|pop|bell|pulse|harp|asset:[A-Za-z0-9:_-]{1,58})$/;

function valid(key: Key, value: unknown): boolean {
    if (key === "whatsforge.global_sound") {
        return typeof value === "string" && SOUND_VALUE_RE.test(value);
    }
    if (key === "whatsforge.focus_schedules") {
        return Array.isArray(value) && value.length <= 200;
    }
    if (key === "whatsforge.ignored_users")
        return (
            Array.isArray(value) &&
            value.length <= 5000 &&
            value.every(id => typeof id === "string" && jid.test(id))
        );
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const entries = Object.entries(value);
    return (
        entries.length <= 5000 &&
        entries.every(
            ([id, setting]) => jid.test(id) && typeof setting === "string" && SOUND_VALUE_RE.test(setting)
        )
    );
}

export function preferenceBackup(): PreferenceBackup {
    const values: PreferenceBackup["values"] = {};
    const warnings: string[] = [];
    if (typeof localStorage === "undefined") return { version: 1, values };
    for (const key of KEYS) {
        try {
            const raw = localStorage.getItem(key);
            if (raw === null) continue;
            let value: unknown;
            if (key === "whatsforge.global_sound") {
                try {
                    value = JSON.parse(raw);
                } catch {
                    value = raw;
                }
            } else {
                value = JSON.parse(raw);
            }
            if (!valid(key, value))
                throw Error("A stored chat preference is invalid; backup was not created.");
            values[key] = value;
        } catch {
            warnings.push(`Could not export ${key}. Existing data was not changed.`);
        }
    }
    return { version: 1, values, ...(warnings.length ? { warnings } : {}) };
}

export function preferenceWrites(backup: unknown): Map<string, string | null> {
    if (!backup || typeof backup !== "object" || Array.isArray(backup))
        throw Error("Invalid preference backup");
    const data = backup as PreferenceBackup;
    if (data.version !== 1 || !data.values || typeof data.values !== "object" || Array.isArray(data.values))
        throw Error("Unsupported preference backup");
    if (Object.keys(data.values).some(key => !KEYS.includes(key as Key) && !RETIRED_PREFERENCE_KEYS.has(key)))
        throw Error("Unknown preference key");
    const writes = new Map<string, string | null>([...RETIRED_PREFERENCE_KEYS].map(key => [key, null]));
    for (const key of KEYS) {
        if (!Object.hasOwn(data.values, key)) {
            writes.set(key, null);
            continue;
        }
        const value = data.values[key];
        if (!valid(key, value)) throw Error("Invalid preference value");
        writes.set(key, key === "whatsforge.global_sound" ? String(value) : JSON.stringify(value));
    }
    return writes;
}

/** Roll back partial quota failures before the running plugins see an imported state. */
export function writePreferences(writes: Map<string, string | null>): void {
    if (typeof localStorage === "undefined") return;
    const previous = new Map([...writes.keys()].map(key => [key, localStorage.getItem(key)]));
    try {
        for (const [key, value] of writes) {
            if (value === null) localStorage.removeItem(key);
            else localStorage.setItem(key, value);
        }
    } catch (error) {
        for (const [key, value] of previous) {
            try {
                if (value === null) localStorage.removeItem(key);
                else localStorage.setItem(key, value);
            } catch {
                /* Original failure remains visible to the caller. */
            }
        }
        throw error;
    }
}

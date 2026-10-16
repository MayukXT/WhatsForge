/** Portable preferences. Captured history, audio bytes and local reading stay device-local. */
const KEYS = [
    "whatsforge.custom_wallpapers",
    "whatsforge.custom_sounds",
    "whatsforge.ignored_users"
] as const;
type Key = (typeof KEYS)[number];
export type PreferenceBackup = { version: 1; values: Partial<Record<Key, unknown>>; warnings?: string[] };
const jid = /^[A-Za-z0-9._:-]+@[A-Za-z0-9._:-]+$/;

function valid(key: Key, value: unknown): boolean {
    if (key === "whatsforge.ignored_users")
        return (
            Array.isArray(value) &&
            value.length <= 500 &&
            value.every(id => typeof id === "string" && jid.test(id))
        );
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const entries = Object.entries(value);
    return (
        entries.length <= 500 &&
        entries.every(
            ([id, setting]) =>
                jid.test(id) &&
                typeof setting === "string" &&
                setting.length <= 2_000_000 &&
                (key !== "whatsforge.custom_sounds" ||
                    /^(whatsapp-default|marimba|pop|bell|pulse|harp|asset:[a-z0-9-]+)$/.test(setting))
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
            const value: unknown = JSON.parse(raw);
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
    if (Object.keys(data.values).some(key => !KEYS.includes(key as Key)))
        throw Error("Unknown preference key");
    const writes = new Map<string, string | null>();
    for (const key of KEYS) {
        if (!Object.hasOwn(data.values, key)) {
            writes.set(key, null);
            continue;
        }
        const value = data.values[key];
        if (!valid(key, value)) throw Error("Invalid preference value");
        writes.set(key, JSON.stringify(value));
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

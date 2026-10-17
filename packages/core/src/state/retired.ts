/** Migration identifiers only; retired plugins are never registered or restored. */
export const RETIRED_PLUGIN_IDS = new Set(["custom-wallpapers", "quick-mentions"]);
export const RETIRED_PREFERENCE_KEYS = new Set(["whatsforge.custom_wallpapers"]);

export function removeRetiredData(settingsKeys: string[]): void {
    for (const key of settingsKeys) {
        const raw = localStorage.getItem(key);
        if (!raw) continue;
        let data: Record<string, unknown>;
        try {
            data = JSON.parse(raw);
        } catch {
            // Leave malformed settings for the normal last-good recovery path.
            continue;
        }
        if (!data || typeof data !== "object" || Array.isArray(data)) continue;
        const plugins = data.plugins;
        if (!plugins || typeof plugins !== "object" || Array.isArray(plugins)) continue;
        let changed = false;
        for (const id of RETIRED_PLUGIN_IDS) {
            if (Object.hasOwn(plugins, id)) {
                delete (plugins as Record<string, unknown>)[id];
                changed = true;
            }
        }
        if (changed) localStorage.setItem(key, JSON.stringify(data));
    }
    for (const key of RETIRED_PREFERENCE_KEYS) localStorage.removeItem(key);
}

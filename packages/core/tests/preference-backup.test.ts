// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { removeRetiredData } from "../src/state/retired";
import { settingsStore } from "../src/state/settings";

beforeEach(() => {
    localStorage.clear();
    settingsStore.reset();
});
afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
});
const sound = "whatsforge.custom_sounds";
it("imports older backups without restoring retired plugins or their preferences", () => {
    localStorage.setItem("whatsforge.custom_wallpapers", '{"test@c.us":"#123456"}');
    expect(
        settingsStore.importJson(
            JSON.stringify({
                plugins: {
                    "custom-wallpapers": { enabled: true },
                    "quick-mentions": { enabled: true },
                    "ghost-mode": { enabled: true, options: { manualReadReceipts: true } }
                },
                preferences: {
                    version: 1,
                    values: {
                        "whatsforge.custom_wallpapers": { "test@c.us": "#123456" },
                        [sound]: { "test@c.us": "bell" }
                    }
                }
            })
        )
    ).toBe(true);
    expect(Object.keys(settingsStore.get().plugins)).toEqual(["ghost-mode"]);
    expect(settingsStore.getPluginOptions("ghost-mode")).toEqual({ manualReadReceipts: true });
    expect(localStorage.getItem("whatsforge.custom_wallpapers")).toBeNull();
    expect(localStorage.getItem(sound)).toContain("bell");
    expect(settingsStore.exportJson()).not.toMatch(/custom.wallpapers|quick-mentions/);
});

it("removes retired settings from current and recovery copies without changing retained choices", () => {
    const old = {
        plugins: {
            "custom-wallpapers": { enabled: true },
            "quick-mentions": { options: { size: 20 } },
            "ghost-mode": { enabled: false }
        },
        general: { enabled: true }
    };
    const keys = ["whatsforge.settings", "whatsforge.settings.last-good"];
    for (const key of keys) localStorage.setItem(key, JSON.stringify(old));
    localStorage.setItem("whatsforge.custom_wallpapers", "{}");
    removeRetiredData(keys);
    for (const key of keys)
        expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
            plugins: { "ghost-mode": { enabled: false } },
            general: { enabled: true }
        });
    expect(localStorage.getItem("whatsforge.custom_wallpapers")).toBeNull();
    localStorage.setItem(keys[0]!, "malformed");
    expect(() => removeRetiredData(keys)).not.toThrow();
    expect(localStorage.getItem(keys[0]!)).toBe("malformed");
});

it("backs up and restores the per-chat maps, while reset keeps reading/history assets separate", () => {
    localStorage.setItem(sound, JSON.stringify({ "test@c.us": "bell" }));
    localStorage.setItem("whatsforge.ignored_users", JSON.stringify(["test@c.us"]));
    localStorage.setItem("whatsforge.local_reading.v1:me@c.us", "reading stays here");
    const backup = settingsStore.exportJson();
    expect(backup).toContain("bell");
    expect(backup).not.toContain("reading stays here");
    expect(settingsStore.reset()).toBe(true);
    expect(localStorage.getItem(sound)).toBeNull();
    expect(localStorage.getItem("whatsforge.local_reading.v1:me@c.us")).toBe("reading stays here");
    expect(settingsStore.importJson(backup)).toBe(true);
    expect(JSON.parse(localStorage.getItem(sound)!)).toEqual({ "test@c.us": "bell" });
});
it("keeps per-chat preferences on legacy import and rejects invalid new maps before writing", () => {
    localStorage.setItem(sound, "{}");
    expect(settingsStore.importJson(JSON.stringify({ plugins: {} }))).toBe(true);
    expect(localStorage.getItem(sound)).toBe("{}");
    expect(
        settingsStore.importJson(
            JSON.stringify({ preferences: { version: 1, values: { [sound]: { invalid: 123 } } } })
        )
    ).toBe(false);
    expect(localStorage.getItem(sound)).toBe("{}");
});
it("rolls back a partial storage failure and keeps the running configuration", () => {
    settingsStore.updateGeneral({ developerMode: true });
    localStorage.setItem(sound, JSON.stringify({ "test@c.us": "bell" }));
    const original = Storage.prototype.setItem;
    let failed = false;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (key, value) {
        if (key === "whatsforge.settings" && !failed) {
            failed = true;
            throw Error("QuotaExceededError");
        }
        original.call(this, key, value);
    });
    expect(
        settingsStore.importJson(
            JSON.stringify({ general: { developerMode: false }, preferences: { version: 1, values: {} } })
        )
    ).toBe(false);
    expect(settingsStore.getGeneral().developerMode).toBe(true);
    expect(localStorage.getItem(sound)).toContain("bell");
});

it("exports, restores, and factory-resets global sound and focus session keys without quoting global sound", () => {
    localStorage.setItem("whatsforge.global_sound", "pulse");
    localStorage.setItem("whatsforge.focus_skipped", "skip-1");
    const backup = settingsStore.exportJson();
    expect(JSON.parse(backup).preferences.values["whatsforge.global_sound"]).toBe("pulse");

    expect(settingsStore.reset()).toBe(true);
    expect(localStorage.getItem("whatsforge.global_sound")).toBeNull();
    expect(localStorage.getItem("whatsforge.focus_skipped")).toBeNull();

    expect(settingsStore.importJson(backup)).toBe(true);
    expect(localStorage.getItem("whatsforge.global_sound")).toBe("pulse");
});

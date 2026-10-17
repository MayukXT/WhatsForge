// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { settingsStore } from "../src/state/settings";

beforeEach(() => {
    localStorage.clear();
    settingsStore.reset();
});
afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
});
const wallpaper = "whatsforge.custom_wallpapers";
it("backs up and restores the per-chat maps, while reset keeps reading/history assets separate", () => {
    localStorage.setItem(wallpaper, JSON.stringify({ "test@c.us": "#123456" }));
    localStorage.setItem("whatsforge.ignored_users", JSON.stringify(["test@c.us"]));
    localStorage.setItem("whatsforge.local_reading.v1:me@c.us", "reading stays here");
    const backup = settingsStore.exportJson();
    expect(backup).toContain("#123456");
    expect(backup).not.toContain("reading stays here");
    expect(settingsStore.reset()).toBe(true);
    expect(localStorage.getItem(wallpaper)).toBeNull();
    expect(localStorage.getItem("whatsforge.local_reading.v1:me@c.us")).toBe("reading stays here");
    expect(settingsStore.importJson(backup)).toBe(true);
    expect(JSON.parse(localStorage.getItem(wallpaper)!)).toEqual({ "test@c.us": "#123456" });
});
it("keeps per-chat preferences on legacy import and rejects invalid new maps before writing", () => {
    localStorage.setItem(wallpaper, "{}");
    expect(settingsStore.importJson(JSON.stringify({ plugins: {} }))).toBe(true);
    expect(localStorage.getItem(wallpaper)).toBe("{}");
    expect(
        settingsStore.importJson(
            JSON.stringify({ preferences: { version: 1, values: { [wallpaper]: { invalid: 123 } } } })
        )
    ).toBe(false);
    expect(localStorage.getItem(wallpaper)).toBe("{}");
});
it("rolls back a partial storage failure and keeps the running configuration", () => {
    settingsStore.updateGeneral({ developerMode: true });
    localStorage.setItem(wallpaper, JSON.stringify({ "test@c.us": "#123456" }));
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
    expect(localStorage.getItem(wallpaper)).toContain("#123456");
});

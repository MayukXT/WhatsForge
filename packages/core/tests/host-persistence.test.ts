// @vitest-environment jsdom
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SoundAssets } from "../../plugins/sound-board/assets";
import {
    DELETE_SOUND_BINDING,
    deleteHostSoundAsset,
    FOCUS_SESSION_STORAGE_KEY,
    type FocusSessionRecord,
    flushHostStateSync,
    HOST_SOUNDS_META_SYMBOL,
    HOST_SOUNDS_SYMBOL,
    HOST_STATE_SYMBOL,
    HOST_STATE_UPDATED_SYMBOL,
    HOST_VAULT_READY_SYMBOL,
    hydrateFromHostState,
    installHostStateUpdateListener,
    isHostVaultConnected,
    mirrorHostSoundAsset,
    REQUEST_SOUNDS_BINDING,
    readHostFocusSession,
    readHostSoundAssets,
    SAVE_SOUND_BINDING,
    SAVE_STATE_BINDING,
    saveHostFocusSession
} from "../src/state/host-bridge";
import { settingsStore } from "../src/state/settings";

type GlobalRecord = Record<PropertyKey, unknown>;

function globals(): GlobalRecord {
    return globalThis as GlobalRecord;
}

function clearHostGlobals(): void {
    const g = globals();
    delete g[HOST_STATE_SYMBOL];
    delete g[HOST_SOUNDS_META_SYMBOL];
    delete g[HOST_SOUNDS_SYMBOL];
    delete g[HOST_VAULT_READY_SYMBOL];
    delete g[HOST_STATE_UPDATED_SYMBOL];
    delete g[SAVE_STATE_BINDING];
    delete g[SAVE_SOUND_BINDING];
    delete g[DELETE_SOUND_BINDING];
    delete g[REQUEST_SOUNDS_BINDING];
}

function activeFocusSession(overrides: Partial<FocusSessionRecord> = {}): FocusSessionRecord {
    const now = Date.now();
    return {
        id: "focus-1",
        mode: "pomodoro",
        strict: true,
        phase: "focus",
        startedAt: now - 60_000,
        endsAt: now + 15 * 60_000,
        focusMinutes: 25,
        shortBreakMinutes: 5,
        longBreakMinutes: 15,
        cycleIndex: 1,
        totalCycles: 4,
        label: "Deep work",
        breakUnlocked: false,
        breakPolicy: "strict-break",
        ...overrides
    };
}

beforeEach(() => {
    clearHostGlobals();
    localStorage.clear();
    settingsStore.reset();
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearHostGlobals();
    localStorage.clear();
});

it("restores settings, preferences, and active Focus Lock after a WhatsApp logout wipe", () => {
    const saveCalls: string[] = [];
    globals()[SAVE_STATE_BINDING] = (payload: string) => {
        saveCalls.push(payload);
    };
    globals()[HOST_VAULT_READY_SYMBOL] = true;
    expect(isHostVaultConnected()).toBe(true);

    settingsStore.updateGeneral({ developerMode: true, collapseOnNav: false });
    settingsStore.setPluginEnabled("ignore-them", true);
    settingsStore.setPluginOptions("ghost-mode", { manualReadReceipts: true });
    settingsStore.updateThemes({ preset: "oled-black", accentColor: "#ff5500", folderTheme: "nord.css" });

    localStorage.setItem("whatsforge.ignored_users", JSON.stringify(["spammer@c.us"]));
    localStorage.setItem("whatsforge.custom_sounds", JSON.stringify({ "friend@c.us": "bell" }));
    localStorage.setItem("whatsforge.global_sound", "pulse");
    localStorage.setItem("whatsforge.focus_skipped", "skip-123");
    const focus = activeFocusSession();
    saveHostFocusSession(focus);

    expect(flushHostStateSync(settingsStore.get())).toBe(true);
    expect(saveCalls.length).toBeGreaterThan(0);
    const savedOnDisk = JSON.parse(saveCalls.at(-1)!);

    // Simulate WhatsApp logout wiping all WebView localStorage before pre-hydration.
    clearHostGlobals();
    localStorage.clear();
    settingsStore.reloadFromStorage();
    expect(settingsStore.getThemes().preset).toBe("default-dark");
    expect(localStorage.getItem("whatsforge.ignored_users")).toBeNull();
    expect(localStorage.getItem(FOCUS_SESSION_STORAGE_KEY)).toBeNull();

    // Simulate loader pre-hydration injecting the saved profile on next document_start.
    globals()[HOST_STATE_SYMBOL] = savedOnDisk;
    const res = hydrateFromHostState();
    expect(res).toEqual({ hydrated: true, needsInitialUpload: false });
    settingsStore.reloadFromStorage();

    expect(settingsStore.getGeneral().developerMode).toBe(true);
    expect(settingsStore.getGeneral().collapseOnNav).toBe(false);
    expect(settingsStore.isPluginEnabled("ignore-them")).toBe(true);
    expect(settingsStore.getPluginOptions("ghost-mode")).toEqual({ manualReadReceipts: true });
    expect(settingsStore.getThemes().preset).toBe("oled-black");
    expect(settingsStore.getThemes().accentColor).toBe("#ff5500");
    expect(settingsStore.getThemes().folderTheme).toBe("nord.css");
    expect(JSON.parse(localStorage.getItem("whatsforge.ignored_users")!)).toEqual(["spammer@c.us"]);
    expect(JSON.parse(localStorage.getItem("whatsforge.custom_sounds")!)).toEqual({ "friend@c.us": "bell" });
    expect(localStorage.getItem("whatsforge.global_sound")).toBe("pulse");
    expect(localStorage.getItem("whatsforge.focus_skipped")).toBe("skip-123");
    expect(readHostFocusSession()).toEqual(focus);
});

it("resolves timestamp conflicts between host snapshot and newer local storage", () => {
    const newerTs = Date.now() + 10_000;
    const olderTs = newerTs - 5_000;

    localStorage.setItem(
        "whatsforge.settings",
        JSON.stringify({
            ...settingsStore.get(),
            themes: { ...settingsStore.getThemes(), preset: "local-newer" }
        })
    );
    localStorage.setItem("whatsforge.state.updated_at", String(newerTs));

    const olderHost = {
        version: 1,
        updatedAt: olderTs,
        settings: {
            ...settingsStore.get(),
            themes: { ...settingsStore.getThemes(), preset: "host-older" }
        },
        preferences: {},
        focusSession: null
    };

    expect(hydrateFromHostState(olderHost)).toEqual({
        hydrated: false,
        needsInitialUpload: true
    });
    expect(JSON.parse(localStorage.getItem("whatsforge.settings")!).themes.preset).toBe("local-newer");

    // Equal timestamp is already in sync: neither overwrites local changes nor re-uploads.
    localStorage.setItem("whatsforge.ignored_users", JSON.stringify(["fresh-local@c.us"]));
    expect(hydrateFromHostState({ ...olderHost, updatedAt: newerTs })).toEqual({
        hydrated: false,
        needsInitialUpload: false
    });
    expect(JSON.parse(localStorage.getItem("whatsforge.ignored_users")!)).toEqual(["fresh-local@c.us"]);

    const muchNewerHost = {
        ...olderHost,
        updatedAt: newerTs + 5_000,
        settings: {
            ...settingsStore.get(),
            themes: { ...settingsStore.getThemes(), preset: "host-winner" }
        }
    };
    expect(hydrateFromHostState(muchNewerHost)).toEqual({
        hydrated: true,
        needsInitialUpload: false
    });
    expect(JSON.parse(localStorage.getItem("whatsforge.settings")!).themes.preset).toBe("host-winner");
});

it("signals initial upload on first upgrade when host vault is empty and localStorage has settings", () => {
    localStorage.setItem("whatsforge.settings", JSON.stringify(settingsStore.get()));
    globals()[HOST_STATE_SYMBOL] = null;

    expect(hydrateFromHostState()).toEqual({
        hydrated: false,
        needsInitialUpload: true
    });

    const uploaded: string[] = [];
    globals()[SAVE_STATE_BINDING] = (payload: string) => uploaded.push(payload);
    let restored = 0;
    installHostStateUpdateListener(() => {
        restored++;
    });

    // Simulate loader pushing null host state on first attach.
    const listener = globals()[HOST_STATE_UPDATED_SYMBOL] as (next: unknown) => void;
    listener(null);
    expect(restored).toBe(0);
    expect(uploaded).toHaveLength(1);
});

it("clears expired Focus Lock sessions and still persists Focus Lock without prior settings writes", () => {
    localStorage.clear();
    const saved: string[] = [];
    globals()[SAVE_STATE_BINDING] = (payload: string) => saved.push(payload);

    // No whatsforge.settings key in localStorage yet:
    expect(localStorage.getItem("whatsforge.settings")).toBeNull();
    const active = activeFocusSession();
    saveHostFocusSession(active);
    expect(saved).toHaveLength(1);
    expect(JSON.parse(saved[0]!).focusSession).toEqual(active);

    // Expired host Focus Lock should not be restored into localStorage.
    localStorage.clear();
    const expiredTimer = activeFocusSession({ mode: "timer", totalCycles: 1, endsAt: Date.now() - 1000 });
    const res = hydrateFromHostState({
        version: 1,
        updatedAt: Date.now(),
        settings: settingsStore.get(),
        preferences: {},
        focusSession: expiredTimer
    });
    expect(res.hydrated).toBe(true);
    expect(localStorage.getItem(FOCUS_SESSION_STORAGE_KEY)).toBeNull();

    // Multi-cycle Pomodoro whose entire cycle window ended in the past is also cleared.
    localStorage.clear();
    const expiredPomo = activeFocusSession({ endsAt: Date.now() - 200 * 60_000 });
    hydrateFromHostState({
        version: 1,
        updatedAt: Date.now() + 1,
        settings: settingsStore.get(),
        preferences: {},
        focusSession: expiredPomo
    });
    expect(localStorage.getItem(FOCUS_SESSION_STORAGE_KEY)).toBeNull();
});

it("mirrors uploaded sounds to the host vault and auto-restores them into IndexedDB after logout", async () => {
    const savedSounds = new Map<string, string>();
    const deletedIds: string[] = [];
    globals()[SAVE_SOUND_BINDING] = (payload: string) => {
        const parsed = JSON.parse(payload) as { id: string };
        savedSounds.set(parsed.id, payload);
    };
    globals()[DELETE_SOUND_BINDING] = (id: string) => {
        deletedIds.push(id);
        savedSounds.delete(id);
    };

    vi.stubGlobal("indexedDB", new IDBFactory());
    const library = new SoundAssets();
    const rawBytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]).buffer;

    await library.put({
        id: "asset:bell-1",
        name: "custom-bell.wav",
        duration: 1.75,
        bytes: rawBytes
    });
    expect(savedSounds.has("asset:bell-1")).toBe(true);
    expect(readHostSoundAssets()).toHaveLength(1);
    library.close();

    // Simulate logout wiping IndexedDB while the native host pre-hydrates whatsforge.host_sounds.
    vi.stubGlobal("indexedDB", new IDBFactory());
    const restoredLibrary = new SoundAssets();
    const restored = await restoredLibrary.list();
    expect(restored).toHaveLength(1);
    expect(restored[0]!.id).toBe("asset:bell-1");
    expect(restored[0]!.name).toBe("custom-bell.wav");
    expect(restored[0]!.duration).toBe(1.75);
    expect(Array.from(new Uint8Array(restored[0]!.bytes))).toEqual([82, 73, 70, 70, 1, 2, 3, 4]);

    // Deleting removes from both IndexedDB and host vault.
    await restoredLibrary.remove("asset:bell-1");
    expect(deletedIds).toEqual(["asset:bell-1"]);
    expect(readHostSoundAssets()).toEqual([]);
    restoredLibrary.close();
});

it("exposes direct host sound mirror and delete helpers cleanly", () => {
    const calls: string[] = [];
    globals()[SAVE_SOUND_BINDING] = (payload: string) => calls.push(`save:${payload}`);
    globals()[DELETE_SOUND_BINDING] = (id: string) => calls.push(`del:${id}`);

    mirrorHostSoundAsset({
        id: "asset:direct",
        name: "ping.wav",
        duration: 0.9,
        bytes: new Uint8Array([10, 20, 30]).buffer
    });
    expect(readHostSoundAssets().map(item => item.id)).toEqual(["asset:direct"]);

    deleteHostSoundAsset("asset:direct");
    expect(readHostSoundAssets()).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toBe("del:asset:direct");
});

it("migrates legacy bypass-apc plugin settings to bypass-acp cleanly", () => {
    clearHostGlobals();
    localStorage.clear();
    const res = hydrateFromHostState({
        version: 1,
        updatedAt: Date.now(),
        settings: {
            ...settingsStore.get(),
            plugins: {
                "bypass-apc": { enabled: true }
            }
        },
        preferences: {},
        focusSession: null
    });
    expect(res.hydrated).toBe(true);
    settingsStore.reloadFromStorage();
    expect(settingsStore.get().plugins["bypass-acp"]).toEqual({ enabled: true });
    expect(settingsStore.get().plugins["bypass-apc"]).toBeUndefined();
});

it("keeps multi-cycle Pomodoro locks across Phase 1 expiry, recovers over corrupt localStorage, and restores partial IDB sounds from meta", async () => {
    clearHostGlobals();
    localStorage.clear();
    const now = Date.now();
    // Corrupt localStorage value must NOT suppress restoring from Rust host vault.
    localStorage.setItem("whatsforge.settings", "{not-valid-json");
    localStorage.setItem("whatsforge.state.updated_at", String(now + 10_000));

    // Pomodoro cycle 1 ended 2 minutes ago, but short break + cycle 2 remain ahead.
    const multiCycleEndedPhase1 = activeFocusSession({
        cycleIndex: 1,
        totalCycles: 3,
        phase: "focus",
        startedAt: now - 27 * 60_000,
        endsAt: now - 2 * 60_000,
        focusMinutes: 25,
        shortBreakMinutes: 5,
        longBreakMinutes: 15
    });
    const res = hydrateFromHostState({
        version: 1,
        updatedAt: now,
        settings: { version: 1, general: { enabled: true } },
        preferences: {},
        focusSession: multiCycleEndedPhase1
    });
    expect(res.hydrated).toBe(true);
    expect(readHostFocusSession()?.id).toBe("focus-1");

    // Partial IndexedDB sound loss (1 sound exists locally, another ID exists only in HOST_SOUNDS_META_SYMBOL)
    vi.stubGlobal("indexedDB", new IDBFactory());
    const library = new SoundAssets();
    await library.put({
        id: "asset:kept",
        name: "kept.wav",
        duration: 1.0,
        bytes: new Uint8Array([1, 2, 3, 4]).buffer
    });
    globals()[HOST_SOUNDS_SYMBOL] = [];
    globals()[HOST_SOUNDS_META_SYMBOL] = [
        { id: "asset:kept", name: "kept.wav", duration: 1.0 },
        { id: "asset:lost", name: "lost.wav", duration: 1.5 }
    ];
    globals()[REQUEST_SOUNDS_BINDING] = () => {
        queueMicrotask(() => {
            globals()[HOST_SOUNDS_SYMBOL] = [
                { id: "asset:kept", name: "kept.wav", duration: 1.0, base64: "AQIDBA==" },
                { id: "asset:lost", name: "lost.wav", duration: 1.5, base64: "BQYHCA==" }
            ];
            const notify = globals()[Symbol.for("whatsforge.host_sounds.updated")] as
                | ((s: unknown) => void)
                | undefined;
            notify?.(globals()[HOST_SOUNDS_SYMBOL]);
        });
    };
    const list = await library.list();
    expect(list.map(s => s.id).sort()).toEqual(["asset:kept", "asset:lost"]);
    library.close();
});

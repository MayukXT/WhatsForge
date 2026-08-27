import { beforeEach, describe, expect, it } from "vitest";
import { failureOf, get, isRunning, matches, optionsChanged, register, toggle } from "../src/plugins/manager";
import { explain, problemsWith, riskOf } from "../src/plugins/permissions";
import { inScope } from "../src/plugins/scope";
import { definePlugin } from "../src/plugins/types";
import { defaultSettings, settingsStore } from "../src/state/settings";

describe("settings store", () => {
    beforeEach(() => {
        settingsStore.reset();
    });

    it("starts from the defaults", () => {
        const config = settingsStore.get();
        expect(config.version).toBe(1);
        expect(config.general.enabled).toBe(true);
        expect(config.general.telemetryBlocker).toBe(true);
        expect(config.themes.accentColor).toBe("#25d366");
        expect(config.themes.folderTheme).toBe("");
    });

    it("notifies subscribers on a general change", () => {
        let notified = false;
        const unsubscribe = settingsStore.subscribe(() => {
            notified = true;
        });

        settingsStore.updateGeneral({ developerMode: true });
        expect(settingsStore.getGeneral().developerMode).toBe(true);
        expect(notified).toBe(true);

        unsubscribe();
    });

    it("records a plugin choice separately from no choice at all", () => {
        expect(settingsStore.pluginChoice("made-up")).toBeUndefined();

        settingsStore.setPluginEnabled("made-up", false);
        expect(settingsStore.pluginChoice("made-up")).toBe(false);
        expect(settingsStore.isPluginEnabled("made-up")).toBe(false);

        settingsStore.setPluginEnabled("made-up", true);
        expect(settingsStore.isPluginEnabled("made-up")).toBe(true);
    });

    it("merges plugin options instead of replacing them", () => {
        settingsStore.setPluginOptions("made-up", { a: 1 });
        settingsStore.setPluginOptions("made-up", { b: 2 });
        expect(settingsStore.getPluginOptions("made-up")).toEqual({ a: 1, b: 2 });
    });

    /**
     * The regression this file exists for. `DEFAULT_SETTINGS` used to be handed out
     * by reference, and the plugin setters write in place — so enabling a plugin
     * edited the defaults and "reset" restored the user's last state instead.
     */
    it("does not let a write reach the defaults", () => {
        settingsStore.setPluginEnabled("made-up", true);
        settingsStore.setPluginOptions("made-up", { loud: true });

        expect(defaultSettings().plugins).toEqual({});

        settingsStore.reset();
        expect(settingsStore.pluginChoice("made-up")).toBeUndefined();
    });

    it("round-trips an export through an import", () => {
        settingsStore.updateThemes({ preset: "oled-black", accentColor: "#00e5ff", folderTheme: "nord.css" });
        const exported = settingsStore.exportJson();

        settingsStore.reset();
        expect(settingsStore.getThemes().preset).toBe("default-dark");

        expect(settingsStore.importJson(exported)).toBe(true);
        expect(settingsStore.getThemes().preset).toBe("oled-black");
        expect(settingsStore.getThemes().accentColor).toBe("#00e5ff");
        expect(settingsStore.getThemes().folderTheme).toBe("nord.css");
    });

    it("refuses junk on import and keeps the current config", () => {
        settingsStore.updateThemes({ preset: "oled-black" });
        expect(settingsStore.importJson("{ not json")).toBe(false);
        expect(settingsStore.getThemes().preset).toBe("oled-black");
    });

    it("tracks the panel's open state", () => {
        expect(settingsStore.isOpen()).toBe(false);
        settingsStore.openPanel();
        expect(settingsStore.isOpen()).toBe(true);
        settingsStore.closePanel();
        expect(settingsStore.isOpen()).toBe(false);
        settingsStore.togglePanel();
        expect(settingsStore.isOpen()).toBe(true);
    });
});

describe("permissions", () => {
    it("takes the worst permission as the risk", () => {
        expect(riskOf(["ui"])).toBe("safe");
        expect(riskOf(["ui", "messages:read"])).toBe("safe");
        expect(riskOf(["ui", "messages:store"])).toBe("caution");
        expect(riskOf(["ui", "messages:store", "messages:send"])).toBe("risky");
    });

    it("treats a permission it does not know as the worst case", () => {
        expect(riskOf(["totally-new" as never])).toBe("risky");
    });

    it("explains every permission it is given", () => {
        const lines = explain(["ui", "presence:write"]);
        expect(lines).toHaveLength(2);
        expect(lines.every(line => line.length > 0)).toBe(true);
    });

    it("names a host in a net permission", () => {
        expect(explain(["net:api.example.com"])[0]).toContain("api.example.com");
    });

    it("rejects wildcards, blanks and unknown names", () => {
        expect(problemsWith(["net:*"])).not.toEqual([]);
        expect(problemsWith(["net:" as never])).not.toEqual([]);
        expect(problemsWith(["fs:*" as never])).not.toEqual([]);
        expect(problemsWith(["messages:bulk" as never])).not.toEqual([]);
        expect(problemsWith(["ui", "messages:read", "net:example.com"])).toEqual([]);
    });
});

describe("registry", () => {
    it("refuses a plugin whose permissions do not check out", () => {
        register(
            definePlugin({
                id: "bad-permissions",
                name: "Bad",
                description: "Asks for something core does not understand.",
                authors: ["test"],
                version: "1.0.0",
                category: "utility",
                permissions: ["messages:bulk" as never]
            })
        );

        expect(get("bad-permissions")).toBeUndefined();
    });

    it("starts and stops on toggle, and cleans up what the plugin forgot", () => {
        const seen: string[] = [];
        let disposed = false;
        const target = {
            call() {
                seen.push("call");
            }
        };

        register(
            definePlugin({
                id: "test-lifecycle",
                name: "Lifecycle",
                description: "Records what happened to it.",
                authors: ["test"],
                version: "1.0.0",
                category: "utility",
                permissions: ["ui"],
                settings: {
                    loud: { type: "boolean", label: "Loud", default: false }
                },
                start(ctx) {
                    seen.push("start");
                    // Registered but never removed by the plugin — core owns this.
                    ctx.dispose(() => {
                        disposed = true;
                    });
                    ctx.wrap(target, "call", original => {
                        seen.push("wrapped");
                        return original();
                    });
                },
                settingsChanged() {
                    seen.push("changed");
                }
            })
        );

        toggle("test-lifecycle", true);
        expect(isRunning("test-lifecycle")).toBe(true);
        expect(seen).toEqual(["start"]);

        target.call();
        expect(seen).toEqual(["start", "wrapped", "call"]);

        settingsStore.setPluginOptions("test-lifecycle", { loud: true });
        optionsChanged("test-lifecycle", ["loud"]);
        expect(seen).toEqual(["start", "wrapped", "call", "changed"]);
        expect(isRunning("test-lifecycle")).toBe(true);

        toggle("test-lifecycle", false);
        expect(isRunning("test-lifecycle")).toBe(false);
        expect(disposed).toBe(true);

        // Disabling the parent plugin must make every child behavior inert in
        // the same turn, even when the user's child option remains persisted.
        target.call();
        expect(seen).toEqual(["start", "wrapped", "call", "changed", "call"]);
    });

    it("does not take WhatsApp down when a plugin throws on start", () => {
        register(
            definePlugin({
                id: "test-explodes",
                name: "Explodes",
                description: "Throws immediately.",
                authors: ["test"],
                version: "1.0.0",
                category: "utility",
                permissions: ["ui"],
                start() {
                    throw new Error("nope");
                }
            })
        );

        expect(() => toggle("test-explodes", true)).not.toThrow();
        expect(isRunning("test-explodes")).toBe(false);
        expect(failureOf("test-explodes")).toBe("nope");
    });

    it("finds a plugin by any of its words, in any order", () => {
        const def = definePlugin({
            id: "test-search",
            name: "Ghost mode",
            description: "Stop telling people when you are typing.",
            authors: ["test"],
            version: "1.0.0",
            category: "privacy",
            tags: ["stealth"],
            searchTerms: ["blue ticks"],
            permissions: ["ui"]
        });

        expect(matches(def, "typing privacy")).toBe(true);
        expect(matches(def, "blue ticks")).toBe(true);
        expect(matches(def, "")).toBe(true);
        expect(matches(def, "wallpaper")).toBe(false);
    });
});

describe("chat scope", () => {
    const group = { id: { _serialized: "test-group@g.us" } };
    const direct = { id: { _serialized: "test-contact@c.us" } };

    it("passes everything through by default", () => {
        expect(inScope(group, { scopeChats: "all" })).toBe(true);
        expect(inScope(direct, { scopeChats: "all" })).toBe(true);
    });

    it("narrows to groups and to direct chats", () => {
        expect(inScope(group, { scopeChats: "groups" })).toBe(true);
        expect(inScope(direct, { scopeChats: "groups" })).toBe(false);
        expect(inScope(group, { scopeChats: "direct" })).toBe(false);
        expect(inScope(direct, { scopeChats: "direct" })).toBe(true);
    });

    it("skips muted chats only when asked", () => {
        const muted = { id: { _serialized: "test-muted@c.us" }, mute: { isMuted: true } };
        expect(inScope(muted, { scopeChats: "all" })).toBe(true);
        expect(inScope(muted, { scopeChats: "all", skipMuted: true })).toBe(false);
    });

    /** Failing open keeps a privacy plugin suppressing rather than leaking. */
    it("says yes when it cannot tell", () => {
        expect(inScope(undefined, { scopeChats: "groups" })).toBe(true);
        expect(inScope({}, { scopeChats: "direct", skipMuted: true })).toBe(true);
    });
});

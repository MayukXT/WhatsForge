import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CURRENT_VERSION, isNewer, RELEASES_URL, refreshUpdateInfo } from "../src/updater";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as { version: string };

/** The loader's handoff slot. Must match the symbol updater.ts reads. */
const HANDOFF = Symbol.for("whatsforge.update");
const globals = globalThis as unknown as Record<PropertyKey, unknown>;

function setHandoff(value: unknown): void {
    if (value === undefined) delete globals[HANDOFF];
    else globals[HANDOFF] = value;
}

describe("version", () => {
    // Asserted against package.json rather than a literal: this test used to say
    // `toBe("0.1.0")` and had to be edited by hand on every release, which is the
    // same duplication the build define exists to remove.
    it("is the one from package.json", () => {
        expect(CURRENT_VERSION).toBe(pkg.version);
    });

    it("is a plain three-part version", () => {
        expect(CURRENT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    });
});

describe("isNewer", () => {
    it("compares each part in order", () => {
        expect(isNewer("0.2.0", "0.1.0")).toBe(true);
        expect(isNewer("0.1.1", "0.1.0")).toBe(true);
        expect(isNewer("1.0.0", "0.9.9")).toBe(true);
        expect(isNewer("0.1.0", "0.1.0")).toBe(false);
        expect(isNewer("0.0.9", "0.1.0")).toBe(false);
        expect(isNewer("0.9.9", "1.0.0")).toBe(false);
    });

    it("tolerates a leading v and surrounding space", () => {
        expect(isNewer("v0.2.0", "0.1.0")).toBe(true);
        expect(isNewer("  v0.1.0  ", "0.1.0")).toBe(false);
    });

    it("does not treat a release candidate as newer than its release", () => {
        expect(isNewer("0.1.1-rc.1", "0.1.1")).toBe(false);
        expect(isNewer("0.1.1", "0.1.1-rc.1")).toBe(false);
    });

    it("treats a malformed version as 0.0.0 rather than NaN", () => {
        expect(isNewer("", "0.1.0")).toBe(false);
        expect(isNewer("not-a-version", "0.1.0")).toBe(false);
        expect(isNewer("0.1.0", "")).toBe(true);
    });
});

describe("refreshUpdateInfo", () => {
    it("reports nothing when the loader left nothing", () => {
        setHandoff(undefined);
        const info = refreshUpdateInfo();
        expect(info.updateAvailable).toBe(false);
        expect(info.checkedAt).toBe(0);
        expect(info.releaseUrl).toBe(RELEASES_URL);
    });

    it("reports an update when the loader found a newer release", () => {
        setHandoff({
            latestVersion: "9.9.9",
            releaseName: "WhatsForge v9.9.9",
            releaseUrl: "https://example.invalid/r/9.9.9",
            checkedAt: 1_700_000_000_000
        });
        const info = refreshUpdateInfo();
        expect(info.updateAvailable).toBe(true);
        expect(info.latestVersion).toBe("9.9.9");
        expect(info.releaseUrl).toBe("https://example.invalid/r/9.9.9");
        expect(info.checkedAt).toBe(1_700_000_000_000);
    });

    it("does not report an update for the version already running", () => {
        setHandoff({ latestVersion: CURRENT_VERSION, checkedAt: 1 });
        expect(refreshUpdateInfo().updateAvailable).toBe(false);
    });

    it("passes the loader's error through instead of claiming to be up to date", () => {
        setHandoff({ error: "GitHub did not answer" });
        const info = refreshUpdateInfo();
        expect(info.updateAvailable).toBe(false);
        expect(info.error).toBe("GitHub did not answer");
    });

    it("survives a handoff full of the wrong types", () => {
        setHandoff({ latestVersion: 42, releaseUrl: null, checkedAt: "soon" });
        const info = refreshUpdateInfo();
        expect(info.updateAvailable).toBe(false);
        expect(info.releaseUrl).toBe(RELEASES_URL);
        expect(info.checkedAt).toBe(0);
    });

    // The whole reason this module no longer fetches: inside web.whatsapp.com the
    // request is refused by connect-src and the refusal is reported into
    // WhatsApp's own error channel on every boot.
    it("never reaches the network", async () => {
        setHandoff({ latestVersion: "9.9.9", checkedAt: 1 });
        const original = globalThis.fetch;
        let called = false;
        globalThis.fetch = (() => {
            called = true;
            throw new Error("updater must not fetch");
        }) as typeof fetch;
        try {
            refreshUpdateInfo();
        } finally {
            globalThis.fetch = original;
        }
        expect(called).toBe(false);
    });
});

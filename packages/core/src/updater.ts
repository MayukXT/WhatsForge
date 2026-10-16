/**
 * What WhatsForge knows about its own version, and whether a newer one exists.
 *
 * It does *not* ask GitHub. Core runs inside `web.whatsapp.com`, whose
 * `connect-src` refuses everything else — measured: a `fetch` to
 * `api.github.com` fails with `Failed to fetch` and fires a
 * `securitypolicyviolation` with `disposition: "enforce"` on every boot, plus
 * once per check after that. A blocked request that also reports itself into
 * WhatsApp's own error channel is the opposite of what an update check is for.
 *
 * A future loader can check outside the page and leave the answer on `window`.
 * The shipped loader does not check for releases yet. Until it supplies this
 * optional handoff, About offers a manual releases link and reports no check.
 */
import { log } from "./log";

/** Replaced at build time from package.json; see packages/core/build.mjs. */
export const CURRENT_VERSION: string = __WF_VERSION__;
export const REPO_OWNER = "MayukXT";
export const REPO_NAME = "WhatsForge";
export const RELEASES_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`;

/** Where the loader leaves what it found. A symbol, so it is not in Object.keys. */
const HANDOFF = Symbol.for("whatsforge.update");

export interface UpdateInfo {
    updateAvailable: boolean;
    currentVersion: string;
    latestVersion: string;
    releaseName: string;
    releaseNotes: string;
    releaseUrl: string;
    /** When the loader last looked, or 0 if it never has. */
    checkedAt: number;
    /** Why there is nothing to report, when that needs saying. */
    error?: string | undefined;
}

/** What the loader is expected to leave behind. Everything is optional. */
interface Handoff {
    latestVersion?: unknown;
    releaseName?: unknown;
    releaseNotes?: unknown;
    releaseUrl?: unknown;
    checkedAt?: unknown;
    error?: unknown;
}

function nothingToReport(error?: string): UpdateInfo {
    return {
        updateAvailable: false,
        currentVersion: CURRENT_VERSION,
        latestVersion: CURRENT_VERSION,
        releaseName: "",
        releaseNotes: "",
        releaseUrl: RELEASES_URL,
        checkedAt: 0,
        error
    };
}

let updateInfo: UpdateInfo = nothingToReport();

type UpdateListener = (info: UpdateInfo) => void;
const listeners = new Set<UpdateListener>();

export function subscribeUpdates(listener: UpdateListener): () => void {
    listeners.add(listener);
    listener(updateInfo);
    return () => {
        listeners.delete(listener);
    };
}

export function getUpdateInfo(): UpdateInfo {
    return updateInfo;
}

function notifyListeners(): void {
    for (const listener of listeners) {
        try {
            listener(updateInfo);
        } catch (err) {
            log.error("updater", "listener error", err);
        }
    }
}

/**
 * Compares two semver strings: true when `remote` is newer than `current`.
 *
 * Pre-release suffixes are ignored on purpose — `0.1.1-rc.1` and `0.1.1` compare
 * equal, so a release candidate never advertises itself as an update over the
 * release it precedes.
 */
export function isNewer(remote: string, current: string): boolean {
    const parse = (v: string) => {
        const parts = v
            .trim()
            .replace(/^v/i, "")
            .split(/[-+]/)[0]!
            .split(".")
            .map(n => Number.parseInt(n, 10));
        return [parts[0] || 0, parts[1] || 0, parts[2] || 0] as const;
    };

    const [rX, rY, rZ] = parse(remote);
    const [cX, cY, cZ] = parse(current);

    if (rX !== cX) return rX > cX;
    if (rY !== cY) return rY > cY;
    return rZ > cZ;
}

function readHandoff(): Handoff | undefined {
    // `globalThis`, not `window`: they are the same object in the page, and this
    // way the module is testable without pretending to be a browser.
    const raw = (globalThis as unknown as Record<PropertyKey, unknown>)[HANDOFF];
    return raw && typeof raw === "object" ? (raw as Handoff) : undefined;
}

const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

/**
 * Reads whatever the loader left on `window` and publishes it.
 *
 * Safe to call repeatedly: the loader may write the handoff after core has
 * booted, so the About view calls this again when the user opens it.
 */
export function refreshUpdateInfo(): UpdateInfo {
    const handoff = readHandoff();
    if (!handoff) {
        updateInfo = nothingToReport();
        notifyListeners();
        return updateInfo;
    }

    if (typeof handoff.error === "string" && handoff.error) {
        updateInfo = nothingToReport(handoff.error);
        notifyListeners();
        return updateInfo;
    }

    const latest = text(handoff.latestVersion, CURRENT_VERSION);
    updateInfo = {
        updateAvailable: isNewer(latest, CURRENT_VERSION),
        currentVersion: CURRENT_VERSION,
        latestVersion: latest,
        releaseName: text(handoff.releaseName, latest ? `WhatsForge v${latest}` : ""),
        releaseNotes: text(handoff.releaseNotes),
        releaseUrl: text(handoff.releaseUrl, RELEASES_URL),
        checkedAt: typeof handoff.checkedAt === "number" ? handoff.checkedAt : 0,
        error: undefined
    };

    log.debug(
        "updater",
        updateInfo.updateAvailable
            ? `loader reports v${updateInfo.latestVersion} available (running v${CURRENT_VERSION})`
            : `up to date at v${CURRENT_VERSION}`
    );
    notifyListeners();
    return updateInfo;
}

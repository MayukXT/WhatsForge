/**
 * Out-of-page release status and one-click updater coordination.
 *
 * Network requests run in the Windows loader (never inside WhatsApp Web).
 * Core reads update state from `Symbol.for("whatsforge.update")`, shows the
 * notification alert + sidebar download icon, guards active calls, and invokes
 * loader bindings to check or apply an update.
 */
import { log } from "./log";
import { resolve } from "./modules/find";
import { clearAlert, pushAlert } from "./notifications";
import { readHostBinding } from "./state/host-bridge";

export const CURRENT_VERSION: string = __WF_VERSION__;
export const REPO_OWNER = "MayukXT";
export const REPO_NAME = "WhatsForge";
export const RELEASES_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases`;

const HANDOFF = Symbol.for("whatsforge.update");
const HANDOFF_UPDATED = Symbol.for("whatsforge.update.updated");
const CHECK_UPDATE_BINDING = "__whatsforge_check_update";
const APPLY_UPDATE_BINDING = "__whatsforge_apply_update";

export type UpdateStatus =
    | "idle"
    | "checking"
    | "available"
    | "downloading"
    | "verifying"
    | "installing"
    | "error";

export interface UpdateInfo {
    updateAvailable: boolean;
    currentVersion: string;
    latestVersion: string;
    releaseName: string;
    releaseNotes: string;
    releaseUrl: string;
    checkedAt: number;
    status: UpdateStatus;
    progress: number;
    canOneClickUpdate: boolean;
    error?: string | undefined;
}

interface Handoff {
    latestVersion?: unknown;
    releaseName?: unknown;
    releaseNotes?: unknown;
    releaseUrl?: unknown;
    checkedAt?: unknown;
    status?: unknown;
    progress?: unknown;
    error?: unknown;
}

const readBinding = readHostBinding;

function nothingToReport(error?: string): UpdateInfo {
    return {
        updateAvailable: false,
        currentVersion: CURRENT_VERSION,
        latestVersion: CURRENT_VERSION,
        releaseName: "",
        releaseNotes: "",
        releaseUrl: RELEASES_URL,
        checkedAt: 0,
        status: error ? "error" : "idle",
        progress: 0,
        canOneClickUpdate: typeof readBinding(APPLY_UPDATE_BINDING) === "function",
        error
    };
}

let updateInfo: UpdateInfo = nothingToReport();
let uiInitialized = false;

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
    const raw = (globalThis as unknown as Record<PropertyKey, unknown>)[HANDOFF];
    return raw && typeof raw === "object" ? (raw as Handoff) : undefined;
}

const text = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

function syncUpdateAlerts(): void {
    if (!uiInitialized) return;
    if (updateInfo.updateAvailable) {
        pushAlert({
            id: "ota-update-available",
            severity: "info",
            title: `WhatsForge v${updateInfo.latestVersion} is ready`,
            message: "A newer version is available with fixes and improvements.",
            actions: [
                {
                    id: "ota-install",
                    label:
                        typeof readBinding(APPLY_UPDATE_BINDING) === "function"
                            ? "Update & restart"
                            : "Download",
                    primary: true,
                    onClick: () => {
                        if (typeof readBinding(APPLY_UPDATE_BINDING) === "function") {
                            applyUpdate(false);
                        } else if (typeof window !== "undefined") {
                            window.open(
                                updateInfo.releaseUrl || RELEASES_URL,
                                "_blank",
                                "noopener,noreferrer"
                            );
                        }
                    }
                }
            ]
        });
    } else {
        clearAlert("ota-update-available");
    }
}

export function refreshUpdateInfo(): UpdateInfo {
    const handoff = readHandoff();
    if (!handoff) {
        updateInfo = nothingToReport();
        syncUpdateAlerts();
        notifyListeners();
        return updateInfo;
    }

    if (typeof handoff.error === "string" && handoff.error) {
        const latest = text(handoff.latestVersion, updateInfo.latestVersion || CURRENT_VERSION);
        const available = isNewer(latest, CURRENT_VERSION);
        updateInfo = {
            ...nothingToReport(handoff.error),
            updateAvailable: available,
            latestVersion: latest,
            releaseName: available
                ? text(handoff.releaseName, updateInfo.releaseName || `WhatsForge v${latest}`)
                : "",
            releaseNotes: available ? text(handoff.releaseNotes, updateInfo.releaseNotes) : "",
            releaseUrl: text(handoff.releaseUrl, updateInfo.releaseUrl || RELEASES_URL),
            checkedAt: typeof handoff.checkedAt === "number" ? handoff.checkedAt : updateInfo.checkedAt
        };
        syncUpdateAlerts();
        notifyListeners();
        return updateInfo;
    }

    const latest = text(handoff.latestVersion, CURRENT_VERSION);
    const available = isNewer(latest, CURRENT_VERSION);
    const rawStatus = text(handoff.status);
    const status: UpdateStatus =
        rawStatus === "checking" ||
        rawStatus === "downloading" ||
        rawStatus === "verifying" ||
        rawStatus === "installing" ||
        rawStatus === "error"
            ? rawStatus
            : available
              ? "available"
              : "idle";
    updateInfo = {
        updateAvailable: available,
        currentVersion: CURRENT_VERSION,
        latestVersion: latest,
        releaseName: text(handoff.releaseName, latest ? `WhatsForge v${latest}` : ""),
        releaseNotes: text(handoff.releaseNotes),
        releaseUrl: text(handoff.releaseUrl, RELEASES_URL),
        checkedAt: typeof handoff.checkedAt === "number" ? handoff.checkedAt : 0,
        status,
        progress: typeof handoff.progress === "number" ? handoff.progress : 0,
        canOneClickUpdate: typeof readBinding(APPLY_UPDATE_BINDING) === "function",
        error: undefined
    };

    syncUpdateAlerts();
    notifyListeners();
    return updateInfo;
}

export function isInActiveCall(): boolean {
    try {
        const calls = resolve({ byName: "WAWebCallCollection" }).exports as
            | { CallCollection?: { getActiveCall?: () => unknown } }
            | undefined;
        if (calls?.CallCollection?.getActiveCall?.()) return true;
        if (typeof document !== "undefined" && document.querySelector("[data-testid='call-screen']")) {
            return true;
        }
    } catch {
        // Best-effort call check.
    }
    return false;
}

export function checkForUpdates(): boolean {
    const send = readBinding(CHECK_UPDATE_BINDING);
    if (!send) return false;
    updateInfo = { ...updateInfo, status: "checking", error: undefined };
    notifyListeners();
    send("");
    return true;
}

export function applyUpdate(forceDuringCall = false): boolean {
    if (!forceDuringCall && isInActiveCall()) {
        pushAlert({
            id: "ota-call-guard",
            severity: "warning",
            title: "You’re currently on a call",
            message: "Updating restarts WhatsApp. Finish your call first or update right now.",
            actions: [
                {
                    id: "ota-force",
                    label: "Update anyway",
                    primary: true,
                    onClick: () => {
                        clearAlert("ota-call-guard");
                        applyUpdate(true);
                    }
                },
                {
                    id: "ota-wait",
                    label: "Wait until later",
                    onClick: () => clearAlert("ota-call-guard")
                }
            ]
        });
        return false;
    }

    const send = readBinding(APPLY_UPDATE_BINDING);
    if (!send) return false;
    updateInfo = { ...updateInfo, status: "downloading", progress: 5, error: undefined };
    notifyListeners();
    send("");
    return true;
}

export function initUpdaterUi(): void {
    uiInitialized = true;
    (globalThis as Record<PropertyKey, unknown>)[HANDOFF_UPDATED] = () => {
        refreshUpdateInfo();
    };
}

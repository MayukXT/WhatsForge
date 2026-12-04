/**
 * Bridge between the Anti-Revoke / Rewind plugin and the Windows loader's
 * durable `%LOCALAPPDATA%\WhatsForge\rewind\` storage vault.
 */
import { clearAlert, pushAlert } from "../notifications";
import { readHostBinding } from "./host-bridge";
import { requestHost } from "./host-rpc";
import { settingsStore } from "./settings";

export const REWIND_RPC_BINDING = "__whatsforge_rewind_rpc";

export type RewindWarningLevel = "none" | "80" | "95" | "full";
export type RewindMediaMode = "smart" | "full";

export interface RewindVaultStats {
    readonly usedBytes: number;
    readonly limitBytes: number;
    readonly messageCount: number;
    readonly protectedCount: number;
    readonly mediaCount: number;
    readonly mediaMode: RewindMediaMode;
    readonly neverAutoDeleteProtected: boolean;
    readonly normalMediaDays: number;
    readonly warningLevel: RewindWarningLevel;
}

export interface RewindConfigPatch {
    readonly limitBytes?: number;
    readonly mediaMode?: RewindMediaMode;
    readonly neverAutoDeleteProtected?: boolean;
    readonly normalMediaDays?: number;
}

export const GB = 1024 * 1024 * 1024;
export const REWIND_LIMIT_OPTIONS: readonly { value: string; label: string; bytes: number }[] = [
    { value: String(1 * GB), label: "1 GB", bytes: 1 * GB },
    { value: String(2 * GB), label: "2 GB", bytes: 2 * GB },
    { value: String(4 * GB), label: "4 GB", bytes: 4 * GB },
    { value: String(8 * GB), label: "8 GB (Recommended)", bytes: 8 * GB },
    { value: "0", label: "Unlimited", bytes: 0 }
];

const statsListeners = new Set<(stats: RewindVaultStats | null) => void>();
const restoredListeners = new Set<() => void>();
let lastStats: RewindVaultStats | null = null;

function callVault(body: Record<string, unknown>, timeoutMs = 60_000): Promise<Record<string, unknown>> {
    const send = readHostBinding(REWIND_RPC_BINDING);
    if (!send) return Promise.resolve({ ok: false, error: "Windows storage bridge unavailable." });
    return requestHost(send, body, timeoutMs, "Storage request timed out.");
}

export function isRewindVaultAvailable(): boolean {
    return typeof readHostBinding(REWIND_RPC_BINDING) === "function";
}

export function formatStorageBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < GB) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / GB).toFixed(2)} GB`;
}

function openRewindSettings(): void {
    settingsStore.setActiveTab("plugins");
    settingsStore.openPanel();
    const openDetails = (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.focus_plugin")];
    if (typeof openDetails === "function") (openDetails as (id: string) => void)("anti-revoke");
}

export function reportRewindVaultStats(stats: RewindVaultStats | null): void {
    lastStats = stats;
    for (const listener of statsListeners) {
        try {
            listener(stats);
        } catch {
            // Isolated UI subscriber.
        }
    }

    if (!stats || stats.warningLevel === "none" || stats.limitBytes === 0) {
        clearAlert("rewind-storage-warning");
        return;
    }

    const used = formatStorageBytes(stats.usedBytes);
    const limit = formatStorageBytes(stats.limitBytes);
    const isFull = stats.warningLevel === "full";
    const pctLabel = isFull ? "full" : `${stats.warningLevel}% full`;
    pushAlert({
        id: "rewind-storage-warning",
        severity: isFull ? "error" : "warning",
        title: `Rewind history storage is ${pctLabel}`,
        message: `${used} of ${limit} used (${stats.protectedCount} saved deleted/edited items). Back up your history, switch to Unlimited, or raise the limit so nothing stops saving.`,
        actions: [
            {
                id: "open-rewind-storage",
                label: "Storage & backup",
                primary: true,
                onClick: openRewindSettings
            },
            {
                id: "backup-now",
                label: "Back up now",
                onClick: async () => {
                    await exportRewindHistory(true);
                }
            }
        ]
    });
}

export function getCachedRewindStats(): RewindVaultStats | null {
    return lastStats;
}

export function subscribeRewindStats(listener: (stats: RewindVaultStats | null) => void): () => void {
    statsListeners.add(listener);
    return () => {
        statsListeners.delete(listener);
    };
}

export function subscribeRewindRestored(listener: () => void): () => void {
    restoredListeners.add(listener);
    return () => {
        restoredListeners.delete(listener);
    };
}

export async function getRewindStatsResult(): Promise<{
    ok: boolean;
    stats: RewindVaultStats | null;
    error?: string;
}> {
    const res = await callVault({ op: "stats" }, 10_000);
    if (!res.ok || !res.stats) {
        return {
            ok: false,
            stats: null,
            error: typeof res.error === "string" ? res.error : "Could not load Rewind storage details."
        };
    }
    const stats = res.stats as RewindVaultStats;
    reportRewindVaultStats(stats);
    return { ok: true, stats };
}

export async function getRewindStats(): Promise<RewindVaultStats | null> {
    const res = await getRewindStatsResult();
    return res.stats;
}

export async function saveRewindRecord(record: Record<string, unknown>): Promise<RewindVaultStats | null> {
    const res = await callVault({ op: "saveRecord", record }, 45_000);
    if (!res.ok || !res.stats) return null;
    const stats = res.stats as RewindVaultStats;
    reportRewindVaultStats(stats);
    return stats;
}

export async function saveRewindBatch(
    records: readonly Record<string, unknown>[]
): Promise<RewindVaultStats | null> {
    if (records.length === 0) return null;
    const res = await callVault({ op: "saveBatch", records }, 60_000);
    if (!res.ok || !res.stats) return null;
    const stats = res.stats as RewindVaultStats;
    reportRewindVaultStats(stats);
    return stats;
}

export async function listProtectedRewindRecords(): Promise<Record<string, unknown>[]> {
    const res = await callVault({ op: "listProtected" }, 15_000);
    if (!res.ok || !Array.isArray(res.records)) return [];
    return res.records.filter((item): item is Record<string, unknown> =>
        Boolean(item && typeof item === "object")
    );
}

export async function readRewindRecordStatus(id: string): Promise<{
    ok: boolean;
    record: Record<string, unknown> | null;
}> {
    const res = await callVault({ op: "readRecord", id }, 20_000);
    if (!res.ok) return { ok: false, record: null };
    const rec = res.record && typeof res.record === "object" ? (res.record as Record<string, unknown>) : null;
    return { ok: true, record: rec };
}

export async function readRewindRecord(id: string): Promise<Record<string, unknown> | null> {
    const res = await readRewindRecordStatus(id);
    return res.record;
}

export async function updateRewindConfigResult(patch: RewindConfigPatch): Promise<{
    ok: boolean;
    stats: RewindVaultStats | null;
    error?: string;
}> {
    const res = await callVault({ op: "updateConfig", config: patch }, 30_000);
    if (!res.ok || !res.stats) {
        return {
            ok: false,
            stats: null,
            error: typeof res.error === "string" ? res.error : "Could not save storage settings."
        };
    }
    const stats = res.stats as RewindVaultStats;
    reportRewindVaultStats(stats);
    return { ok: true, stats };
}

export async function updateRewindConfig(patch: RewindConfigPatch): Promise<RewindVaultStats | null> {
    const res = await updateRewindConfigResult(patch);
    return res.stats;
}

export async function exportRewindHistory(includeMedia: boolean): Promise<{
    ok: boolean;
    cancelled?: boolean;
    messages?: number;
    mediaFiles?: number;
    error?: string;
}> {
    const res = await callVault({ op: "export", includeMedia }, 10 * 60_000);
    if (!res.ok) {
        return {
            ok: false,
            cancelled: res.cancelled === true,
            ...(typeof res.error === "string" ? { error: res.error } : {})
        };
    }
    const summary = (res.summary as { messages?: number; mediaFiles?: number } | undefined) ?? {};
    pushAlert({
        id: "rewind-backup-done",
        severity: "info",
        title: "Rewind backup saved",
        message: `Backed up ${summary.messages ?? 0} messages${summary.mediaFiles ? ` and ${summary.mediaFiles} saved files` : ""}.`
    });
    return {
        ok: true,
        ...(typeof summary.messages === "number" ? { messages: summary.messages } : {}),
        ...(typeof summary.mediaFiles === "number" ? { mediaFiles: summary.mediaFiles } : {})
    };
}

export async function importRewindHistory(): Promise<{
    ok: boolean;
    cancelled?: boolean;
    importedMessages?: number;
    importedMedia?: number;
    error?: string;
}> {
    const res = await callVault({ op: "import" }, 10 * 60_000);
    if (!res.ok) {
        return {
            ok: false,
            cancelled: res.cancelled === true,
            ...(typeof res.error === "string" ? { error: res.error } : {})
        };
    }
    const summary =
        (res.summary as {
            importedMessages?: number;
            importedMedia?: number;
            stats?: RewindVaultStats;
        }) ?? {};
    if (summary.stats) reportRewindVaultStats(summary.stats);
    for (const listener of [...restoredListeners]) {
        try {
            listener();
        } catch {
            // Isolated UI/plugin subscriber.
        }
    }
    pushAlert({
        id: "rewind-restore-done",
        severity: "info",
        title: "Rewind backup restored",
        message: `Restored ${summary.importedMessages ?? 0} messages${summary.importedMedia ? ` and ${summary.importedMedia} saved files` : ""}.`
    });
    return {
        ok: true,
        ...(typeof summary.importedMessages === "number"
            ? { importedMessages: summary.importedMessages }
            : {}),
        ...(typeof summary.importedMedia === "number" ? { importedMedia: summary.importedMedia } : {})
    };
}

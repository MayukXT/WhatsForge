import {
    definePlugin,
    getRewindStats,
    isRewindVaultAvailable,
    subscribeRewindRestored
} from "@whatsforge/core";
import type { StoredAttachment } from "./history";
import { alternateId, captureMessages, hookEarlyIngestion, hookRevokes } from "./ingestion";
import { mediaCapture } from "./media";
import { createRamStore, historyPolicies, initDb, pruneExpiredHistory, retentionDays } from "./store";
import { closeCard, closeDrawer, hookBubbleDecorations, injectStyles, showRevokeToast } from "./ui";

/**
 * Anti-Revoke & Message Edit History.
 *
 * Captures message metadata, text, and media synchronously in RAM at arrival
 * before persistence or native mutations, survives "Delete for Everyone"
 * mid-download, persists in IndexedDB (`whatsforge_anti_revoke_v1`), and
 * renders an in-chat Rewind button with live-updating attachment cards.
 */
let refreshHistoryPolicy: ((immediate?: boolean) => void) | undefined;
let refreshBubbleDecorations: (() => void) | undefined;

export default definePlugin({
    id: "anti-revoke",
    name: "Anti-revoke & edit history",
    description: "Recover deleted messages and inspect edit history with in-chat rewind badges.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "utility",
    tags: ["deleted", "edited", "rewind", "history", "anti-revoke", "recovery"],
    searchTerms: ["deleted messages", "unsent", "edit history", "anti-revoke", "recover", "revoked"],
    permissions: ["ui", "messages:read", "messages:store"],
    caveat: "Keeps recent messages, edits, stickers, and media up to 64 MB per file inside Rewind Storage (8 GB by default, adjustable up to Unlimited). Messages deleted before turning this on cannot be recovered.",

    compatibility: ctx => {
        const mod = ctx.alias("messages");
        // Allow startup at document_start before WAWebMsgCollection executes so
        // lower-level DB/offline pipeline hooks bind ahead of offline resume.
        if (mod && !mod.MsgCollection) return "WhatsApp's message collection is unavailable";
        return true;
    },

    settings: {
        retainMedia: {
            type: "boolean",
            label: "Save photos, stickers, and files for Rewind",
            hint: "Keeps a copy of incoming photos, stickers, and files up to 64 MB each so you can still view them if deleted.",
            default: true
        },
        showDeletedInChat: {
            type: "boolean",
            label: "Show Rewind on deleted messages",
            hint: "Adds a Rewind button at the end of deleted message bubbles.",
            default: true
        },
        showEditedInChat: {
            type: "boolean",
            label: "Show Rewind on edited messages",
            hint: "Adds a Rewind button at the end of edited message bubbles.",
            default: true
        },
        autoRevealDeleted: {
            type: "boolean",
            label: "Auto-reveal deleted message text",
            hint: "Shows the last saved text before deletion directly inside deleted bubbles.",
            default: false
        },
        notifyOnRevoke: {
            type: "boolean",
            label: "Notify when a message is deleted",
            hint: "Displays a subtle quiet toast if a message is deleted while in chat.",
            default: true
        },
        retentionDays: {
            type: "slider",
            label: "Keep history for",
            hint: "Removes older saved browser history after this many days. Windows Rewind storage uses its own limits under Rewind Storage below.",
            default: 30,
            min: 1,
            max: 365,
            step: 1,
            unit: "days"
        }
    },

    start(ctx) {
        let store: IDBDatabase | null = null;
        let stopped = false;
        let dbResolved = false;
        let resolveDbReady!: (opened: IDBDatabase | null) => void;
        const dbReady = new Promise<IDBDatabase | null>(resolve => {
            resolveDbReady = opened => {
                if (dbResolved) return;
                dbResolved = true;
                resolve(opened);
            };
        });

        const triggerRefresh = () => refreshBubbleDecorations?.();
        const recentHistoryIds = new Set<string>();
        let retryMissingMedia: ((id: string, attachment: StoredAttachment) => void) | undefined;
        const ram = createRamStore(
            ctx,
            () => stopped,
            dbReady,
            id => alternateId(ctx, id),
            triggerRefresh,
            (id, attachment) => retryMissingMedia?.(id, attachment)
        );
        const media = mediaCapture(ctx, (id, attachment) => {
            ram.upsert(
                id,
                existing =>
                    existing
                        ? {
                              ...existing,
                              updatedAt: Math.max(existing.updatedAt, Date.now()),
                              attachment
                          }
                        : undefined,
                "live"
            );
            ram.schedulePrune(false);
        });
        retryMissingMedia = (id, attachment) => media.retryFromDescriptor(id, attachment);
        const unsubRestored = subscribeRewindRestored(() => {
            if (!stopped) void ram.rehydrateFromVault();
        });

        const capture = captureMessages(ctx, ram, media, recentHistoryIds, triggerRefresh, showRevokeToast);
        hookEarlyIngestion(ctx, capture, ram, media, recentHistoryIds, triggerRefresh);
        hookRevokes(ctx, capture, ram, media);

        if (typeof document !== "undefined") {
            injectStyles(ctx);
            const refresh = hookBubbleDecorations(ctx, () => store, ram, media);
            refreshBubbleDecorations = refresh;
            ctx.dispose(() => {
                if (refreshBubbleDecorations === refresh) refreshBubbleDecorations = undefined;
            });
        }

        ctx.dispose(() => {
            stopped = true;
            unsubRestored();
            resolveDbReady(null);
            ram.dispose();
            store?.close();
            store = null;
            closeCard();
            closeDrawer();
        });

        initDb(ctx)
            .then(opened => {
                if (stopped) {
                    opened?.close();
                    resolveDbReady(null);
                    return;
                }
                if (!opened) {
                    ctx.log.warn("history database unavailable; keeping RAM-only capture active");
                    resolveDbReady(null);
                    return;
                }
                store = opened;
                historyPolicies.set(opened, ctx);

                let appliedDays = retentionDays(ctx);
                let pruneTimer: ReturnType<typeof setTimeout> | undefined;
                const runPrune = () => {
                    appliedDays = retentionDays(ctx);
                    pruneExpiredHistory(opened, appliedDays);
                };
                const schedulePolicyCheck = (immediate = false) => {
                    const nextDays = retentionDays(ctx);
                    if (immediate || nextDays >= appliedDays) {
                        clearTimeout(pruneTimer);
                        pruneTimer = undefined;
                        runPrune();
                        return;
                    }
                    // Debounce shrinking retention so dragging the slider doesn't wipe history mid-adjustment.
                    clearTimeout(pruneTimer);
                    pruneTimer = setTimeout(() => {
                        pruneTimer = undefined;
                        if (!stopped) runPrune();
                    }, 1500);
                };
                refreshHistoryPolicy = schedulePolicyCheck;
                ctx.interval(() => schedulePolicyCheck(true), 5 * 60_000);
                ctx.dispose(() => {
                    clearTimeout(pruneTimer);
                    pruneTimer = undefined;
                    historyPolicies.delete(opened);
                    if (refreshHistoryPolicy === schedulePolicyCheck) refreshHistoryPolicy = undefined;
                });

                ram.attachDb(opened);
                runPrune();
                if (isRewindVaultAvailable()) {
                    void getRewindStats();
                }
                resolveDbReady(opened);
                refreshBubbleDecorations?.();
            })
            .catch(err => {
                if (!stopped) {
                    ctx.log.warn("history storage initialization failed; keeping RAM store active", err);
                }
                resolveDbReady(null);
            });
    },

    settingsChanged(ctx) {
        refreshHistoryPolicy?.();
        closeCard();
        closeDrawer();
        document.querySelectorAll(".wf-revealed-text").forEach(element => {
            element.remove();
        });

        const showDeleted = ctx.settings.showDeletedInChat === true;
        const showEdited = ctx.settings.showEditedInChat === true;
        for (const badge of document.querySelectorAll<HTMLElement>(".wf-rewind-badge")) {
            const deleted = badge.classList.contains("wf-rewind-badge--deleted");
            if ((deleted && showDeleted) || (!deleted && showEdited)) continue;
            const bubble = badge.closest<HTMLElement>("div[data-id]");
            if (bubble) delete bubble.dataset.wfRewindDecorated;
            (badge.closest(".wf-rewind-action") ?? badge).remove();
        }

        if (ctx.settings.autoRevealDeleted === true) {
            refreshBubbleDecorations?.();
        }
    }
});

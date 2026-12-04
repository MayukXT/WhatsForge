import type { PluginContext } from "@whatsforge/core";
import { asWid } from "../shared/identity";
import { type ChatMessageIndex, canonicalMessageId, findMessage } from "../shared/message-model";
import { isSerializedMessageId, jidOf, serializeKey } from "../shared/safety";
import {
    attachmentFromRevoked,
    attachmentOf,
    isEditProtocolMsg,
    isRevokeProtocolMsg,
    mediaDescriptorOf,
    messageText,
    type StoredAttachment
} from "./history";
import type { MediaCaptureHandle } from "./media";
import { attachmentsEqual, mergeAttachments, type RamStore, trimRevisions } from "./store";

export type CaptureFn = (
    msg: Record<string, unknown>,
    options?: { edited?: boolean; source?: "live" | "seed" | "offline" | "revoke" }
) => void;

const DB_RESCUE_TIMEOUT_MS = 1500;

export function alternateId(ctx: PluginContext, id: string): string | undefined {
    if (!isSerializedMessageId(id)) return undefined;
    try {
        const lid = ctx.alias("lidMigration") as
            | { getAlternateMsgKey?: (key: unknown) => unknown }
            | undefined;
        const keys = ctx.alias("msgKey") as
            | {
                  default?: { fromString?: (value: string) => unknown };
                  MsgKey?: { fromString?: (value: string) => unknown };
              }
            | undefined;
        const fromString = keys?.default?.fromString ?? keys?.MsgKey?.fromString;
        if (typeof lid?.getAlternateMsgKey !== "function" || typeof fromString !== "function") {
            return undefined;
        }
        const alt = lid.getAlternateMsgKey(fromString(id));
        const serialized = serializeKey(alt);
        return isSerializedMessageId(serialized) && serialized !== id ? serialized : undefined;
    } catch {
        return undefined;
    }
}

function editTimestampOf(msg: Record<string, unknown>): number {
    const rawTs = Number(msg.latestEditSenderTimestampMs ?? msg.t ?? 0);
    return Number.isFinite(rawTs) && rawTs > 0 ? rawTs : 0;
}

function pushEditRevision(
    record: {
        isEdited: boolean;
        updatedAt: number;
        originalText: string;
        currentText: string;
        revisions: { text: string; timestamp: number }[];
    },
    text: string,
    editTs: number
): void {
    record.isEdited = true;
    record.updatedAt = Math.max(record.updatedAt, editTs);
    record.revisions.push({ text, timestamp: editTs });
    if (record.revisions.length > 2) {
        const [orig, ...rest] = record.revisions;
        if (rest.every(r => r.timestamp > 0)) {
            rest.sort((a, b) => a.timestamp - b.timestamp);
            const ordered = [orig!];
            for (const rev of rest) {
                if (ordered.at(-1)!.text !== rev.text) ordered.push(rev);
            }
            record.revisions = ordered;
        }
    }
    trimRevisions(record.revisions);
    record.originalText = record.revisions[0]!.text;
    record.currentText = record.revisions.at(-1)!.text;
}

export function sameLogicalChat(a: string, b: string, ctx: PluginContext): boolean {
    if (a === b) return true;
    try {
        const lidUtils = ctx.alias("lidMigration") as
            | { toCommonAddressingMode?: (x: unknown, y: unknown) => [unknown, unknown] }
            | undefined;
        if (typeof lidUtils?.toCommonAddressingMode === "function") {
            const leftWid = asWid(ctx, a);
            const rightWid = asWid(ctx, b);
            let pair: [unknown, unknown] | undefined;
            try {
                pair = lidUtils.toCommonAddressingMode(leftWid, rightWid);
            } catch {
                if (leftWid !== a || rightWid !== b) {
                    pair = lidUtils.toCommonAddressingMode(a, b);
                }
            }
            if (Array.isArray(pair)) {
                const l = jidOf(pair[0]) || String(pair[0]);
                const r = jidOf(pair[1]) || String(pair[1]);
                return Boolean(l && l === r);
            }
        }
    } catch {
        // Ignore private addressing conversion mismatches.
    }
    return false;
}

export function historyMessageId(ctx: PluginContext, msg: Record<string, unknown>, ram?: RamStore): string {
    const current = ctx.messageId(msg) || serializeKey(msg.id);
    const original = msg.type === "revoked" ? serializeKey(msg.protocolMessageKey) : "";

    if (isSerializedMessageId(original)) {
        if (ram?.has(original)) return original;
        if (isSerializedMessageId(current)) {
            const origParts = original.split("_");
            const curParts = current.split("_");
            if (
                origParts[0] === curParts[0] &&
                (origParts[1] === curParts[1] || sameLogicalChat(origParts[1]!, curParts[1]!, ctx))
            ) {
                return original;
            }
        } else {
            return original;
        }
    }
    return current;
}

export function bubbleLookupId(
    ctx: PluginContext,
    bubble: HTMLElement,
    ram: RamStore,
    model?: Record<string, unknown>,
    chat?: Record<string, unknown>,
    index?: ChatMessageIndex
): string {
    const domId = bubble.dataset.id || "";
    if (!domId) return "";
    const resolvedModel = model ?? findMessage(ctx, domId, chat, index);
    if (resolvedModel) {
        const resolved = historyMessageId(ctx, resolvedModel, ram);
        if (resolved) return resolved;
    }
    if (isSerializedMessageId(domId)) return domId;
    const byMid = ram.resolveByMid(domId);
    if (byMid) return byMid;
    return canonicalMessageId(ctx, domId, chat, index);
}

export function captureMessages(
    ctx: PluginContext,
    ram: RamStore,
    media: MediaCaptureHandle,
    recentHistoryIds: Set<string>,
    onRevokeVisualUpdate: () => void,
    notifyRevoke: (text: string) => void
): CaptureFn {
    const resolveMmsType = () =>
        (
            ctx.alias("mmsMediaTypes") as
                | { getMsgMediaType?: (m: Record<string, unknown>) => string }
                | undefined
        )?.getMsgMediaType;

    const capture: CaptureFn = (msg, options = {}) => {
        if (msg.type === "revoked" || msg.type === "protocol") return;
        const edited =
            options.edited === true ||
            Boolean(msg.latestEditMsgKey) ||
            Boolean(msg.latestEditSenderTimestampMs);
        const id = historyMessageId(ctx, msg, ram);
        const baseAttachment = attachmentOf(msg);
        const text = messageText(msg);
        if (!isSerializedMessageId(id) || (!text && !baseAttachment)) return;

        let attachment = baseAttachment;
        if (attachment && ctx.settings.retainMedia !== false) {
            const desc = media.getDescriptor(id) ?? mediaDescriptorOf(msg, attachment, resolveMmsType());
            if (desc) attachment = { ...attachment, descriptor: desc };
        }

        const now = Date.now();
        const createdAt = typeof msg.t === "number" ? msg.t * 1000 : now;
        const isHistorical =
            msg.isNewMsg === false ||
            (typeof msg.t === "number" && msg.t > 0 && now - createdAt > 5 * 60_000);
        const source = options.source ?? (recentHistoryIds.delete(id) || isHistorical ? "seed" : "live");
        const rawEditTs = Number(msg.latestEditSenderTimestampMs);
        const editTs = Number.isFinite(rawEditTs) && rawEditTs > 0 ? rawEditTs : now;
        let recordedNewEdit = false;

        ram.upsert(
            id,
            existing => {
                if (!existing) {
                    return {
                        id,
                        chatId: id.split("_")[1]!,
                        sender: jidOf(msg.author) || jidOf(msg.from) || jidOf(id.split("_")[3]),
                        originalText: text,
                        currentText: text,
                        isDeleted: false,
                        isEdited: edited,
                        createdAt,
                        updatedAt: now,
                        ...(attachment ? { attachment } : {}),
                        revisions: [{ text, timestamp: now }]
                    };
                }
                // Never reset history or resurrect a deleted message from late hydration.
                if (existing.isDeleted) return;

                let changed = false;
                if (attachment) {
                    const merged = mergeAttachmentIfChanged(existing.attachment, attachment);
                    if (merged) {
                        existing.attachment = merged;
                        changed = true;
                    }
                }
                if (edited && existing.currentText !== text) {
                    pushEditRevision(existing, text, editTs);
                    changed = true;
                    recordedNewEdit = true;
                } else if (edited && !existing.isEdited) {
                    existing.isEdited = true;
                    changed = true;
                    recordedNewEdit = true;
                }
                return changed ? existing : undefined;
            },
            source === "seed" ? "seed" : "live"
        );

        if (recordedNewEdit) onRevokeVisualUpdate();

        if (attachment) {
            media(id, msg, attachment, { source });
        }
    };

    ctx.onMessage("added", msg => capture(msg));
    ctx.onMessage("edited", msg => capture(msg, { edited: true, source: "live" }));

    ctx.onMessage("revoked", msg => {
        const id = historyMessageId(ctx, msg, ram);
        if (!isSerializedMessageId(id)) return;

        // Protect any active download and rescue RAM/cache/descriptor bytes immediately.
        const stored = ram.get(id);
        media.onRevoke(stored?.id ?? id, msg, stored?.attachment);

        if (!ram.has(id)) {
            const recoveredAttachment = attachmentFromRevoked(msg);
            if (recoveredAttachment) {
                const now = Date.now();
                const desc = mediaDescriptorOf(msg, recoveredAttachment, resolveMmsType());
                const withDesc = desc ? { ...recoveredAttachment, descriptor: desc } : recoveredAttachment;
                ram.upsert(
                    id,
                    existing =>
                        existing ?? {
                            id,
                            chatId: id.split("_")[1]!,
                            sender:
                                jidOf(msg.author) ||
                                jidOf(msg.revokeSender) ||
                                jidOf(msg.from) ||
                                jidOf(id.split("_")[3]),
                            originalText: "",
                            currentText: "",
                            isDeleted: true,
                            isEdited: false,
                            createdAt: typeof msg.t === "number" ? msg.t * 1000 : now,
                            updatedAt: now,
                            deletedAt: now,
                            attachment: withDesc,
                            revisions: [{ text: "", timestamp: now }]
                        },
                    "live"
                );
                media(id, msg, withDesc, { source: "revoke" });
            }
        }

        const existedInRam = ram.has(id);
        const marked = ram.markDeleted(id);
        if (ctx.settings.notifyOnRevoke === true) {
            if (marked || existedInRam) {
                notifyRevoke("Message was deleted in this chat");
            } else {
                notifyRevoke("A message was deleted, before WhatsForge saw it");
            }
        }
        onRevokeVisualUpdate();
    });

    const seededCollections = new WeakSet<object>();
    const seedCollection = (mod: Record<string, unknown> | undefined) => {
        const collection = mod?.MsgCollection as
            | { getModelsArray?: () => Record<string, unknown>[]; models?: Record<string, unknown>[] }
            | undefined;
        if (!collection || seededCollections.has(collection)) return;
        seededCollections.add(collection);
        const loaded = collection.getModelsArray?.() ?? collection.models;
        if (!Array.isArray(loaded)) return;
        for (const msg of loaded) {
            if (msg?.type === "revoked") {
                const origId = historyMessageId(ctx, msg, ram);
                if (isSerializedMessageId(origId)) ram.markDeleted(origId);
            } else {
                capture(msg, { source: "seed" });
            }
        }
    };

    // Seed already-hydrated models now (if MsgCollection is loaded) or as soon as
    // WAWebMsgCollection executes when anti-revoke started at document_start.
    seedCollection(ctx.alias("messages") as Record<string, unknown> | undefined);
    ctx.onModule?.("WAWebMsgCollection", exports => seedCollection(exports));

    return capture;
}

function mergeAttachmentIfChanged(
    existing: StoredAttachment | undefined,
    incoming: StoredAttachment
): StoredAttachment | undefined {
    const merged = mergeAttachments(existing, incoming);
    if (merged && !attachmentsEqual(merged, existing)) {
        return merged;
    }
    return undefined;
}

interface BatchHelpers {
    inspectBatch: (items: unknown[], source: "live" | "seed" | "offline") => void;
    recordEditProtocol: (msg: Record<string, unknown>) => void;
    triggerRevokeForKey: (keyValue: unknown, sourceMsg?: Record<string, unknown>) => void;
    collectMissingKeys: (rawKeys: unknown[]) => string[];
    rescueMissingFromNativeDb: (missingKeys: string[], markDeleted: boolean) => Promise<void>;
}

function createBatchHelpers(
    ctx: PluginContext,
    capture: CaptureFn,
    ram: RamStore,
    media: MediaCaptureHandle,
    recentHistoryIds: Set<string>,
    onVisualUpdate?: () => void
): BatchHelpers {
    let cachedDbMsgUtils = ctx.alias("dbMsgUtils") as Record<string, unknown> | undefined;
    ctx.onModule?.("WAWebDBMsgUtils", exports => {
        cachedDbMsgUtils = exports;
    });

    const recordEditProtocol = (msg: Record<string, unknown>) => {
        const targetId = serializeKey(msg.protocolMessageKey);
        if (!isSerializedMessageId(targetId)) return;
        const nextText = messageText(msg);
        const rawTs = Number(msg.latestEditSenderTimestampMs);
        const ts = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : Date.now();
        let recorded = false;
        ram.upsert(
            targetId,
            existing => {
                if (!existing || existing.isDeleted) return undefined;
                if (!nextText && !existing.attachment && !attachmentOf(msg)) return undefined;
                if (existing.currentText === nextText) return undefined;
                pushEditRevision(existing, nextText, ts);
                recorded = true;
                return existing;
            },
            "live"
        );
        if (recorded) onVisualUpdate?.();
    };

    const triggerRevokeForKey = (keyValue: unknown, sourceMsg?: Record<string, unknown>) => {
        const targetId = serializeKey(keyValue);
        if (!isSerializedMessageId(targetId)) return;
        const stored = ram.get(targetId);
        media.onRevoke(stored?.id ?? targetId, sourceMsg, stored?.attachment);
        ram.markDeleted(targetId);
    };

    const inspectBatch = (items: unknown[], source: "live" | "seed" | "offline") => {
        const deferredRevokes: Record<string, unknown>[] = [];
        const deferredEdits: Record<string, unknown>[] = [];
        for (const item of items) {
            if (!item || typeof item !== "object") continue;
            const msg = item as Record<string, unknown>;
            if (isRevokeProtocolMsg(msg)) {
                deferredRevokes.push(msg);
                continue;
            }
            if (isEditProtocolMsg(msg)) {
                deferredEdits.push(msg);
                continue;
            }
            if (msg.type === "revoked") {
                const revokedId = historyMessageId(ctx, msg, ram);
                if (isSerializedMessageId(revokedId)) triggerRevokeForKey(revokedId, msg);
                continue;
            }
            if (source === "seed") {
                const id = serializeKey(msg.id);
                if (isSerializedMessageId(id)) {
                    recentHistoryIds.add(id);
                    if (recentHistoryIds.size > 5_000) {
                        recentHistoryIds.delete(recentHistoryIds.values().next().value!);
                    }
                }
            }
            capture(msg, { source });
        }
        // Apply edits chronologically and revokes only after all originals are captured.
        if (deferredEdits.length > 1) {
            deferredEdits.sort((a, b) => editTimestampOf(a) - editTimestampOf(b));
        }
        for (const edit of deferredEdits) recordEditProtocol(edit);
        for (const revoke of deferredRevokes) triggerRevokeForKey(revoke.protocolMessageKey, revoke);
    };

    const collectMissingKeys = (rawKeys: unknown[]): string[] => {
        const missing = new Set<string>();
        for (const raw of rawKeys) {
            const id = serializeKey(raw);
            if (!isSerializedMessageId(id) || ram.has(id)) continue;
            missing.add(id);
            const alt = alternateId(ctx, id);
            if (alt && !ram.has(alt)) missing.add(alt);
        }
        return [...missing];
    };

    const rescueMissingFromNativeDb = async (missingKeys: string[], markDeleted: boolean): Promise<void> => {
        if (missingKeys.length === 0) return;
        const dbUtils = (cachedDbMsgUtils ?? ctx.alias("dbMsgUtils")) as
            | { getMsgsByMsgKey?: (keys: string[]) => Promise<unknown> }
            | undefined;
        if (typeof dbUtils?.getMsgsByMsgKey !== "function") return;
        let rescueTimer: ReturnType<typeof setTimeout> | undefined;
        try {
            const rows = await Promise.race([
                dbUtils.getMsgsByMsgKey(missingKeys),
                new Promise<undefined>(resolve => {
                    rescueTimer = setTimeout(() => resolve(undefined), DB_RESCUE_TIMEOUT_MS);
                })
            ]);
            if (!Array.isArray(rows)) return;
            for (const item of rows) {
                if (!item || typeof item !== "object") continue;
                const row = item as Record<string, unknown>;
                if (row.type === "revoked" || row.type === "protocol") continue;
                capture(row, { source: markDeleted ? "revoke" : "offline" });
                if (markDeleted) {
                    const capturedId = historyMessageId(ctx, row, ram);
                    if (isSerializedMessageId(capturedId)) triggerRevokeForKey(capturedId, row);
                }
            }
        } catch {
            // Never obstruct WhatsApp's native DB revoke/edit transaction.
        } finally {
            if (rescueTimer !== undefined) clearTimeout(rescueTimer);
        }
    };

    return {
        inspectBatch,
        recordEditProtocol,
        triggerRevokeForKey,
        collectMissingKeys,
        rescueMissingFromNativeDb
    };
}

function bindCollectionHooks(
    ctx: PluginContext,
    wrappedTargets: WeakSet<object>,
    helpers: BatchHelpers
): void {
    const bindCollection = (mod: Record<string, unknown> | undefined) => {
        const store = mod?.MsgCollection as Record<string, unknown> | undefined;
        if (!store || wrappedTargets.has(store)) return;
        wrappedTargets.add(store);
        if (typeof store.processMultipleMessages !== "function") return;
        ctx.wrap(
            store,
            "processMultipleMessages",
            (original, ...args) => {
                try {
                    const msgObjs = args[1];
                    const meta = args[2] as { isHistory?: boolean } | undefined;
                    if (Array.isArray(msgObjs)) {
                        helpers.inspectBatch(msgObjs, meta?.isHistory === true ? "seed" : "live");
                    }
                } catch {
                    // Never obstruct WhatsApp's native message batch processing.
                }
                return original(...args);
            },
            "antiRevoke.msgCollection.processMultipleMessages"
        );
    };

    const unwrapMsgField = (entries: unknown[]) =>
        entries.map(entry =>
            entry && typeof entry === "object" && "msg" in entry
                ? (entry as Record<string, unknown>).msg
                : entry
        );

    const bindBridgeApi = (mod: Record<string, unknown> | undefined) => {
        const bridge = mod?.MsgBridgeApi as Record<string, unknown> | undefined;
        if (!bridge || wrappedTargets.has(bridge)) return;
        wrappedTargets.add(bridge);
        for (const method of ["updateMessageUI", "updateMessagesUI", "processMultipleMessages"]) {
            if (typeof bridge[method] !== "function") continue;
            ctx.wrap(
                bridge,
                method,
                (original, ...args) => {
                    try {
                        const payload = args[0] as Record<string, unknown> | unknown[] | undefined;
                        if (Array.isArray(payload)) {
                            helpers.inspectBatch(unwrapMsgField(payload), "live");
                        } else if (payload && typeof payload === "object") {
                            if (payload.msg && typeof payload.msg === "object") {
                                helpers.inspectBatch([payload.msg], "live");
                            }
                            if (Array.isArray(payload.msgs)) {
                                helpers.inspectBatch(payload.msgs, "live");
                            }
                            if (Array.isArray(payload.messages)) {
                                helpers.inspectBatch(unwrapMsgField(payload.messages), "live");
                            }
                            if (Array.isArray(payload.updates)) {
                                helpers.inspectBatch(unwrapMsgField(payload.updates), "live");
                            }
                            if (Array.isArray(payload.msgObjs)) {
                                const meta = payload.meta as { isHistory?: boolean } | undefined;
                                helpers.inspectBatch(
                                    payload.msgObjs,
                                    meta?.isHistory === true ? "seed" : "live"
                                );
                            }
                        }
                    } catch {
                        // Never interfere with native bridge calls.
                    }
                    return original(...args);
                },
                `antiRevoke.msgBridgeApi.${method}`
            );
        }
    };

    bindCollection(ctx.alias("messages") as Record<string, unknown> | undefined);
    bindBridgeApi(ctx.alias("msgBridgeApi") as Record<string, unknown> | undefined);
    ctx.onModule?.("WAWebMsgCollection", exports => bindCollection(exports));
    ctx.onModule?.("WAWebMsgBridgeApi", exports => bindBridgeApi(exports));
}

function bindOfflineResumeHooks(
    ctx: PluginContext,
    wrappedTargets: WeakSet<object>,
    ram: RamStore,
    helpers: BatchHelpers
): void {
    const bindRenderableProcess = (mod: Record<string, unknown> | undefined) => {
        if (!mod || wrappedTargets.has(mod) || typeof mod.processRenderableMessages !== "function") return;
        wrappedTargets.add(mod);
        ctx.wrap(
            mod,
            "processRenderableMessages",
            (original, ...args) => {
                try {
                    const msgs = args[0];
                    const info = args[1] as { offline?: unknown } | undefined;
                    if (Array.isArray(msgs)) {
                        helpers.inspectBatch(msgs, info?.offline != null ? "offline" : "live");
                    }
                } catch {
                    // Never obstruct incoming message processing.
                }
                return original(...args);
            },
            "antiRevoke.renderableMsgProcess"
        );
    };

    const bindFilterAndReplace = (mod: Record<string, unknown> | undefined) => {
        if (!mod || wrappedTargets.has(mod) || typeof mod.filterAndReplaceMessages !== "function") return;
        wrappedTargets.add(mod);
        ctx.wrap(
            mod,
            "filterAndReplaceMessages",
            (original, ...args) => {
                try {
                    const msgs = args[0];
                    if (Array.isArray(msgs)) {
                        // Capture originals before an earlier orphan revoke turns them into tombstones.
                        helpers.inspectBatch(msgs, "offline");
                    }
                } catch {
                    // Never interfere with orphan revoke filtering.
                }
                const result = original(...args) as { then?: (...cb: unknown[]) => unknown } | undefined;
                if (result && typeof result.then === "function") {
                    return Promise.resolve(result).then(filtered => {
                        try {
                            const newMsgs = (filtered as { newMsgs?: unknown[] } | undefined)?.newMsgs;
                            if (Array.isArray(newMsgs)) {
                                for (const item of newMsgs) {
                                    if (!item || typeof item !== "object") continue;
                                    const msg = item as Record<string, unknown>;
                                    if (msg.type === "revoked") {
                                        const origId = historyMessageId(ctx, msg, ram);
                                        if (isSerializedMessageId(origId)) {
                                            helpers.triggerRevokeForKey(origId, msg);
                                        }
                                    }
                                }
                            }
                        } catch {
                            // Ignore post-filter observation errors.
                        }
                        return filtered;
                    });
                }
                return result;
            },
            "antiRevoke.filterAndReplaceMessages"
        );
    };

    const bindProcessorCache = (mod: Record<string, unknown> | undefined) => {
        const cache = mod?.messageProcessorCache as Record<string, unknown> | undefined;
        if (!cache || wrappedTargets.has(cache) || typeof cache.addMessages !== "function") return;
        wrappedTargets.add(cache);
        ctx.wrap(
            cache,
            "addMessages",
            (original, ...args) => {
                try {
                    const entries = args[0];
                    const flushImmediately = args[1] === true;
                    if (Array.isArray(entries)) {
                        const msgs: unknown[] = [];
                        for (const entry of entries) {
                            if (entry && typeof entry === "object" && "msg" in entry) {
                                const msg = (entry as Record<string, unknown>).msg;
                                if (msg && typeof msg === "object") msgs.push(msg);
                            }
                        }
                        if (msgs.length > 0) {
                            helpers.inspectBatch(msgs, flushImmediately ? "live" : "offline");
                        }
                    }
                } catch {
                    // Never obstruct message processor cache writes.
                }
                return original(...args);
            },
            "antiRevoke.msgProcessorCache.addMessages"
        );
    };

    bindRenderableProcess(ctx.alias("renderableMsgProcess") as Record<string, unknown> | undefined);
    bindFilterAndReplace(ctx.alias("filterAndReplaceMessages") as Record<string, unknown> | undefined);
    bindProcessorCache(ctx.alias("msgProcessorCache") as Record<string, unknown> | undefined);
    ctx.onModule?.("WAWebMessageProcessRenderable", exports => bindRenderableProcess(exports));
    ctx.onModule?.("WAWebApiFilterAndReplaceMessages", exports => bindFilterAndReplace(exports));
    ctx.onModule?.("WAWebMessageProcessorCache", exports => bindProcessorCache(exports));
}

function bindNativeDbHooks(
    ctx: PluginContext,
    wrappedTargets: WeakSet<object>,
    ram: RamStore,
    helpers: BatchHelpers
): void {
    const seenDbRevokeBatches = new WeakSet<object>();
    const seenDbEditBatches = new WeakSet<object>();

    const bindStoreMsgs = (mod: Record<string, unknown> | undefined) => {
        if (!mod || wrappedTargets.has(mod)) return;
        wrappedTargets.add(mod);
        if (typeof mod.storeMsgs === "function") {
            ctx.wrap(
                mod,
                "storeMsgs",
                (original, ...args) => {
                    try {
                        const msgs = args[0];
                        if (Array.isArray(msgs)) helpers.inspectBatch(msgs, "offline");
                    } catch {
                        // Never obstruct bulk DB writes.
                    }
                    return original(...args);
                },
                "antiRevoke.storeMsgs"
            );
        }
        if (typeof mod.processOfflineRevokes === "function") {
            ctx.wrap(
                mod,
                "processOfflineRevokes",
                (original, ...args) => {
                    try {
                        const revokes = args[0];
                        if (Array.isArray(revokes)) {
                            for (const item of revokes) {
                                if (!item || typeof item !== "object") continue;
                                const msg = item as Record<string, unknown>;
                                if (msg.protocolMessageKey) {
                                    helpers.triggerRevokeForKey(msg.protocolMessageKey, msg);
                                }
                            }
                        }
                    } catch {
                        // Never obstruct offline revoke persistence.
                    }
                    return original(...args);
                },
                "antiRevoke.storeMsgs.processOfflineRevokes"
            );
        }
    };

    const bindDbRevokeMsgs = (mod: Record<string, unknown> | undefined) => {
        if (!mod || wrappedTargets.has(mod)) return;
        wrappedTargets.add(mod);
        for (const method of ["processRevokeMsgs", "processRevokeMsgsAndGetCleanupEligibleKeys"]) {
            if (typeof mod[method] !== "function") continue;
            ctx.wrap(
                mod,
                method,
                (original, ...args) => {
                    const revokes = args[0];
                    if (!Array.isArray(revokes) || revokes.length === 0 || seenDbRevokeBatches.has(revokes)) {
                        return original(...args);
                    }
                    seenDbRevokeBatches.add(revokes);

                    const rawKeys: unknown[] = [];
                    for (const entry of revokes) {
                        if (entry && typeof entry === "object") {
                            const key = (entry as Record<string, unknown>).revokeMsgKey;
                            if (key != null) rawKeys.push(key);
                        }
                    }

                    // Already captured in RAM: mark deleted synchronously with zero async delay.
                    const missing = helpers.collectMissingKeys(rawKeys);
                    for (const key of rawKeys) {
                        const id = serializeKey(key);
                        if (isSerializedMessageId(id) && ram.has(id)) {
                            helpers.triggerRevokeForKey(id);
                        }
                    }
                    if (missing.length === 0) {
                        return original(...args);
                    }

                    // Rescue older/unopened-chat originals from WhatsApp's IndexedDB before overwrite.
                    return helpers.rescueMissingFromNativeDb(missing, true).then(() => {
                        try {
                            for (const key of rawKeys) helpers.triggerRevokeForKey(key);
                        } catch {
                            // Never obstruct native DB revoke completion.
                        }
                        return original(...args);
                    });
                },
                `antiRevoke.dbProcessRevokeMsgs.${method}`
            );
        }
    };

    const bindDbEditMsgs = (mod: Record<string, unknown> | undefined) => {
        if (!mod || wrappedTargets.has(mod)) return;
        wrappedTargets.add(mod);
        for (const method of ["processEditProtocolMsgs", "processEditProtocolMsgsWithOutcomes"]) {
            if (typeof mod[method] !== "function") continue;
            ctx.wrap(
                mod,
                method,
                (original, ...args) => {
                    const edits = args[0];
                    if (!Array.isArray(edits) || edits.length === 0 || seenDbEditBatches.has(edits)) {
                        return original(...args);
                    }
                    seenDbEditBatches.add(edits);

                    const editMsgs: Record<string, unknown>[] = [];
                    const rawKeys: unknown[] = [];
                    for (const entry of edits) {
                        if (entry && typeof entry === "object") {
                            const rec = entry as Record<string, unknown>;
                            editMsgs.push(rec);
                            if (rec.protocolMessageKey != null) rawKeys.push(rec.protocolMessageKey);
                        }
                    }

                    if (editMsgs.length > 1) {
                        editMsgs.sort((a, b) => editTimestampOf(a) - editTimestampOf(b));
                    }

                    const missing = helpers.collectMissingKeys(rawKeys);
                    if (missing.length === 0) {
                        try {
                            for (const edit of editMsgs) helpers.recordEditProtocol(edit);
                        } catch {
                            // Never obstruct native edit persistence.
                        }
                        return original(...args);
                    }

                    return helpers.rescueMissingFromNativeDb(missing, false).then(() => {
                        try {
                            for (const edit of editMsgs) helpers.recordEditProtocol(edit);
                        } catch {
                            // Never obstruct native edit persistence.
                        }
                        return original(...args);
                    });
                },
                `antiRevoke.dbProcessEditMsgs.${method}`
            );
        }
    };

    bindStoreMsgs(ctx.alias("storeMsgs") as Record<string, unknown> | undefined);
    bindDbRevokeMsgs(ctx.alias("dbProcessRevokeMsgs") as Record<string, unknown> | undefined);
    bindDbEditMsgs(ctx.alias("dbProcessEditMsgs") as Record<string, unknown> | undefined);
    ctx.onModule?.("WAWebStoreMsgs", exports => bindStoreMsgs(exports));
    ctx.onModule?.("WAWebDBProcessRevokeMsgs", exports => bindDbRevokeMsgs(exports));
    ctx.onModule?.("WAWebDBProcessEditProtocolMsgs", exports => bindDbEditMsgs(exports));
}

/**
 * Capture incoming messages synchronously in RAM across both the lower-level
 * offline/DB ingestion pipeline and the UI collection layer.
 */
export function hookEarlyIngestion(
    ctx: PluginContext,
    capture: CaptureFn,
    ram: RamStore,
    media: MediaCaptureHandle,
    recentHistoryIds: Set<string>,
    onVisualUpdate?: () => void
): void {
    const wrappedTargets = new WeakSet<object>();
    const helpers = createBatchHelpers(ctx, capture, ram, media, recentHistoryIds, onVisualUpdate);
    bindCollectionHooks(ctx, wrappedTargets, helpers);
    bindOfflineResumeHooks(ctx, wrappedTargets, ram, helpers);
    bindNativeDbHooks(ctx, wrappedTargets, ram, helpers);
}

/**
 * Capture the intact model and protect its in-flight download before native
 * deletion deregisters media and clears `mediaData`.
 */
export function hookRevokes(
    ctx: PluginContext,
    capture: CaptureFn,
    ram: RamStore,
    media: MediaCaptureHandle
): void {
    const wrappedTargets = new WeakSet<object>();

    const bind = (revokeAction: Record<string, unknown> | undefined) => {
        if (!revokeAction || wrappedTargets.has(revokeAction)) return;
        wrappedTargets.add(revokeAction);
        for (const method of ["sendRevoke", "revoke", "sendAssociatedChildMsgRevoke"]) {
            if (typeof revokeAction[method] !== "function") continue;
            ctx.wrap(
                revokeAction,
                method,
                (original, ...args) => {
                    try {
                        const input = args[0] as Record<string, unknown> | undefined;
                        const msg = input?.type === "message" ? input.data : input;
                        if (msg && typeof msg === "object") {
                            const record = msg as Record<string, unknown>;
                            capture(record, { source: "revoke" });
                            const id = historyMessageId(ctx, record, ram);
                            if (isSerializedMessageId(id)) {
                                const stored = ram.get(id);
                                media.onRevoke(stored?.id ?? id, record, stored?.attachment);
                            }
                        }
                    } catch {
                        ctx.log.warn("pre-delete capture failed; native deletion is unaffected");
                    }
                    return original(...args);
                },
                `revokeMessage.${method}`
            );
        }
    };

    bind(ctx.alias("revokeMessage") as Record<string, unknown> | undefined);
    ctx.onModule?.("WAWebRevokeMsgAction", exports => bind(exports));
}

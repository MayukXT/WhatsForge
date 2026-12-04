import {
    arrayBufferToBase64,
    base64ToArrayBuffer,
    isRewindVaultAvailable,
    listProtectedRewindRecords,
    type PluginContext,
    readRewindRecordStatus,
    saveRewindBatch,
    saveRewindRecord
} from "@whatsforge/core";
import {
    historyBytes,
    normalizeHistory,
    type StoredAttachment,
    type StoredMessageHistory,
    type StoredMessageRevision
} from "./history";

export const DB_NAME = "whatsforge_anti_revoke_v1";
export const STORE_NAME = "messages";

export const MAX_REVISIONS = 100;
export const RAM_RECORD_LIMIT = 10_000;
export const RAM_PERSISTED_BLOB_BYTES = 64 * 1024 * 1024;
export const SEED_FLUSH_CHUNK = 40;
export const MAX_VAULT_BATCH_BYTES = 12 * 1024 * 1024;
export const HISTORY_BYTES = 256 * 1024 * 1024;
export const PRUNE_COOLDOWN_MS = 30_000;

export interface RamStore {
    get(id: string): StoredMessageHistory | undefined;
    has(id: string): boolean;
    resolveByMid(mid: string): string | undefined;
    upsert(
        id: string,
        update: (existing: StoredMessageHistory | undefined) => StoredMessageHistory | undefined,
        priority: "live" | "seed"
    ): void;
    subscribe(id: string, listener: (record: StoredMessageHistory) => void): () => void;
    markDeleted(id: string): StoredMessageHistory | undefined;
    read(db: IDBDatabase | null, id: string): Promise<StoredMessageHistory | null>;
    attachDb(db: IDBDatabase): void;
    rehydrateFromVault(): Promise<void>;
    schedulePrune(force?: boolean): void;
    dispose(): void;
}

export const historyPolicies = new WeakMap<IDBDatabase, PluginContext>();

export function retentionDays(ctx: PluginContext | undefined): number {
    const value = Number(ctx?.settings.retentionDays);
    return Number.isFinite(value) ? Math.min(365, Math.max(1, value)) : 30;
}

export function storageFailed(db: IDBDatabase): void {
    historyPolicies
        .get(db)
        ?.reportFeature?.(
            "History storage",
            "degraded",
            "A local history write failed, possibly because storage is full. Message delivery is unaffected."
        );
}

export function trimRevisions(revisions: StoredMessageRevision[]): void {
    if (revisions.length <= MAX_REVISIONS) return;
    revisions.splice(1, revisions.length - MAX_REVISIONS);
}

export function boundRevisions(record: StoredMessageHistory): void {
    let characters = record.revisions.reduce((sum, revision) => sum + revision.text.length, 0);
    while (record.revisions.length > 2 && characters > 500_000) {
        characters -= record.revisions.splice(1, 1)[0]!.text.length;
    }
}

export function cloneHistory(record: StoredMessageHistory): StoredMessageHistory {
    return {
        ...record,
        ...(record.attachment
            ? {
                  attachment: {
                      ...record.attachment,
                      ...(record.attachment.descriptor
                          ? { descriptor: { ...record.attachment.descriptor } }
                          : {})
                  }
              }
            : {}),
        revisions: record.revisions.map(rev => ({ ...rev }))
    };
}

export function attachmentsEqual(a: StoredAttachment | undefined, b: StoredAttachment | undefined): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    if (
        a.blob !== b.blob ||
        a.name !== b.name ||
        a.mime !== b.mime ||
        a.size !== b.size ||
        a.kind !== b.kind ||
        a.filehash !== b.filehash ||
        a.isAnimated !== b.isAnimated ||
        a.isLottie !== b.isLottie
    ) {
        return false;
    }
    const da = a.descriptor;
    const db = b.descriptor;
    if (da === db) return true;
    if (!da || !db) return false;
    return (
        da.filehash === db.filehash &&
        da.encFilehash === db.encFilehash &&
        da.directPath === db.directPath &&
        da.mediaKey === db.mediaKey &&
        da.mediaKeyTimestamp === db.mediaKeyTimestamp &&
        da.deprecatedMms3Url === db.deprecatedMms3Url &&
        da.staticUrl === db.staticUrl &&
        da.mmsMediaType === db.mmsMediaType &&
        da.mimetype === db.mimetype &&
        da.filename === db.filename &&
        da.size === db.size &&
        da.isViewOnce === db.isViewOnce &&
        da.vcardBody === db.vcardBody
    );
}

export function mergeAttachments(
    existing: StoredAttachment | undefined,
    incoming: StoredAttachment | undefined
): StoredAttachment | undefined {
    if (!existing) return incoming ? { ...incoming } : undefined;
    if (!incoming) return { ...existing };
    const keepIncomingBlob = incoming.blob && incoming.blob.size > 0;
    const keepExistingBlob = !keepIncomingBlob && existing.blob && existing.blob.size > 0;
    const blob = keepIncomingBlob ? incoming.blob : keepExistingBlob ? existing.blob : undefined;
    const descriptor = incoming.descriptor ?? existing.descriptor;
    return {
        name: incoming.name || existing.name,
        mime: incoming.mime || existing.mime,
        size: blob?.size || incoming.size || existing.size,
        kind: incoming.kind || existing.kind,
        ...(incoming.filehash || existing.filehash
            ? { filehash: incoming.filehash || existing.filehash }
            : {}),
        ...(incoming.isAnimated || existing.isAnimated ? { isAnimated: true } : {}),
        ...(incoming.isLottie || existing.isLottie ? { isLottie: true } : {}),
        ...(descriptor ? { descriptor: { ...descriptor } } : {}),
        ...(blob ? { blob } : {})
    };
}

function isContiguousTextSubsequence(
    haystack: StoredMessageRevision[],
    needle: StoredMessageRevision[]
): boolean {
    if (needle.length === 0 || needle.length > haystack.length) return false;
    for (let start = 0; start <= haystack.length - needle.length; start++) {
        let matched = true;
        for (let i = 0; i < needle.length; i++) {
            if (haystack[start + i]!.text !== needle[i]!.text) {
                matched = false;
                break;
            }
        }
        if (matched) return true;
    }
    return false;
}

function mergeRevisionLists(
    existing: StoredMessageRevision[],
    incoming: StoredMessageRevision[],
    incomingIsEdited: boolean
): StoredMessageRevision[] {
    if (existing.length === 0) return incoming.map(rev => ({ ...rev }));
    if (incoming.length === 0) return existing.map(rev => ({ ...rev }));

    let overlap = 0;
    const maxOverlap = Math.min(existing.length, incoming.length);
    for (let k = maxOverlap; k >= 1; k--) {
        const offset = existing.length - k;
        let matched = true;
        for (let i = 0; i < k; i++) {
            if (existing[offset + i]!.text !== incoming[i]!.text) {
                matched = false;
                break;
            }
        }
        if (matched) {
            overlap = k;
            break;
        }
    }

    if (overlap === 0) {
        if (!incomingIsEdited && incoming.length === 1 && existing.some(r => r.text === incoming[0]!.text)) {
            return existing.map(rev => ({ ...rev }));
        }
        if (
            incoming.length <= existing.length &&
            incoming.at(-1)!.timestamp <= existing.at(-1)!.timestamp &&
            isContiguousTextSubsequence(existing, incoming)
        ) {
            return existing.map(rev => ({ ...rev }));
        }
    }

    const merged = existing.map(rev => ({ ...rev }));
    for (const rev of incoming.slice(overlap)) {
        const last = merged.at(-1);
        if (!last || last.text !== rev.text) {
            merged.push({ text: rev.text, timestamp: rev.timestamp });
        }
    }
    if (merged.length > 2) {
        const [orig, ...rest] = merged;
        if (rest.every(rev => rev.timestamp > 0)) {
            rest.sort((a, b) => a.timestamp - b.timestamp);
            const deduped: StoredMessageRevision[] = [orig!];
            for (const rev of rest) {
                const last = deduped.at(-1)!;
                if (last.text !== rev.text) {
                    deduped.push(rev);
                }
            }
            return deduped;
        }
    }
    return merged;
}

export function mergeRecords(
    base: StoredMessageHistory | null | undefined,
    incoming: StoredMessageHistory
): StoredMessageHistory {
    if (!base) {
        const clean = normalizeHistory(cloneHistory(incoming));
        boundRevisions(clean);
        return clean;
    }
    const existing = normalizeHistory(cloneHistory(base));
    const next = normalizeHistory(cloneHistory(incoming));
    const revisions = mergeRevisionLists(existing.revisions, next.revisions, next.isEdited);
    trimRevisions(revisions);
    const isDeleted = existing.isDeleted || next.isDeleted;
    const deletedAt = existing.deletedAt ?? next.deletedAt;
    const mergedAttachment = mergeAttachments(existing.attachment, next.attachment);
    const merged: StoredMessageHistory = {
        id: existing.id || next.id,
        chatId: existing.chatId || next.chatId,
        sender: existing.sender || next.sender,
        originalText: revisions[0]!.text,
        currentText: revisions.at(-1)!.text,
        isDeleted,
        isEdited: existing.isEdited || next.isEdited || revisions.length > 1,
        createdAt: Math.min(existing.createdAt || next.createdAt, next.createdAt || existing.createdAt),
        updatedAt: Math.max(existing.updatedAt, next.updatedAt),
        ...(deletedAt ? { deletedAt } : {}),
        ...(mergedAttachment ? { attachment: mergedAttachment } : {}),
        revisions
    };
    boundRevisions(merged);
    return merged;
}

async function blobToBase64(blob: Blob): Promise<string | undefined> {
    try {
        return arrayBufferToBase64(await blob.arrayBuffer());
    } catch {
        return undefined;
    }
}

function base64ToBlob(base64: string, mime: string): Blob | undefined {
    try {
        return new Blob([base64ToArrayBuffer(base64)], { type: mime || "application/octet-stream" });
    } catch {
        return undefined;
    }
}

function isProtectedHistory(record: StoredMessageHistory): boolean {
    return record.isDeleted || record.isEdited || record.revisions.length > 1;
}

export async function serializeForVault(record: StoredMessageHistory): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = {
        id: record.id,
        chatId: record.chatId,
        sender: record.sender,
        originalText: record.originalText,
        currentText: record.currentText,
        isDeleted: record.isDeleted,
        isEdited: record.isEdited,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        ...(record.deletedAt ? { deletedAt: record.deletedAt } : {}),
        revisions: record.revisions
    };
    if (record.attachment) {
        const { blob, ...rest } = record.attachment;
        const blobBase64 = blob && blob.size > 0 ? await blobToBase64(blob) : undefined;
        payload.attachment = {
            ...rest,
            ...(blobBase64 ? { blobBase64 } : {})
        };
    }
    return payload;
}

function deserializeVaultRecord(raw: Record<string, unknown>): StoredMessageHistory | null {
    if (typeof raw.id !== "string" || !raw.id) return null;
    const rec = cloneHistory(raw as unknown as StoredMessageHistory);
    const attRaw = raw.attachment as (StoredAttachment & { blobBase64?: unknown }) | undefined;
    if (attRaw && typeof attRaw.blobBase64 === "string") {
        const restored = base64ToBlob(attRaw.blobBase64, attRaw.mime || "application/octet-stream");
        if (restored) {
            rec.attachment = { ...attRaw, blob: restored };
            delete (rec.attachment as StoredAttachment & { blobBase64?: unknown }).blobBase64;
        }
    }
    return normalizeHistory(rec);
}

async function mirrorToWindowsVault(record: StoredMessageHistory): Promise<void> {
    if (!isRewindVaultAvailable()) return;
    await saveRewindRecord(await serializeForVault(record));
}

function estimateVaultPayloadBytes(record: StoredMessageHistory): number {
    const rawBlob = record.attachment?.blob?.size ?? 0;
    const base64Bytes = rawBlob > 0 ? Math.ceil((rawBlob * 4) / 3) : 0;
    return base64Bytes + 2048;
}

async function mirrorBatchToWindowsVault(
    batch: readonly StoredMessageHistory[],
    isStopped: () => boolean
): Promise<void> {
    if (!isRewindVaultAvailable() || isStopped() || batch.length === 0) return;
    let chunk: Record<string, unknown>[] = [];
    let chunkBytes = 0;

    for (const record of batch) {
        if (isStopped()) return;
        const estimated = estimateVaultPayloadBytes(record);
        const payload = await serializeForVault(record);
        if (isStopped()) return;

        if (estimated > MAX_VAULT_BATCH_BYTES) {
            if (chunk.length > 0) {
                await saveRewindBatch(chunk);
                if (isStopped()) return;
                chunk = [];
                chunkBytes = 0;
            }
            await saveRewindRecord(payload);
            continue;
        }

        if (chunk.length > 0 && chunkBytes + estimated > MAX_VAULT_BATCH_BYTES) {
            await saveRewindBatch(chunk);
            if (isStopped()) return;
            chunk = [];
            chunkBytes = 0;
        }

        chunk.push(payload);
        chunkBytes += estimated;
    }

    if (chunk.length > 0 && !isStopped()) {
        await saveRewindBatch(chunk);
    }
}

async function readFromWindowsVaultStatus(
    id: string
): Promise<{ ok: boolean; record: StoredMessageHistory | null }> {
    if (!isRewindVaultAvailable()) return { ok: false, record: null };
    const res = await readRewindRecordStatus(id);
    if (!res.ok) return { ok: false, record: null };
    if (!res.record) return { ok: true, record: null };
    return { ok: true, record: deserializeVaultRecord(res.record) };
}

export function createRamStore(
    ctx: PluginContext,
    isStopped: () => boolean,
    dbReady: Promise<IDBDatabase | null>,
    resolveAlternateId: (id: string) => string | undefined,
    onVaultHydrate?: () => void,
    onRetryMissingMedia?: (id: string, attachment: StoredAttachment) => void
): RamStore {
    const records = new Map<string, StoredMessageHistory>();
    const midIndex = new Map<string, Set<string>>();
    const persistedIds = new Set<string>();
    const pendingVaultMirror = new Set<string>();
    const hydratedFromDb = new Set<string>();
    const hydratedFromVault = new Set<string>();
    const dirtyLive = new Set<string>();
    const dirtySeed = new Set<string>();
    const listeners = new Map<string, Set<(record: StoredMessageHistory) => void>>();

    let db: IDBDatabase | null = null;
    let liveFlushScheduled = false;
    let seedTimer: ReturnType<typeof setTimeout> | undefined;
    let lastPruneAt = 0;
    let pruneTimer: ReturnType<typeof setTimeout> | undefined;
    let ramBlobBytes = 0;
    let vaultBackfillStarted = false;
    let vaultHydrateStarted = false;

    const indexMid = (id: string) => {
        const mid = id.split("_")[2];
        if (!mid) return;
        let set = midIndex.get(mid);
        if (!set) {
            set = new Set();
            midIndex.set(mid, set);
        }
        set.add(id);
    };

    const evictIfNeeded = () => {
        if (records.size <= RAM_RECORD_LIMIT && ramBlobBytes <= RAM_PERSISTED_BLOB_BYTES) return;
        // Trim only confirmed non-deleted records beyond RAM_RECORD_LIMIT.
        if (records.size > RAM_RECORD_LIMIT) {
            for (const [key, value] of records) {
                if (records.size <= RAM_RECORD_LIMIT) break;
                if (
                    !value.isDeleted &&
                    persistedIds.has(key) &&
                    !dirtyLive.has(key) &&
                    !pendingVaultMirror.has(key)
                ) {
                    ramBlobBytes = Math.max(0, ramBlobBytes - (value.attachment?.blob?.size ?? 0));
                    records.delete(key);
                }
            }
        }
        // Keep RAM blob footprint bounded for non-deleted messages once saved to IDB.
        if (ramBlobBytes <= RAM_PERSISTED_BLOB_BYTES) return;
        for (const [key, value] of records) {
            if (ramBlobBytes <= RAM_PERSISTED_BLOB_BYTES) break;
            const size = value.attachment?.blob?.size ?? 0;
            if (
                size > 0 &&
                !value.isDeleted &&
                persistedIds.has(key) &&
                !dirtyLive.has(key) &&
                !pendingVaultMirror.has(key) &&
                value.attachment
            ) {
                delete value.attachment.blob;
                ramBlobBytes = Math.max(0, ramBlobBytes - size);
            }
        }
    };

    const notify = (id: string, record: StoredMessageHistory) => {
        const subs = listeners.get(id);
        if (!subs?.size) return;
        const copy = cloneHistory(record);
        for (const fn of [...subs]) {
            try {
                fn(copy);
            } catch {
                // Keep UI listener exceptions out of capture path.
            }
        }
    };

    const flushBatch = (ids: string[]) => {
        if (!db || isStopped() || ids.length === 0) return;
        const targetDb = db;
        try {
            const tx = targetDb.transaction(STORE_NAME, "readwrite");
            tx.onabort = () => storageFailed(targetDb);
            tx.onerror = () => storageFailed(targetDb);
            const store = tx.objectStore(STORE_NAME);
            const vaultBatch: StoredMessageHistory[] = [];
            for (const id of ids) {
                const ramRecord = records.get(id);
                if (!ramRecord) continue;
                const snapshot = cloneHistory(ramRecord);
                const req = store.get(id);
                req.onsuccess = () => {
                    try {
                        const existing = req.result ? (req.result as StoredMessageHistory) : null;
                        const merged = mergeRecords(existing, snapshot);
                        store.put(merged);
                        persistedIds.add(id);
                        if (isRewindVaultAvailable()) {
                            vaultBatch.push(cloneHistory(merged));
                        }
                    } catch {
                        tx.abort();
                    }
                };
            }
            tx.oncomplete = () => {
                if (isRewindVaultAvailable() && vaultBatch.length > 0 && !isStopped()) {
                    const mirroredIds = vaultBatch.map(item => item.id);
                    for (const id of mirroredIds) pendingVaultMirror.add(id);
                    evictIfNeeded();
                    void mirrorBatchToWindowsVault(vaultBatch, isStopped).finally(() => {
                        for (const id of mirroredIds) pendingVaultMirror.delete(id);
                        if (!isStopped()) evictIfNeeded();
                    });
                    return;
                }
                evictIfNeeded();
            };
        } catch {
            // Closing the plugin can race an already queued transaction.
        }
    };

    const scheduleLiveFlush = () => {
        if (!db || isStopped() || liveFlushScheduled || dirtyLive.size === 0) return;
        liveFlushScheduled = true;
        queueMicrotask(() => {
            liveFlushScheduled = false;
            if (!db || isStopped() || dirtyLive.size === 0) return;
            const batch = [...dirtyLive];
            dirtyLive.clear();
            for (const id of batch) dirtySeed.delete(id);
            flushBatch(batch);
        });
    };

    const scheduleSeedFlush = () => {
        if (!db || isStopped() || seedTimer !== undefined || dirtySeed.size === 0) return;
        seedTimer = setTimeout(() => {
            seedTimer = undefined;
            if (!db || isStopped() || dirtySeed.size === 0) return;
            const batch: string[] = [];
            for (const id of dirtySeed) {
                dirtySeed.delete(id);
                if (!dirtyLive.has(id)) batch.push(id);
                if (batch.length >= SEED_FLUSH_CHUNK) break;
            }
            if (batch.length > 0) flushBatch(batch);
            if (dirtySeed.size > 0) scheduleSeedFlush();
        }, 0);
    };

    const resolveStoredId = (id: unknown): string => {
        if (typeof id !== "string" || !id) return "";
        if (records.has(id)) return id;
        const parts = id.split("_");
        const fromMe = parts[0];
        const chat = parts[1] ?? "";
        const mid = parts[2];
        if (!mid || !midIndex.has(mid)) return id;
        const alt = resolveAlternateId(id);
        if (alt && records.has(alt)) return alt;
        if (mid.length >= 6 && (fromMe === "true" || fromMe === "false") && chat.includes("@")) {
            const set = midIndex.get(mid);
            if (set) {
                const isGroup = chat.endsWith("@g.us");
                for (const candidate of set) {
                    const cParts = candidate.split("_");
                    if (cParts[0] !== fromMe) continue;
                    if (isGroup && cParts[1] !== chat) continue;
                    if (records.has(candidate)) return candidate;
                }
            }
        }
        return id;
    };

    const putRecordsBatch = (targetDb: IDBDatabase, items: readonly StoredMessageHistory[]) => {
        if (isStopped() || items.length === 0) return;
        try {
            const tx = targetDb.transaction(STORE_NAME, "readwrite");
            tx.onabort = () => storageFailed(targetDb);
            tx.onerror = () => storageFailed(targetDb);
            const store = tx.objectStore(STORE_NAME);
            for (const item of items) {
                const req = store.get(item.id);
                req.onsuccess = () => {
                    try {
                        const existing = req.result ? normalizeHistory(req.result) : null;
                        const merged = existing ? mergeRecords(existing, item) : item;
                        boundRevisions(merged);
                        store.put(merged);
                        persistedIds.add(item.id);
                    } catch {
                        tx.abort();
                    }
                };
            }
        } catch {
            // Ignore transaction races when stopping.
        }
    };

    const hydrateProtectedFromVault = async () => {
        if (!isRewindVaultAvailable() || vaultHydrateStarted || isStopped()) return;
        vaultHydrateStarted = true;
        const rawList = await listProtectedRewindRecords();
        if (isStopped() || rawList.length === 0) return;

        const toPersist: StoredMessageHistory[] = [];
        for (const raw of rawList) {
            const hydrated = deserializeVaultRecord(raw);
            if (!hydrated) continue;
            const rawKey = hydrated.id;
            const key = resolveStoredId(rawKey);
            const existing = records.get(key);
            const merged = existing ? mergeRecords(hydrated, existing) : hydrated;
            if (merged.id !== key) merged.id = key;
            const prevBytes = existing?.attachment?.blob?.size ?? 0;
            records.set(key, merged);
            ramBlobBytes = Math.max(0, ramBlobBytes - prevBytes + (merged.attachment?.blob?.size ?? 0));
            indexMid(key);
            if (isProtectedHistory(merged) && (!merged.attachment || merged.attachment.blob)) {
                hydratedFromVault.add(key);
            }
            notify(key, merged);
            if (key !== rawKey) notify(rawKey, merged);
            toPersist.push(cloneHistory(merged));
        }
        if (toPersist.length === 0) return;
        const targetDb = db ?? (await dbReady);
        if (targetDb && !isStopped()) {
            putRecordsBatch(targetDb, toPersist);
        }
        if (!isStopped()) {
            evictIfNeeded();
            onVaultHydrate?.();
        }
    };

    const backfillIdbToVault = (opened: IDBDatabase) => {
        if (!isRewindVaultAvailable() || vaultBackfillStarted || isStopped()) return;
        vaultBackfillStarted = true;
        try {
            const cutoff = Date.now() - retentionDays(ctx) * 86_400_000;
            const tx = opened.transaction(STORE_NAME, "readonly");
            const store = tx.objectStore(STORE_NAME);
            const priorityRows: StoredMessageHistory[] = [];
            const regularRows: StoredMessageHistory[] = [];
            const req = store.openCursor();
            req.onsuccess = () => {
                if (isStopped()) return;
                const cursor = req.result;
                if (!cursor) return;
                const row = normalizeHistory(cursor.value as StoredMessageHistory);
                if (row.updatedAt >= cutoff) {
                    if (isProtectedHistory(row)) {
                        priorityRows.push(row);
                    } else {
                        regularRows.push(row);
                    }
                }
                cursor.continue();
            };
            tx.oncomplete = () => {
                if (isStopped()) return;
                const queue = [...priorityRows, ...regularRows];
                if (queue.length === 0) return;
                void (async () => {
                    for (let i = 0; i < queue.length; i += SEED_FLUSH_CHUNK) {
                        if (isStopped()) return;
                        const slice = queue.slice(i, i + SEED_FLUSH_CHUNK).map(item => {
                            const live = records.get(item.id);
                            return cloneHistory(live ? mergeRecords(item, live) : item);
                        });
                        await mirrorBatchToWindowsVault(slice, isStopped);
                    }
                })();
            };
        } catch {
            // Keep UI smooth if IDB cursor cannot open during teardown.
        }
    };

    if (isRewindVaultAvailable()) {
        queueMicrotask(() => {
            if (!isStopped()) void hydrateProtectedFromVault();
        });
    }

    return {
        get: id => records.get(resolveStoredId(id)),
        has: id => records.has(resolveStoredId(id)),
        resolveByMid(mid) {
            const set = midIndex.get(mid);
            if (set?.size !== 1) return undefined;
            return set.values().next().value;
        },
        upsert(id, update, priority) {
            if (isStopped() || !id) return;
            const key = resolveStoredId(id);
            const prev = records.get(key);
            const prevBlobBytes = prev?.attachment?.blob?.size ?? 0;
            const next = update(prev);
            if (!next) return;
            if (next.id !== key) next.id = key;
            boundRevisions(next);
            const nextBlobBytes = next.attachment?.blob?.size ?? 0;
            ramBlobBytes = Math.max(0, ramBlobBytes - prevBlobBytes + nextBlobBytes);
            records.set(key, next);
            indexMid(key);
            notify(key, next);
            if (key !== id) notify(id, next);
            if (priority === "live") {
                dirtyLive.add(key);
                dirtySeed.delete(key);
                scheduleLiveFlush();
            } else {
                if (!dirtyLive.has(key)) dirtySeed.add(key);
                scheduleSeedFlush();
            }
            evictIfNeeded();
        },
        subscribe(id, listener) {
            let set = listeners.get(id);
            if (!set) {
                set = new Set();
                listeners.set(id, set);
            }
            set.add(listener);
            return () => {
                set?.delete(listener);
                if (set?.size === 0) listeners.delete(id);
            };
        },
        markDeleted(id) {
            const now = Date.now();
            const key = resolveStoredId(id);
            const existing = records.get(key);
            if (existing) {
                if (existing.isDeleted) return existing;
                existing.isDeleted = true;
                existing.updatedAt = now;
                existing.deletedAt ??= now;
                notify(key, existing);
                if (key !== id) notify(id, existing);
                dirtyLive.add(key);
                dirtySeed.delete(key);
                scheduleLiveFlush();
                return existing;
            }
            const alt = resolveAlternateId(id);
            const checkVaultDelete = () => {
                if (isStopped() || !isRewindVaultAvailable() || records.has(resolveStoredId(id))) {
                    return;
                }
                void (async () => {
                    const candidates = [id, alt].filter(
                        (cand, idx, arr): cand is string => Boolean(cand) && arr.indexOf(cand) === idx
                    );
                    for (const candidate of candidates) {
                        const vaultRes = await readFromWindowsVaultStatus(candidate);
                        const vaultHit = vaultRes.record;
                        if (!vaultHit || isStopped()) continue;
                        const storeKey = resolveStoredId(id) || candidate;
                        const deletedRecord: StoredMessageHistory = {
                            ...vaultHit,
                            id: storeKey,
                            isDeleted: true,
                            updatedAt: Math.max(vaultHit.updatedAt, now),
                            deletedAt: vaultHit.deletedAt ?? now
                        };
                        const prevBytes = records.get(storeKey)?.attachment?.blob?.size ?? 0;
                        records.set(storeKey, deletedRecord);
                        ramBlobBytes = Math.max(
                            0,
                            ramBlobBytes - prevBytes + (deletedRecord.attachment?.blob?.size ?? 0)
                        );
                        indexMid(storeKey);
                        notify(storeKey, deletedRecord);
                        if (storeKey !== id) notify(id, deletedRecord);
                        if (storeKey !== candidate) notify(candidate, deletedRecord);
                        if (
                            deletedRecord.attachment &&
                            !deletedRecord.attachment.blob &&
                            deletedRecord.attachment.descriptor
                        ) {
                            onRetryMissingMedia?.(storeKey, deletedRecord.attachment);
                        }
                        const targetDb = db ?? (await dbReady);
                        if (targetDb && !isStopped()) {
                            mutateRecord(targetDb, storeKey, cur =>
                                cur ? mergeRecords(cur, deletedRecord) : deletedRecord
                            );
                            persistedIds.add(storeKey);
                        }
                        await mirrorToWindowsVault(deletedRecord);
                        onVaultHydrate?.();
                        return;
                    }
                })();
            };
            // Also persist deletion flag in IndexedDB or Windows Vault if an earlier session recorded it.
            let pendingChecks = alt ? 2 : 1;
            const onCheckDone = () => {
                pendingChecks -= 1;
                if (pendingChecks === 0 && !records.has(resolveStoredId(id))) {
                    checkVaultDelete();
                }
            };
            const applyDbDelete = (targetDb: IDBDatabase, targetKey: string) => {
                if (isStopped() || records.has(targetKey)) {
                    onCheckDone();
                    return;
                }
                mutateRecord(
                    targetDb,
                    targetKey,
                    stored => {
                        if (!stored) return;
                        if (stored.isDeleted) {
                            if (
                                stored.attachment &&
                                !stored.attachment.blob &&
                                stored.attachment.descriptor
                            ) {
                                onRetryMissingMedia?.(targetKey, stored.attachment);
                            }
                            return;
                        }
                        const updated: StoredMessageHistory = {
                            ...stored,
                            isDeleted: true,
                            updatedAt: now,
                            deletedAt: stored.deletedAt ?? now
                        };
                        records.set(targetKey, updated);
                        ramBlobBytes += updated.attachment?.blob?.size ?? 0;
                        indexMid(targetKey);
                        notify(targetKey, updated);
                        if (targetKey !== id) notify(id, updated);
                        if (updated.attachment && !updated.attachment.blob && updated.attachment.descriptor) {
                            onRetryMissingMedia?.(targetKey, updated.attachment);
                        }
                        void mirrorToWindowsVault(updated);
                        return updated;
                    },
                    onCheckDone
                );
            };
            const runDbDelete = (targetDb: IDBDatabase) => {
                applyDbDelete(targetDb, id);
                if (alt) applyDbDelete(targetDb, alt);
            };
            if (db && !isStopped()) {
                runDbDelete(db);
            } else {
                void dbReady.then(opened => {
                    if (opened) runDbDelete(opened);
                    else checkVaultDelete();
                });
            }
            return undefined;
        },
        async read(activeDb, id) {
            const key = resolveStoredId(id);
            const ramHit = records.get(key);
            const vaultAvail = isRewindVaultAvailable();
            const needsVaultLookup =
                vaultAvail &&
                !hydratedFromVault.has(key) &&
                (!ramHit ||
                    !isProtectedHistory(ramHit) ||
                    ramHit.revisions.length <= 1 ||
                    (!ramHit.originalText && !ramHit.attachment) ||
                    Boolean(ramHit.attachment && !ramHit.attachment.blob));
            const needsDb =
                !ramHit ||
                !hydratedFromDb.has(key) ||
                (!ramHit.originalText && !ramHit.attachment) ||
                Boolean(ramHit.attachment && !ramHit.attachment.blob);
            if (!needsDb && !needsVaultLookup && ramHit) {
                return normalizeHistory(cloneHistory(ramHit));
            }
            if (isStopped()) {
                return ramHit ? normalizeHistory(cloneHistory(ramHit)) : null;
            }
            const dbToRead = activeDb ?? db ?? (await dbReady);
            if (isStopped()) {
                return ramHit ? normalizeHistory(cloneHistory(ramHit)) : null;
            }
            const alt = resolveAlternateId(key);
            let dbHit: StoredMessageHistory | null = null;
            if (dbToRead) {
                dbHit = await getRecord(dbToRead, key);
                if (!dbHit && alt) dbHit = await getRecord(dbToRead, alt);
                hydratedFromDb.add(key);
            }
            let recoveredFromVault = false;
            if (
                vaultAvail &&
                !hydratedFromVault.has(key) &&
                (!dbHit ||
                    !isProtectedHistory(dbHit) ||
                    dbHit.revisions.length <= 1 ||
                    Boolean((dbHit.attachment || ramHit?.attachment) && !dbHit.attachment?.blob))
            ) {
                const candidates = [key, alt, dbHit?.id].filter(
                    (cand, idx, arr): cand is string => Boolean(cand) && arr.indexOf(cand) === idx
                );
                let allVaultReadsOk = candidates.length > 0;
                for (const candidate of candidates) {
                    const vaultRes = await readFromWindowsVaultStatus(candidate);
                    if (!vaultRes.ok) {
                        allVaultReadsOk = false;
                    }
                    const vaultHit = vaultRes.record;
                    if (vaultHit) {
                        dbHit = dbHit ? mergeRecords(dbHit, vaultHit) : vaultHit;
                        recoveredFromVault = true;
                        break;
                    }
                }
                if (allVaultReadsOk) {
                    hydratedFromVault.add(key);
                }
            }
            if (!dbHit) {
                return ramHit ? normalizeHistory(cloneHistory(ramHit)) : null;
            }
            const merged = ramHit ? mergeRecords(dbHit, ramHit) : dbHit;
            const prevBytes = records.get(key)?.attachment?.blob?.size ?? 0;
            records.set(key, cloneHistory(merged));
            ramBlobBytes = Math.max(0, ramBlobBytes - prevBytes + (merged.attachment?.blob?.size ?? 0));
            indexMid(key);
            if (recoveredFromVault && dbToRead && !isStopped()) {
                mutateRecord(dbToRead, key, existing => (existing ? mergeRecords(existing, merged) : merged));
                persistedIds.add(key);
            }
            return normalizeHistory(cloneHistory(merged));
        },
        attachDb(opened) {
            db = opened;
            scheduleLiveFlush();
            scheduleSeedFlush();
            void hydrateProtectedFromVault();
            backfillIdbToVault(opened);
        },
        async rehydrateFromVault() {
            if (isStopped() || !isRewindVaultAvailable()) return;
            hydratedFromVault.clear();
            vaultHydrateStarted = false;
            await hydrateProtectedFromVault();
            if (!isStopped()) onVaultHydrate?.();
        },
        schedulePrune(force = false) {
            if (!db || isStopped()) return;
            const now = Date.now();
            if (force || now - lastPruneAt >= PRUNE_COOLDOWN_MS) {
                if (pruneTimer !== undefined) {
                    clearTimeout(pruneTimer);
                    pruneTimer = undefined;
                }
                lastPruneAt = now;
                pruneExpiredHistory(db, retentionDays(ctx));
                return;
            }
            if (pruneTimer !== undefined) return;
            pruneTimer = setTimeout(
                () => {
                    pruneTimer = undefined;
                    if (!db || isStopped()) return;
                    lastPruneAt = Date.now();
                    pruneExpiredHistory(db, retentionDays(ctx));
                },
                PRUNE_COOLDOWN_MS - (now - lastPruneAt)
            );
        },
        dispose() {
            if (seedTimer !== undefined) clearTimeout(seedTimer);
            if (pruneTimer !== undefined) clearTimeout(pruneTimer);
            seedTimer = undefined;
            pruneTimer = undefined;
            db = null;
            dirtyLive.clear();
            dirtySeed.clear();
            pendingVaultMirror.clear();
            listeners.clear();
            records.clear();
            ramBlobBytes = 0;
            midIndex.clear();
            persistedIds.clear();
            hydratedFromDb.clear();
            hydratedFromVault.clear();
        }
    };
}

export function initDb(ctx: PluginContext): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") {
        ctx.log.warn("IndexedDB not available in current environment");
        return Promise.resolve(null);
    }
    return new Promise(resolve => {
        let req: IDBOpenDBRequest;
        try {
            req = indexedDB.open(DB_NAME, 1);
        } catch (err) {
            ctx.log.warn("IndexedDB could not be opened in this environment", err);
            resolve(null);
            return;
        }
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
                store.createIndex("chatId", "chatId", { unique: false });
                store.createIndex("updatedAt", "updatedAt", { unique: false });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
            ctx.log.error("Failed to open Anti-Revoke IndexedDB", req.error);
            resolve(null);
        };
    });
}

export function mutateRecord(
    db: IDBDatabase,
    id: string,
    update: (existing: StoredMessageHistory | null) => StoredMessageHistory | undefined,
    onDone?: () => void
): void {
    try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.onabort = () => storageFailed(db);
        tx.onerror = () => storageFailed(db);
        const store = tx.objectStore(STORE_NAME);
        const request = store.get(id);
        request.onsuccess = () => {
            try {
                const next = update(request.result ? normalizeHistory(request.result) : null);
                if (next) {
                    boundRevisions(next);
                    store.put(next);
                }
            } catch {
                tx.abort();
            } finally {
                onDone?.();
            }
        };
        request.onerror = () => onDone?.();
    } catch {
        // Closing the plugin can race an already queued collection event.
        onDone?.();
    }
}

export function getRecord(db: IDBDatabase, id: string): Promise<StoredMessageHistory | null> {
    return new Promise(resolve => {
        try {
            const tx = db.transaction(STORE_NAME, "readonly");
            const store = tx.objectStore(STORE_NAME);
            const req = store.get(id);
            req.onsuccess = () => {
                const record = req.result as StoredMessageHistory | undefined;
                const days = retentionDays(historyPolicies.get(db));
                resolve(
                    record && record.updatedAt >= Date.now() - days * 86400_000
                        ? normalizeHistory(record)
                        : null
                );
            };
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

interface PruneCandidate {
    id: string;
    updatedAt: number;
    isProtected: boolean;
    hasBlob: boolean;
    blobBytes: number;
    bytes: number;
}

function stripAttachmentBlob(record: StoredMessageHistory): StoredMessageHistory {
    if (!record.attachment?.blob) return record;
    const attachment = { ...record.attachment };
    delete attachment.blob;
    return { ...record, attachment };
}

export function pruneExpiredHistory(db: IDBDatabase, days: number, maxBytes = HISTORY_BYTES): void {
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const index = store.index("updatedAt");
        let totalBytes = 0;
        const candidates: PruneCandidate[] = [];
        const req = index.openCursor(null, "prev");
        tx.onabort = () => storageFailed(db);
        tx.onerror = () => storageFailed(db);
        req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
                const record = cursor.value as StoredMessageHistory;
                if (record.updatedAt < cutoff) {
                    cursor.delete();
                } else {
                    const bytes = historyBytes(record);
                    const blobBytes = record.attachment?.blob?.size ?? 0;
                    const isProtected =
                        record.isDeleted === true ||
                        record.isEdited === true ||
                        (Array.isArray(record.revisions) && record.revisions.length > 1);
                    totalBytes += bytes;
                    candidates.push({
                        id: record.id,
                        updatedAt: record.updatedAt,
                        isProtected,
                        hasBlob: Boolean(record.attachment?.blob),
                        blobBytes,
                        bytes
                    });
                }
                cursor.continue();
                return;
            }

            if (totalBytes <= maxBytes) return;

            // Evict oldest-first in strict priority tiers so non-deleted background
            // media blobs never crowd out captured deletions or edit histories.
            candidates.sort((a, b) => a.updatedAt - b.updatedAt);
            const strippedIds = new Set<string>();
            const deletedIds = new Set<string>();

            // Tier 1a: strip media blobs (preserving text + CDN descriptors) on non-protected rows.
            for (const c of candidates) {
                if (totalBytes <= maxBytes) break;
                if (c.isProtected || !c.hasBlob || c.blobBytes <= 0) continue;
                strippedIds.add(c.id);
                c.hasBlob = false;
                c.bytes = Math.max(0, c.bytes - c.blobBytes);
                totalBytes = Math.max(0, totalBytes - c.blobBytes);
            }

            // Tier 1b: delete oldest non-protected rows completely.
            for (const c of candidates) {
                if (totalBytes <= maxBytes) break;
                if (c.isProtected) continue;
                strippedIds.delete(c.id);
                deletedIds.add(c.id);
                totalBytes = Math.max(0, totalBytes - c.bytes);
            }

            // Tier 2a: strip media blobs from oldest protected rows before deleting them.
            for (const c of candidates) {
                if (totalBytes <= maxBytes) break;
                if (!c.isProtected || !c.hasBlob || c.blobBytes <= 0) continue;
                strippedIds.add(c.id);
                c.hasBlob = false;
                c.bytes = Math.max(0, c.bytes - c.blobBytes);
                totalBytes = Math.max(0, totalBytes - c.blobBytes);
            }

            // Tier 2b: delete oldest protected rows only if protected metadata alone exceeds cap.
            for (const c of candidates) {
                if (totalBytes <= maxBytes) break;
                if (!c.isProtected) continue;
                strippedIds.delete(c.id);
                deletedIds.add(c.id);
                totalBytes = Math.max(0, totalBytes - c.bytes);
            }

            for (const id of deletedIds) {
                store.delete(id);
            }
            for (const id of strippedIds) {
                const getReq = store.get(id);
                getReq.onsuccess = () => {
                    const row = getReq.result as StoredMessageHistory | undefined;
                    if (!row?.attachment?.blob) return;
                    store.put(stripAttachmentBlob(row));
                };
            }
        };
    } catch {
        storageFailed(db);
    }
}

import type { PluginContext } from "@whatsforge/core";
import {
    attachmentFromRevoked,
    attachmentOf,
    type MediaDescriptor,
    mediaDescriptorOf,
    type StoredAttachment
} from "./history";

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const DOWNLOAD_WINDOW_MS = 60 * 60_000;
const MAX_WINDOW_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const MAX_QUEUE = 200;
const LIVE_CONCURRENCY = 4;
const ZERO_SIZE_RESCUE_KINDS = new Set(["sticker", "image", "audio", "ptt"]);

export interface CaptureOptions {
    source?: "live" | "seed" | "offline" | "revoke";
}

export interface DownloadProgress {
    loaded: number;
    total: number;
    status: "queued" | "downloading";
}

export type MediaCaptureHandle = ((
    id: string,
    msg: Record<string, unknown>,
    attachment: StoredAttachment,
    options?: CaptureOptions
) => void) & {
    onRevoke(id: string, msg?: Record<string, unknown>, persistedAttachment?: StoredAttachment): void;
    getProgress(id: string): DownloadProgress | undefined;
    subscribeProgress(id: string, fn: (progress: DownloadProgress | undefined) => void): () => void;
    hasDescriptor(id: string): boolean;
    getDescriptor(id: string): MediaDescriptor | undefined;
    retryFromDescriptor(id: string, attachment: StoredAttachment): void;
};

interface QueuedTask {
    id: string;
    msg: Record<string, unknown>;
    attachment: StoredAttachment;
    desc?: MediaDescriptor | undefined;
    priority: number;
    estimatedSize: number;
    reserved: boolean;
}

const NOOP_QPL = {
    addAnnotations() {
        // No-op QPL sink required by WAWebDownloadManager.
    },
    addPoint() {
        // No-op QPL sink required by WAWebDownloadManager.
    },
    endSuccess() {
        // No-op QPL sink required by WAWebDownloadManager.
    },
    endFail() {
        // No-op QPL sink required by WAWebDownloadManager.
    }
};

interface BlobCacheLike {
    get?(filehash: string): unknown;
    put?(filehash: string, blob: unknown): unknown;
    replace?(filehash: string, blob: unknown): unknown;
}

interface MediaStoreLike {
    get?(filehash: string): Promise<unknown>;
}

interface DownloadManagerLike {
    downloadAndMaybeDecrypt?(opts: Record<string, unknown>): Promise<unknown>;
}

interface MmsMediaTypesLike {
    getMsgMediaType?(msg: Record<string, unknown>): string | undefined;
}

function forceBlobFrom(source: unknown): Blob | undefined {
    if (!source) return undefined;
    try {
        if (source instanceof Blob) return source;
        const opaque = source as {
            released?: boolean;
            forceToBlob?: () => Blob;
            getBlob?: () => Blob;
        };
        if (opaque.released === true) return undefined;
        if (typeof opaque.forceToBlob === "function") {
            const blob = opaque.forceToBlob();
            return blob instanceof Blob ? blob : undefined;
        }
        if (typeof opaque.getBlob === "function") {
            const blob = opaque.getBlob();
            return blob instanceof Blob ? blob : undefined;
        }
    } catch {
        return undefined;
    }
    return undefined;
}

function unwrapStoredBuffer(value: unknown, fallbackMime: string): Blob | undefined {
    if (!value) return undefined;
    if (value instanceof Blob) return value;
    if (value instanceof ArrayBuffer) return new Blob([value], { type: fallbackMime });
    if (ArrayBuffer.isView(value)) {
        const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        return new Blob([bytes.slice()], { type: fallbackMime });
    }
    if (typeof value === "object") {
        const record = value as Record<string, unknown>;
        if (record.blob instanceof Blob) return record.blob;
        if (record.data instanceof ArrayBuffer) return new Blob([record.data], { type: fallbackMime });
        if (record.buffer instanceof ArrayBuffer) return new Blob([record.buffer], { type: fallbackMime });
    }
    return undefined;
}

function hasImmutableCredentials(desc: MediaDescriptor | undefined): boolean {
    if (!desc) return false;
    if (desc.isNewsletter) return Boolean(desc.directPath || desc.staticUrl || desc.filehash);
    return Boolean(desc.filehash && (desc.directPath || desc.staticUrl) && desc.mediaKey && desc.encFilehash);
}

/**
 * Retain decrypted bytes synchronously in RAM whenever available, intercept
 * WhatsApp's in-memory cache and model lifecycle, and run revoke-resilient
 * downloads from snapshotted CDN/crypto metadata.
 */
export function mediaCapture(
    ctx: PluginContext,
    save: (id: string, attachment: StoredAttachment) => void
): MediaCaptureHandle {
    let stopped = false;
    let active = 0;
    let scheduledBytes = 0;
    let windowStartedAt = Date.now();

    const pending = new Set<string>();
    const captured = new Set<string>();
    const revokedIds = new Set<string>();
    const descriptors = new Map<string, MediaDescriptor>();
    const attachmentsById = new Map<string, StoredAttachment>();
    const latestMsgById = new Map<string, Record<string, unknown>>();
    const idsByFilehash = new Map<string, Set<string>>();
    const activeControllers = new Map<string, AbortController>();
    const progressById = new Map<string, DownloadProgress>();
    const progressListeners = new Map<string, Set<(p: DownloadProgress | undefined) => void>>();
    const mediaDataCleanups = new Map<string, () => void>();
    const queue: QueuedTask[] = [];
    const hookedTargets = new WeakSet<object>();

    let cachedBlobCacheModule: Record<string, unknown> | undefined;
    let cachedMediaStoreModule: Record<string, unknown> | undefined;
    let cachedDownloadsModule: Record<string, unknown> | undefined;
    let cachedMmsTypesModule: Record<string, unknown> | undefined;
    let cachedOfflineDeliveryModule: Record<string, unknown> | undefined;

    const resolveBlobCache = (): BlobCacheLike | undefined => {
        const mod =
            cachedBlobCacheModule ?? (ctx.alias("mediaBlobCache") as Record<string, unknown> | undefined);
        return mod?.InMemoryMediaBlobCache as BlobCacheLike | undefined;
    };

    const resolveMediaStore = (): MediaStoreLike | undefined => {
        const mod =
            cachedMediaStoreModule ?? (ctx.alias("mediaStore") as Record<string, unknown> | undefined);
        return mod?.LruMediaStore as MediaStoreLike | undefined;
    };

    const resolveDownloadManager = (): DownloadManagerLike | undefined => {
        const mod = cachedDownloadsModule ?? (ctx.alias("downloads") as Record<string, unknown> | undefined);
        return mod?.downloadManager as DownloadManagerLike | undefined;
    };

    const resolveMmsTypes = (): MmsMediaTypesLike | undefined => {
        return cachedMmsTypesModule ?? (ctx.alias("mmsMediaTypes") as MmsMediaTypesLike | undefined);
    };

    const waitForOfflineReady = async (): Promise<boolean> => {
        const mod =
            cachedOfflineDeliveryModule ??
            (ctx.alias("offlineDelivery") as
                | { isOfflineDeliveryEnd?: () => boolean; waitForOfflineDeliveryEnd?: () => Promise<unknown> }
                | undefined);
        if (typeof mod?.isOfflineDeliveryEnd !== "function" || mod.isOfflineDeliveryEnd() !== false) {
            return false;
        }
        if (typeof mod.waitForOfflineDeliveryEnd !== "function") return false;
        try {
            await Promise.race([
                mod.waitForOfflineDeliveryEnd(),
                new Promise(resolve => setTimeout(resolve, 15_000))
            ]);
            return true;
        } catch {
            return false;
        }
    };

    const emitProgress = (id: string, next: DownloadProgress | undefined) => {
        if (next) progressById.set(id, next);
        else progressById.delete(id);
        const listeners = progressListeners.get(id);
        if (!listeners) return;
        for (const listener of [...listeners]) {
            try {
                listener(next);
            } catch {
                // Keep download queue insulated from UI listener failures.
            }
        }
    };

    const detachMediaDataListener = (id: string) => {
        const off = mediaDataCleanups.get(id);
        if (off) {
            mediaDataCleanups.delete(id);
            try {
                off();
            } catch {
                // Ignore model cleanup failures.
            }
        }
    };

    const remember = (id: string) => {
        captured.add(id);
        pending.delete(id);
        revokedIds.delete(id);
        detachMediaDataListener(id);
        emitProgress(id, undefined);
        const controller = activeControllers.get(id);
        if (controller) {
            activeControllers.delete(id);
            controller.abort();
        }
        const qIndex = queue.findIndex(item => item.id === id);
        if (qIndex >= 0) queue.splice(qIndex, 1);
        if (captured.size > 10_000) captured.delete(captured.values().next().value!);
    };

    const indexDescriptor = (id: string, attachment: StoredAttachment, desc?: MediaDescriptor) => {
        attachmentsById.set(id, attachment);
        if (attachmentsById.size > 10_000) attachmentsById.delete(attachmentsById.keys().next().value!);
        if (!desc) return;
        const previous = descriptors.get(id);
        const vcardBody = desc.vcardBody ?? previous?.vcardBody;
        const merged: MediaDescriptor = previous
            ? {
                  ...previous,
                  ...desc,
                  filehash: desc.filehash || previous.filehash,
                  encFilehash: desc.encFilehash || previous.encFilehash,
                  directPath: desc.directPath || previous.directPath,
                  mediaKey: desc.mediaKey || previous.mediaKey,
                  deprecatedMms3Url: desc.deprecatedMms3Url || previous.deprecatedMms3Url,
                  staticUrl: desc.staticUrl || previous.staticUrl,
                  mimetype: desc.mimetype || previous.mimetype,
                  filename: desc.filename || previous.filename,
                  size: desc.size || previous.size,
                  ...(vcardBody ? { vcardBody } : {})
              }
            : desc;
        descriptors.set(id, merged);
        if (descriptors.size > 10_000) descriptors.delete(descriptors.keys().next().value!);
        if (merged.filehash) {
            let ids = idsByFilehash.get(merged.filehash);
            if (!ids) {
                ids = new Set();
                idsByFilehash.set(merged.filehash, ids);
                if (idsByFilehash.size > 10_000) idsByFilehash.delete(idsByFilehash.keys().next().value!);
            }
            ids.add(id);
        }
    };

    const commitBlob = (id: string, attachment: StoredAttachment, blob: Blob, name?: string): boolean => {
        if (stopped || ctx.settings.retainMedia === false || captured.has(id)) return false;
        if (!(blob instanceof Blob) || blob.size <= 0 || blob.size > MAX_FILE_BYTES) return false;
        remember(id);
        const descriptor = descriptors.get(id) ?? attachment.descriptor;
        save(id, {
            ...attachment,
            ...(descriptor ? { descriptor } : {}),
            blob,
            name: name || attachment.name,
            size: blob.size,
            mime: blob.type || attachment.mime
        });
        return true;
    };

    const grabSyncBlob = (
        msg: Record<string, unknown> | undefined,
        desc: MediaDescriptor | undefined,
        attachment: StoredAttachment
    ): Blob | undefined => {
        if (desc?.vcardBody) {
            const vcard = new Blob([desc.vcardBody], { type: "text/vcard" });
            if (vcard.size <= MAX_FILE_BYTES) return vcard;
        }
        const filehash =
            desc?.filehash || attachment.filehash || (typeof msg?.filehash === "string" ? msg.filehash : "");
        if (filehash) {
            try {
                const cached = resolveBlobCache()?.get?.(filehash);
                if (cached instanceof Blob && cached.size > 0 && cached.size <= MAX_FILE_BYTES) {
                    return cached;
                }
            } catch {
                // Ignore private cache lookup errors.
            }
        }
        const media = msg?.mediaData as { mediaBlob?: unknown } | undefined;
        const fromMediaData = forceBlobFrom(media?.mediaBlob);
        if (fromMediaData && fromMediaData.size > 0 && fromMediaData.size <= MAX_FILE_BYTES) {
            return fromMediaData;
        }
        const mediaObj = msg?.mediaObject as { mediaBlob?: unknown } | undefined;
        const fromMediaObj = forceBlobFrom(mediaObj?.mediaBlob);
        if (fromMediaObj && fromMediaObj.size > 0 && fromMediaObj.size <= MAX_FILE_BYTES) {
            return fromMediaObj;
        }
        return undefined;
    };

    const handleFilehashBlobArrival = (filehash: string, candidate: unknown) => {
        if (stopped || ctx.settings.retainMedia === false || !filehash) return;
        const blob = candidate instanceof Blob ? candidate : forceBlobFrom(candidate);
        if (!blob || blob.size <= 0 || blob.size > MAX_FILE_BYTES) return;
        const ids = idsByFilehash.get(filehash);
        if (!ids?.size) return;
        for (const id of [...ids]) {
            if (captured.has(id)) continue;
            const attachment = attachmentsById.get(id);
            if (!attachment) continue;
            commitBlob(id, attachment, blob);
        }
    };

    const attachMediaDataWatcher = (
        id: string,
        msg: Record<string, unknown>,
        attachment: StoredAttachment,
        desc?: MediaDescriptor
    ) => {
        if (stopped || captured.has(id) || mediaDataCleanups.has(id)) return;
        const mediaData = msg.mediaData as
            | {
                  on?: (event: string, fn: (...args: unknown[]) => void) => unknown;
                  off?: (event: string, fn: (...args: unknown[]) => void) => unknown;
                  mediaBlob?: unknown;
              }
            | undefined;
        if (!mediaData || typeof mediaData.on !== "function") return;
        const onChange = () => {
            if (stopped || captured.has(id)) {
                detachMediaDataListener(id);
                return;
            }
            const blob = grabSyncBlob(msg, desc, attachment);
            if (blob) {
                commitBlob(id, attachment, blob);
            }
        };
        try {
            mediaData.on("change:mediaBlob", onChange);
            mediaData.on("change:mediaStage", onChange);
            mediaDataCleanups.set(id, () => {
                mediaData.off?.("change:mediaBlob", onChange);
                mediaData.off?.("change:mediaStage", onChange);
            });
        } catch {
            // Ignore models with non-Backbone mediaData.
        }
    };

    const hookPassiveCaches = () => {
        const bindBlobCache = (mod: Record<string, unknown> | undefined) => {
            if (stopped || !mod) return;
            cachedBlobCacheModule = mod;
            const cache = mod.InMemoryMediaBlobCache as Record<string, unknown> | undefined;
            if (!cache || hookedTargets.has(cache) || typeof ctx.wrap !== "function") return;
            hookedTargets.add(cache);
            for (const method of ["put", "replace"]) {
                if (typeof cache[method] !== "function") continue;
                ctx.wrap(
                    cache,
                    method,
                    (original, ...args) => {
                        const filehash = typeof args[0] === "string" ? args[0] : "";
                        const blob = args[1];
                        const result = original(...args);
                        if (filehash) handleFilehashBlobArrival(filehash, blob);
                        return result;
                    },
                    `antiRevoke.blobCache.${method}`
                );
            }
        };

        const bindMediaStorage = (mod: Record<string, unknown> | undefined) => {
            if (stopped || !mod || hookedTargets.has(mod) || typeof ctx.wrap !== "function") return;
            hookedTargets.add(mod);
            if (typeof mod.disassociateMediaFromMsg === "function") {
                ctx.wrap(
                    mod,
                    "disassociateMediaFromMsg",
                    (original, ...args) => {
                        try {
                            const mediaObj = args[0] as
                                | { filehash?: unknown; mediaBlob?: unknown }
                                | undefined;
                            const msg = args[1] as Record<string, unknown> | undefined;
                            const filehash =
                                typeof mediaObj?.filehash === "string"
                                    ? mediaObj.filehash
                                    : typeof msg?.filehash === "string"
                                      ? msg.filehash
                                      : "";
                            if (filehash) {
                                const syncBlob =
                                    forceBlobFrom(mediaObj?.mediaBlob) ?? resolveBlobCache()?.get?.(filehash);
                                if (syncBlob) handleFilehashBlobArrival(filehash, syncBlob);
                            }
                        } catch {
                            // Never obstruct native media disassociation.
                        }
                        return original(...args);
                    },
                    "antiRevoke.mediaStorage.disassociateMediaFromMsg"
                );
            }
        };

        bindBlobCache(ctx.alias("mediaBlobCache") as Record<string, unknown> | undefined);
        bindMediaStorage(ctx.alias("mediaStorage") as Record<string, unknown> | undefined);
        cachedMediaStoreModule = ctx.alias("mediaStore") as Record<string, unknown> | undefined;
        cachedDownloadsModule = ctx.alias("downloads") as Record<string, unknown> | undefined;
        cachedMmsTypesModule = ctx.alias("mmsMediaTypes") as Record<string, unknown> | undefined;
        cachedOfflineDeliveryModule = ctx.alias("offlineDelivery") as Record<string, unknown> | undefined;

        ctx.onModule?.("WAWebMediaInMemoryBlobCache", exports => bindBlobCache(exports));
        ctx.onModule?.("WAWebMediaStorage", exports => bindMediaStorage(exports));
        ctx.onModule?.("WAWebMediaStore", exports => {
            if (!stopped) cachedMediaStoreModule = exports;
        });
        ctx.onModule?.("WAWebDownloadManager", exports => {
            if (!stopped) cachedDownloadsModule = exports;
        });
        ctx.onModule?.("WAWebMmsMediaTypes", exports => {
            if (!stopped) cachedMmsTypesModule = exports;
        });
        ctx.onModule?.("WAWebEventsWaitForOfflineDeliveryEnd", exports => {
            if (!stopped) cachedOfflineDeliveryModule = exports;
        });
    };

    hookPassiveCaches();

    const executeDownload = async (task: QueuedTask): Promise<void> => {
        const { id, msg, attachment, desc, estimatedSize, reserved } = task;
        let saved = false;
        const controller = new AbortController();
        activeControllers.set(id, controller);
        try {
            if (stopped || ctx.settings.retainMedia === false || captured.has(id)) return;

            const syncHit = grabSyncBlob(msg, desc, attachment);
            if (syncHit) {
                saved = commitBlob(id, attachment, syncHit);
                return;
            }

            emitProgress(id, { loaded: 0, total: desc?.size || attachment.size || 0, status: "downloading" });

            // 1. Check WhatsApp's local LruMediaStore on disk before touching CDN.
            const store = resolveMediaStore();
            if (desc?.filehash && typeof store?.get === "function") {
                try {
                    const stored = await store.get(desc.filehash);
                    if (stopped || captured.has(id)) return;
                    const blob = unwrapStoredBuffer(stored, desc.mimetype || attachment.mime);
                    if (blob && blob.size > 0 && blob.size <= MAX_FILE_BYTES) {
                        saved = commitBlob(id, attachment, blob);
                        return;
                    }
                } catch {
                    // Continue to network decryption when local cache misses.
                }
            }

            // 2. Revoke-independent direct download via snapshotted MediaDescriptor.
            const manager = resolveDownloadManager();
            if (
                desc &&
                hasImmutableCredentials(desc) &&
                typeof manager?.downloadAndMaybeDecrypt === "function"
            ) {
                let waitedForOffline = false;
                for (let attempt = 0; attempt < 4; attempt++) {
                    if (stopped || captured.has(id) || controller.signal.aborted) return;
                    try {
                        const raw = await manager.downloadAndMaybeDecrypt({
                            directPath: desc.directPath,
                            encFilehash: desc.encFilehash,
                            filehash: desc.filehash,
                            mediaKey: desc.mediaKey,
                            mediaKeyTimestamp: desc.mediaKeyTimestamp,
                            staticUrl: desc.staticUrl || undefined,
                            type: desc.mmsMediaType,
                            mimetype: desc.mimetype,
                            signal: controller.signal,
                            isViewOnce: desc.isViewOnce,
                            downloadOrigin: 1,
                            downloadQpl: NOOP_QPL,
                            onProgress: (ev: Record<string, unknown>) => {
                                if (stopped || captured.has(id)) return;
                                const loaded = Math.max(0, Number(ev?.loaded) || 0);
                                const total = Math.max(
                                    loaded,
                                    Number(ev?.total) || desc.size || attachment.size || 0
                                );
                                emitProgress(id, { loaded, total, status: "downloading" });
                            }
                        });
                        if (stopped || captured.has(id)) return;
                        const blob = unwrapStoredBuffer(raw, desc.mimetype || attachment.mime);
                        if (blob && blob.size > 0 && blob.size <= MAX_FILE_BYTES) {
                            saved = commitBlob(id, attachment, blob, desc.filename || attachment.name);
                            return;
                        }
                        break;
                    } catch (err) {
                        if (stopped || captured.has(id) || controller.signal.aborted) return;
                        const isAbort =
                            err instanceof Error && (err.name === "AbortError" || /abort/i.test(err.message));
                        if (isAbort && attempt < 2) {
                            await new Promise(resolve => setTimeout(resolve, 60 * (attempt + 1)));
                            continue;
                        }
                        // During Blocking Offline Resume mediaHosts may not be populated yet.
                        if (!waitedForOffline && (await waitForOfflineReady())) {
                            waitedForOffline = true;
                            continue;
                        }
                        if (attempt === 0) {
                            await new Promise(resolve => setTimeout(resolve, 120));
                            continue;
                        }
                        break;
                    }
                }
            }

            // 3. Compatibility fallback via WAWebFileSaverDownloadData when direct
            //    downloadManager is absent (including unit test doubles) and the model
            //    has not already been wiped by revoke.
            if (stopped || captured.has(id) || msg.type === "revoked") return;
            const native = ctx.alias("downloadData") as
                | {
                      getMsgDownloadData?: (
                          msg: unknown,
                          abort: boolean
                      ) => Promise<{ blob: Blob; name: string }>;
                  }
                | undefined;
            if (typeof native?.getMsgDownloadData === "function") {
                const data = await native.getMsgDownloadData(msg, false);
                if (stopped || captured.has(id) || ctx.settings.retainMedia === false) return;
                if (data?.blob instanceof Blob && data.blob.size > 0 && data.blob.size <= MAX_FILE_BYTES) {
                    saved = commitBlob(id, attachment, data.blob, data.name || attachment.name);
                }
            }
        } catch {
            // Missing/expired media remains a metadata-only card, never an encoded preview.
        } finally {
            activeControllers.delete(id);
            pending.delete(id);
            emitProgress(id, undefined);
            if (!saved && reserved) {
                scheduledBytes = Math.max(0, scheduledBytes - estimatedSize);
            }
        }
    };

    const pump = () => {
        while (!stopped && active < LIVE_CONCURRENCY && queue.length) {
            queue.sort((a, b) => a.priority - b.priority);
            const next = queue.shift()!;
            active++;
            void executeDownload(next).finally(() => {
                active--;
                pump();
            });
        }
    };

    const priorityFor = (source: "live" | "seed" | "offline" | "revoke", size: number): number => {
        if (source === "revoke") return 0;
        if (size > 0 && size <= 2 * 1024 * 1024) return 1;
        return 2;
    };

    const scheduleDownload = (
        id: string,
        msg: Record<string, unknown>,
        attachment: StoredAttachment,
        desc: MediaDescriptor | undefined,
        source: "live" | "revoke"
    ) => {
        if (stopped || ctx.settings.retainMedia === false || captured.has(id)) return;
        if (attachment.size > MAX_FILE_BYTES) return;

        const existingIndex = queue.findIndex(item => item.id === id);
        if (existingIndex >= 0) {
            const existing = queue[existingIndex]!;
            if (desc && !existing.desc) existing.desc = desc;
            existing.priority = Math.min(existing.priority, priorityFor(source, attachment.size));
            pump();
            return;
        }
        if (pending.has(id)) return;

        const isRevoke = source === "revoke" || revokedIds.has(id);
        const estimatedSize = Number.isFinite(attachment.size) && attachment.size > 0 ? attachment.size : 0;
        const canDownloadZeroSize =
            estimatedSize === 0 &&
            ((ZERO_SIZE_RESCUE_KINDS.has(attachment.kind) && hasImmutableCredentials(desc)) ||
                (isRevoke && hasImmutableCredentials(desc)));

        if (estimatedSize <= 0 && !canDownloadZeroSize) return;

        const now = Date.now();
        if (now - windowStartedAt >= DOWNLOAD_WINDOW_MS) {
            windowStartedAt = now;
            scheduledBytes = 0;
        }
        if (!isRevoke && scheduledBytes + estimatedSize > MAX_WINDOW_DOWNLOAD_BYTES) {
            return;
        }

        const reserved = !isRevoke && estimatedSize > 0;
        if (reserved) scheduledBytes += estimatedSize;

        if (queue.length >= MAX_QUEUE) {
            let dropIndex = -1;
            for (let i = queue.length - 1; i >= 0; i--) {
                if (queue[i]!.priority > 0) {
                    dropIndex = i;
                    break;
                }
            }
            if (dropIndex < 0) {
                if (reserved) scheduledBytes = Math.max(0, scheduledBytes - estimatedSize);
                return;
            }
            const dropped = queue.splice(dropIndex, 1)[0]!;
            pending.delete(dropped.id);
            emitProgress(dropped.id, undefined);
            if (dropped.reserved) scheduledBytes = Math.max(0, scheduledBytes - dropped.estimatedSize);
        }

        pending.add(id);
        emitProgress(id, { loaded: 0, total: estimatedSize, status: "queued" });
        queue.push({
            id,
            msg,
            attachment,
            desc,
            priority: priorityFor(source, estimatedSize),
            estimatedSize,
            reserved
        });
        pump();
    };

    ctx.dispose(() => {
        stopped = true;
        queue.length = 0;
        for (const controller of activeControllers.values()) controller.abort();
        activeControllers.clear();
        for (const off of mediaDataCleanups.values()) {
            try {
                off();
            } catch {
                // Ignore cleanup errors during dispose.
            }
        }
        mediaDataCleanups.clear();
        progressById.clear();
        progressListeners.clear();
        descriptors.clear();
        attachmentsById.clear();
        latestMsgById.clear();
        idsByFilehash.clear();
        pending.clear();
        captured.clear();
        revokedIds.clear();
    });

    const capture = ((
        id: string,
        msg: Record<string, unknown>,
        attachment: StoredAttachment,
        options?: CaptureOptions
    ) => {
        if (stopped || ctx.settings.retainMedia === false || captured.has(id)) return;
        const source = options?.source ?? "live";
        if (attachment.size > MAX_FILE_BYTES) return;

        latestMsgById.set(id, msg);
        if (latestMsgById.size > 10_000) latestMsgById.delete(latestMsgById.keys().next().value!);

        const resolveType = resolveMmsTypes()?.getMsgMediaType;
        const desc = mediaDescriptorOf(msg, attachment, resolveType) ?? attachment.descriptor;
        indexDescriptor(id, attachment, desc);

        const syncBlob = grabSyncBlob(msg, desc, attachment);
        if (syncBlob) {
            commitBlob(id, attachment, syncBlob, desc?.filename || attachment.name);
            return;
        }

        if (source === "revoke") {
            revokedIds.add(id);
        } else {
            attachMediaDataWatcher(id, msg, attachment, desc);
        }

        if (source === "seed" || source === "offline") {
            // Seed and offline catch-up keep descriptors + passive RAM watchers
            // without burning the network budget; any revoke escalates immediately.
            return;
        }

        scheduleDownload(id, msg, attachment, desc, source);
    }) as MediaCaptureHandle;

    capture.onRevoke = (
        id: string,
        msg?: Record<string, unknown>,
        persistedAttachment?: StoredAttachment
    ) => {
        if (stopped || ctx.settings.retainMedia === false || captured.has(id)) return;
        revokedIds.add(id);

        const targetMsg = msg ?? latestMsgById.get(id);
        let attachment = attachmentsById.get(id) ?? persistedAttachment;
        if (persistedAttachment?.descriptor && attachment) {
            indexDescriptor(id, attachment, persistedAttachment.descriptor);
        }
        if (!attachment && targetMsg) {
            attachment =
                targetMsg.type === "revoked" ? attachmentFromRevoked(targetMsg) : attachmentOf(targetMsg);
        }
        if (targetMsg) {
            const resolveType = resolveMmsTypes()?.getMsgMediaType;
            const freshDesc = mediaDescriptorOf(targetMsg, attachment, resolveType);
            if (attachment) indexDescriptor(id, attachment, freshDesc);
            else if (freshDesc) {
                attachment = {
                    kind:
                        freshDesc.mmsMediaType === "sticker"
                            ? "sticker"
                            : freshDesc.mmsMediaType === "image"
                              ? "image"
                              : freshDesc.mmsMediaType === "video" || freshDesc.mmsMediaType === "ptv"
                                ? "video"
                                : freshDesc.mmsMediaType === "audio" || freshDesc.mmsMediaType === "ptt"
                                  ? "audio"
                                  : "document",
                    mime: freshDesc.mimetype || "application/octet-stream",
                    name: freshDesc.filename || "attachment",
                    size: freshDesc.size,
                    ...(freshDesc.filehash ? { filehash: freshDesc.filehash } : {})
                };
                indexDescriptor(id, attachment, freshDesc);
            }
        }

        if (!attachment) return;
        const desc = descriptors.get(id) ?? attachment.descriptor;
        const syncBlob = grabSyncBlob(targetMsg, desc, attachment);
        if (syncBlob) {
            commitBlob(id, attachment, syncBlob, desc?.filename || attachment.name);
            return;
        }

        // If already actively downloading in-flight, keep it running — do NOT abort.
        if (activeControllers.has(id)) return;

        scheduleDownload(id, targetMsg ?? {}, attachment, desc, "revoke");
    };

    capture.getProgress = (id: string) => progressById.get(id);

    capture.subscribeProgress = (id: string, fn: (progress: DownloadProgress | undefined) => void) => {
        let set = progressListeners.get(id);
        if (!set) {
            set = new Set();
            progressListeners.set(id, set);
        }
        set.add(fn);
        return () => {
            set?.delete(fn);
            if (set?.size === 0) progressListeners.delete(id);
        };
    };

    capture.hasDescriptor = (id: string) => descriptors.has(id);

    capture.getDescriptor = (id: string) => descriptors.get(id);

    capture.retryFromDescriptor = (id: string, attachment: StoredAttachment) => {
        if (stopped || ctx.settings.retainMedia === false || captured.has(id)) return;
        const desc = descriptors.get(id) ?? attachment.descriptor;
        if (!desc) return;
        revokedIds.add(id);
        indexDescriptor(id, attachment, desc);
        const syncBlob = grabSyncBlob(latestMsgById.get(id), desc, attachment);
        if (syncBlob) {
            commitBlob(id, attachment, syncBlob, desc.filename || attachment.name);
            return;
        }
        if (activeControllers.has(id) || pending.has(id)) return;
        scheduleDownload(id, latestMsgById.get(id) ?? {}, attachment, desc, "revoke");
    };

    return capture;
}

export { renderAttachment } from "./attachment-view";

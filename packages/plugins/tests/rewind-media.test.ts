import type { PluginContext } from "@whatsforge/core";
import { expect, it, vi } from "vitest";
import {
    attachmentOf,
    normalizeHistory,
    type StoredAttachment,
    type StoredMessageHistory
} from "../anti-revoke/history";
import { mediaCapture } from "../anti-revoke/media";

const attachment: StoredAttachment = {
    name: "example.pdf",
    mime: "application/pdf",
    size: 128,
    kind: "document"
};

function fixture() {
    const download = vi.fn(async () => ({ blob: new Blob(["synthetic"]), name: "example.pdf" }));
    const save = vi.fn();
    let stop: () => void = () => undefined;
    const ctx = {
        settings: { retainMedia: true },
        alias: () => ({ getMsgDownloadData: download }),
        dispose: (fn: () => void) => {
            stop = fn;
        }
    } as unknown as PluginContext;
    return { capture: mediaCapture(ctx, save), save, download, stop: () => stop() };
}

it("bounds native downloads, skips unknown sizes, and does not redownload captured files", async () => {
    const f = fixture();
    f.capture("unknown", {}, { ...attachment, size: 0 });
    f.capture("large", {}, { ...attachment, size: 65 * 1024 * 1024 });
    expect(f.download).not.toHaveBeenCalled();
    f.capture("one", {}, attachment);
    await vi.waitFor(() => expect(f.save).toHaveBeenCalledOnce());
    f.capture("one", {}, attachment);
    expect(f.download).toHaveBeenCalledOnce();
    f.stop();
});

it("limits automatic native downloads to the session byte budget", async () => {
    const f = fixture();
    for (let i = 0; i < 6; i++) f.capture(String(i), {}, { ...attachment, size: 64 * 1024 * 1024 });
    await vi.waitFor(() => expect(f.download).toHaveBeenCalledTimes(4));
    expect(f.save).toHaveBeenCalledTimes(4);
    f.stop();
});

it("discards a download that finishes after disable", async () => {
    const f = fixture();
    f.capture("one", {}, attachment);
    f.stop();
    await Promise.resolve();
    expect(f.save).not.toHaveBeenCalled();
});

it("migrates legacy PDF preview and deletion rows into one captured version", () => {
    const encoded = `/9j/${"A".repeat(100)}`;
    const record = normalizeHistory({
        originalText: encoded,
        currentText: "",
        isDeleted: true,
        createdAt: 1,
        revisions: [
            { text: encoded, timestamp: 1 },
            { text: "", timestamp: 2 },
            { text: "", timestamp: 3, isDeleted: true }
        ]
    } as StoredMessageHistory);
    expect(record.revisions).toEqual([{ text: "", timestamp: 1 }]);
    expect(record.deletedAt).toBe(3);
    expect(record.isEdited).toBe(false);
});

it("captures stickers and photos synchronously from InMemoryMediaBlobCache when mediaBlob is absent", () => {
    const stickerBlob = new Blob(["RIFFWEBPV"], { type: "image/webp" });
    const cache = new Map<string, Blob>([["hash-sticker-1", stickerBlob]]);
    const save = vi.fn();
    let stop: () => void = () => undefined;
    const downloadAndMaybeDecrypt = vi.fn();
    const ctx = {
        settings: { retainMedia: true },
        alias: (name: string) =>
            name === "mediaBlobCache"
                ? {
                      InMemoryMediaBlobCache: {
                          get: (k: string) => cache.get(k),
                          put: vi.fn(),
                          replace: vi.fn()
                      }
                  }
                : name === "downloads"
                  ? { downloadManager: { downloadAndMaybeDecrypt } }
                  : undefined,
        dispose: (fn: () => void) => {
            stop = fn;
        }
    } as unknown as PluginContext;

    const capture = mediaCapture(ctx, save);
    const msg = {
        id: "false_c@c.us_STK1",
        type: "sticker",
        filehash: "hash-sticker-1",
        encFilehash: "enc-1",
        directPath: "/v/t62.15575-24/1",
        mediaKey: "key-1",
        mimetype: "",
        isAnimated: true
    };
    const att = attachmentOf(msg)!;
    expect(att.mime).toBe("image/webp");
    expect(att.kind).toBe("sticker");

    capture("false_c@c.us_STK1", msg, att, { source: "seed" });
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]?.[1].blob).toBe(stickerBlob);
    expect(downloadAndMaybeDecrypt).not.toHaveBeenCalled();
    stop();
});

it("captures late InMemoryMediaBlobCache.put and mediaData change:mediaBlob events", () => {
    const cacheMap = new Map<string, Blob>();
    const blobCache = {
        get: (k: string) => cacheMap.get(k),
        put: (k: string, b: Blob) => cacheMap.set(k, b),
        replace: (k: string, b: Blob) => cacheMap.set(k, b)
    };
    const save = vi.fn();
    const cleanup: Array<() => void> = [];
    const ctx = {
        settings: { retainMedia: true },
        alias: (name: string) =>
            name === "mediaBlobCache" ? { InMemoryMediaBlobCache: blobCache } : undefined,
        wrap: (target: Record<string, any>, key: string, wrapper: (...args: any[]) => any) => {
            const original = target[key];
            target[key] = (...args: unknown[]) => wrapper(original, ...args);
            cleanup.push(() => {
                target[key] = original;
            });
        },
        dispose: (fn: () => void) => cleanup.push(fn)
    } as unknown as PluginContext;

    const capture = mediaCapture(ctx, save);

    // 1. Passive InMemoryMediaBlobCache.put arrival for a queued/zero-credential sticker.
    const msg1 = { id: "m1", type: "sticker", filehash: "fh-put", mimetype: "image/webp" };
    capture("m1", msg1, attachmentOf(msg1)!, { source: "seed" });
    expect(save).not.toHaveBeenCalled();
    const lateSticker = new Blob(["webp-bytes"], { type: "image/webp" });
    blobCache.put("fh-put", lateSticker);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]?.[0]).toBe("m1");

    // 2. Passive Backbone change:mediaBlob arrival on mediaData.
    const listeners = new Map<string, Set<() => void>>();
    const lateVideo = new Blob(["mp4-bytes"], { type: "video/mp4" });
    const msg2: Record<string, any> = {
        id: "m2",
        type: "video",
        size: 1024,
        mediaData: {
            on: (ev: string, fn: () => void) => {
                if (!listeners.has(ev)) listeners.set(ev, new Set());
                listeners.get(ev)!.add(fn);
            },
            off: (ev: string, fn: () => void) => listeners.get(ev)?.delete(fn),
            mediaBlob: undefined
        }
    };
    capture("m2", msg2, attachmentOf(msg2)!, { source: "seed" });
    msg2.mediaData.mediaBlob = { forceToBlob: () => lateVideo };
    for (const fn of listeners.get("change:mediaBlob") ?? []) fn();
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]?.[0]).toBe("m2");
    expect(save.mock.calls[1]?.[1].blob).toBe(lateVideo);

    for (const fn of cleanup.reverse()) fn();
});

it("survives Delete for Everyone mid-download with AbortError retry and progress emission", async () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    let attempt = 0;
    const downloadAndMaybeDecrypt = vi.fn(async (opts: Record<string, any>) => {
        attempt++;
        expect(opts.directPath).toBe("/v/t62.7118-24/file");
        expect(opts.mediaKey).toBe("secret-key");
        opts.onProgress?.({ loaded: 4, total: 8 });
        if (attempt === 1) {
            const abortErr = new Error("native abort on revoke");
            abortErr.name = "AbortError";
            throw abortErr;
        }
        return payload.buffer;
    });

    const save = vi.fn();
    let stop: () => void = () => undefined;
    const ctx = {
        settings: { retainMedia: true },
        alias: (name: string) =>
            name === "downloads"
                ? { downloadManager: { downloadAndMaybeDecrypt } }
                : name === "mmsMediaTypes"
                  ? { getMsgMediaType: () => "document" }
                  : undefined,
        dispose: (fn: () => void) => {
            stop = fn;
        }
    } as unknown as PluginContext;

    const capture = mediaCapture(ctx, save);
    const seenProgress: Array<number | undefined> = [];
    const off = capture.subscribeProgress("m-big", p => seenProgress.push(p?.loaded));

    const msg: Record<string, unknown> = {
        id: "m-big",
        type: "document",
        filename: "report.pdf",
        mimetype: "application/pdf",
        size: 8,
        filehash: "fh-big",
        encFilehash: "enc-big",
        directPath: "/v/t62.7118-24/file",
        mediaKey: "secret-key"
    };

    capture("m-big", msg, attachmentOf(msg)!, { source: "live" });
    // Simulate WhatsApp clearing model fields immediately when Delete for Everyone arrives.
    Object.assign(msg, {
        type: "revoked",
        mediaData: undefined,
        directPath: undefined,
        mediaKey: undefined,
        encFilehash: undefined,
        filehash: undefined
    });
    capture.onRevoke("m-big", msg);

    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce(), { timeout: 2000 });
    expect(downloadAndMaybeDecrypt).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[0]?.[1].blob.size).toBe(8);
    expect(seenProgress).toContain(4);
    expect(seenProgress.at(-1)).toBeUndefined();

    off();
    stop();
});

it("keeps seed captures with uncached CDN files out of the network queue", () => {
    const download = vi.fn(async () => ({ blob: new Blob(["x"]), name: "a.bin" }));
    const save = vi.fn();
    let stop: () => void = () => undefined;
    const ctx = {
        settings: { retainMedia: true },
        alias: (name: string) => (name === "downloadData" ? { getMsgDownloadData: download } : undefined),
        dispose: (fn: () => void) => {
            stop = fn;
        }
    } as unknown as PluginContext;

    const capture = mediaCapture(ctx, save);
    const msg = {
        id: "seed-1",
        type: "image",
        mimetype: "image/jpeg",
        size: 4096,
        filehash: "fh-seed",
        encFilehash: "enc-seed",
        directPath: "/v/seed",
        mediaKey: "mk-seed"
    };
    capture("seed-1", msg, attachmentOf(msg)!, { source: "seed" });
    expect(download).not.toHaveBeenCalled();
    expect(capture.hasDescriptor("seed-1")).toBe(true);
    stop();
});

it("waits for offline delivery completion and retries revoked media downloads from persisted descriptors", async () => {
    const payload = new Uint8Array([9, 8, 7, 6]);
    let offlineDone = false;
    let releaseOffline!: () => void;
    const offlinePromise = new Promise<void>(resolve => {
        releaseOffline = () => {
            offlineDone = true;
            resolve();
        };
    });
    let attempts = 0;
    const downloadAndMaybeDecrypt = vi.fn(async () => {
        attempts++;
        if (attempts === 1) throw new Error("mediaHosts unavailable during offline resume");
        return payload.buffer;
    });

    const save = vi.fn();
    let stop: () => void = () => undefined;
    const ctx = {
        settings: { retainMedia: true },
        alias: (name: string) =>
            name === "downloads"
                ? { downloadManager: { downloadAndMaybeDecrypt } }
                : name === "offlineDelivery"
                  ? {
                        isOfflineDeliveryEnd: () => offlineDone,
                        waitForOfflineDeliveryEnd: () => offlinePromise
                    }
                  : undefined,
        dispose: (fn: () => void) => {
            stop = fn;
        }
    } as unknown as PluginContext;

    const capture = mediaCapture(ctx, save);
    const persistedAttachment: StoredAttachment = {
        kind: "video",
        mime: "video/mp4",
        name: "clip.mp4",
        size: 4,
        filehash: "fh-off-1",
        descriptor: {
            filehash: "fh-off-1",
            encFilehash: "enc-off-1",
            directPath: "/v/off-1",
            mediaKey: "mk-off-1",
            deprecatedMms3Url: "",
            staticUrl: "",
            mimetype: "video/mp4",
            msgType: "video",
            mmsMediaType: "video",
            size: 4,
            filename: "clip.mp4",
            isGif: false,
            isNewsletter: false,
            isViewOnce: false,
            isAnimated: false,
            isLottie: false
        }
    };

    capture.retryFromDescriptor("off-vid-1", persistedAttachment);
    await vi.waitFor(() => expect(downloadAndMaybeDecrypt).toHaveBeenCalledTimes(1));
    releaseOffline();
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce(), { timeout: 2000 });
    expect(downloadAndMaybeDecrypt).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[0]?.[1].blob.size).toBe(4);
    expect(save.mock.calls[0]?.[1].descriptor?.directPath).toBe("/v/off-1");
    stop();
});

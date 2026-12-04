import type { PluginContext } from "@whatsforge/core";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import history from "../anti-revoke";

afterEach(() => vi.unstubAllGlobals());

/** Native hooks are synchronous; storage intentionally remains unopened until after the action. */
function captureFixture(loaded: Record<string, unknown>[] = [], actions: Record<string, any> = {}) {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });
    const handlers = new Map<string, (msg: Record<string, unknown>) => void>();
    const cleanup: Array<() => void> = [];
    const ctx = {
        settings: { notifyOnRevoke: false, retentionDays: 30 },
        alias: (name: string) =>
            name === "messages"
                ? { MsgCollection: { getModelsArray: () => loaded } }
                : name === "revokeMessage"
                  ? actions
                  : undefined,
        messageId: (msg: Record<string, unknown>) => msg.id,
        onMessage: (event: string, handler: (msg: Record<string, unknown>) => void) =>
            handlers.set(event, handler),
        wrap: (target: Record<string, any>, key: string, wrapper: (...args: any[]) => any) => {
            const original = target[key];
            target[key] = (...args: unknown[]) => wrapper(original, ...args);
            cleanup.push(() => {
                target[key] = original;
            });
        },
        dispose: (fn: () => void) => cleanup.push(fn),
        style: () => undefined,
        interval: () => undefined,
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;
    history.start?.(ctx);
    const ready = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("whatsforge_anti_revoke_v1");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    return {
        handlers,
        async read(id: string): Promise<any> {
            const db = await ready;
            return new Promise(resolve => {
                const request = db.transaction("messages").objectStore("messages").get(id);
                request.onsuccess = () => resolve(request.result);
            });
        },
        async stop() {
            const db = await ready;
            for (const fn of cleanup.reverse()) fn();
            db.close();
        }
    };
}

it("snapshots loaded text and captions before deletion while storage opens, excluding tombstones", async () => {
    const original = "false_synthetic@g.us_LOADED_member@lid";
    const msg: Record<string, unknown> = {
        id: original,
        author: { toString: () => "member@lid" },
        body: "",
        caption: "Synthetic caption",
        t: 1234
    };
    const tombstone = "false_synthetic@g.us_TOMBSTONE_member@lid";
    const fixture = captureFixture([msg, { id: tombstone, type: "revoked", body: "Deleted notice" }]);
    try {
        Object.assign(msg, {
            id: "false_synthetic@g.us_DELETION_member@lid",
            protocolMessageKey: original,
            type: "revoked",
            caption: undefined,
            author: undefined,
            t: 5678
        });
        fixture.handlers.get("revoked")?.(msg);
        await vi.waitFor(async () => {
            const record = await fixture.read(original);
            expect(record).toMatchObject({
                chatId: "synthetic@g.us",
                sender: "member@lid",
                originalText: "Synthetic caption",
                isDeleted: true,
                createdAt: 1234000
            });
            expect(record.revisions).toHaveLength(1);
        });
        expect(await fixture.read(tombstone)).toBeUndefined();
        expect(await fixture.read(String(msg.id))).toBeUndefined();
    } finally {
        await fixture.stop();
    }
});

it("does not drop live messages or revokes after >2,500 startup-hydrated models", async () => {
    const loaded: Record<string, unknown>[] = [];
    for (let i = 0; i < 2500; i++) {
        loaded.push({
            id: `false_seed@c.us_HIST_${i}`,
            type: "image",
            mimetype: "image/jpeg",
            size: 1024,
            body: ""
        });
    }
    const fixture = captureFixture(loaded);
    const liveId = "false_live@c.us_URGENT";
    const liveMsg: Record<string, unknown> = {
        id: liveId,
        type: "chat",
        body: "Live secret before revoke",
        t: 9999
    };
    try {
        fixture.handlers.get("added")?.(liveMsg);
        Object.assign(liveMsg, {
            id: "false_live@c.us_REVOKED",
            protocolMessageKey: liveId,
            type: "revoked",
            body: undefined
        });
        fixture.handlers.get("revoked")?.(liveMsg);
        await vi.waitFor(async () => {
            const record = await fixture.read(liveId);
            expect(record).toMatchObject({
                originalText: "Live secret before revoke",
                isDeleted: true
            });
        });
    } finally {
        await fixture.stop();
    }
});

it("captures message and same-batch revoke via MsgCollection.processMultipleMessages", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });

    const onModuleHandlers = new Map<string, Array<(mod: Record<string, unknown>) => void>>();
    const msgCollection: Record<string, any> = {
        getModelsArray: () => [],
        processMultipleMessages: vi.fn()
    };
    const cleanup: Array<() => void> = [];
    const ctx = {
        settings: { notifyOnRevoke: false, retentionDays: 30, retainMedia: true },
        alias: (name: string) => (name === "messages" ? { MsgCollection: msgCollection } : undefined),
        onModule: (name: string, fn: (mod: Record<string, unknown>) => void) => {
            if (!onModuleHandlers.has(name)) onModuleHandlers.set(name, []);
            onModuleHandlers.get(name)!.push(fn);
        },
        messageId: (msg: Record<string, unknown>) => msg.id,
        onMessage: () => undefined,
        wrap: (target: Record<string, any>, key: string, wrapper: (...args: any[]) => any) => {
            const original = target[key];
            target[key] = (...args: unknown[]) => wrapper(original, ...args);
            cleanup.push(() => {
                target[key] = original;
            });
        },
        dispose: (fn: () => void) => cleanup.push(fn),
        style: () => undefined,
        interval: () => undefined,
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;

    history.start?.(ctx);

    // Late-loaded WAWebRevokeMsgAction via ctx.onModule should still bind cleanly.
    const lateRevokeAction: Record<string, any> = {
        revoke: vi.fn((m: Record<string, unknown>) => {
            Object.assign(m, { type: "revoked", body: undefined });
        })
    };
    for (const fn of onModuleHandlers.get("WAWebRevokeMsgAction") ?? []) {
        fn(lateRevokeAction);
    }

    const batchId = "false_batch@c.us_MSG1";
    msgCollection.processMultipleMessages(
        {},
        [
            { id: batchId, type: "chat", body: "Batch text", t: 100 },
            { id: "false_batch@c.us_REVOKE1", protocolMessageKey: batchId, type: "revoked" }
        ],
        { isHistory: false }
    );
    const lateMsg: Record<string, unknown> = {
        id: "false_batch@c.us_LATEREV",
        type: "chat",
        body: "Caught by lazy WAWebRevokeMsgAction"
    };
    lateRevokeAction.revoke(lateMsg);

    const db = await new Promise<IDBDatabase>(resolve => {
        const req = indexedDB.open("whatsforge_anti_revoke_v1");
        req.onsuccess = () => resolve(req.result);
    });
    const read = (id: string) =>
        new Promise<any>(resolve => {
            const req = db.transaction("messages").objectStore("messages").get(id);
            req.onsuccess = () => resolve(req.result);
        });

    try {
        await vi.waitFor(async () => {
            expect((await read(batchId))?.originalText).toBe("Batch text");
            expect((await read("false_batch@c.us_LATEREV"))?.originalText).toBe(
                "Caught by lazy WAWebRevokeMsgAction"
            );
        });
    } finally {
        for (const fn of cleanup.reverse()) fn();
        db.close();
    }
});

it("recovers sticker/media credentials remaining on a revoked model", async () => {
    const stickerBytes = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]);
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });

    const handlers = new Map<string, (msg: Record<string, unknown>) => void>();
    const cleanup: Array<() => void> = [];
    const ctx = {
        settings: { notifyOnRevoke: false, retentionDays: 30, retainMedia: true },
        alias: (name: string) =>
            name === "messages"
                ? { MsgCollection: { getModelsArray: () => [] } }
                : name === "downloads"
                  ? { downloadManager: { downloadAndMaybeDecrypt: vi.fn(async () => stickerBytes.buffer) } }
                  : undefined,
        messageId: (msg: Record<string, unknown>) => msg.id,
        onMessage: (ev: string, fn: (msg: Record<string, unknown>) => void) => handlers.set(ev, fn),
        wrap: (target: Record<string, any>, key: string, wrapper: (...args: any[]) => any) => {
            const original = target[key];
            target[key] = (...args: unknown[]) => wrapper(original, ...args);
            cleanup.push(() => {
                target[key] = original;
            });
        },
        dispose: (fn: () => void) => cleanup.push(fn),
        style: () => undefined,
        interval: () => undefined,
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;

    history.start?.(ctx);
    const id = "false_c@c.us_REV_STK";
    handlers.get("revoked")?.({
        id: "false_c@c.us_REV_WRAP",
        protocolMessageKey: id,
        type: "revoked",
        mimetype: "image/webp",
        size: 12,
        filehash: "fh-rev-stk",
        encFilehash: "enc-rev-stk",
        directPath: "/v/rev-stk",
        mediaKey: "mk-rev-stk"
    });

    const db = await new Promise<IDBDatabase>(resolve => {
        const req = indexedDB.open("whatsforge_anti_revoke_v1");
        req.onsuccess = () => resolve(req.result);
    });
    try {
        await vi.waitFor(async () => {
            const record = await new Promise<any>(resolve => {
                const req = db.transaction("messages").objectStore("messages").get(id);
                req.onsuccess = () => resolve(req.result);
            });
            expect(record?.isDeleted).toBe(true);
            expect(record?.attachment?.kind).toBe("sticker");
            expect(record?.attachment?.blob?.size).toBe(12);
        });
    } finally {
        for (const fn of cleanup.reverse()) fn();
        db.close();
    }
});

it.each(["sendRevoke", "revoke"])(
    "captures the native %s argument before it clears and rekeys the model",
    async method => {
        const original = "true_synthetic@c.us_BEFORE";
        const msg: Record<string, unknown> = { id: original, body: "Before native deletion" };
        const actions: Record<string, any> = {};
        let fixture: ReturnType<typeof captureFixture>;
        const native = vi.fn((input: any, options: unknown) => {
            expect(input).toBe(method === "sendRevoke" ? envelope : msg);
            expect(options).toBe(settings);
            Object.assign(msg, {
                protocolMessageKey: original,
                id: "true_synthetic@c.us_AFTER",
                body: undefined,
                type: "revoked"
            });
            fixture.handlers.get("revoked")?.(msg);
            return "native result";
        });
        actions[method] = native;
        fixture = captureFixture([], actions);
        const envelope = { type: "message", data: msg };
        const settings = { synthetic: true };
        try {
            expect(actions[method](method === "sendRevoke" ? envelope : msg, settings)).toBe("native result");
            expect(native).toHaveBeenCalledTimes(1);
            await vi.waitFor(async () => {
                const record = await fixture.read(original);
                expect(record?.originalText).toBe("Before native deletion");
                expect(record?.isDeleted).toBe(true);
                expect(record?.revisions).toHaveLength(1);
            });
        } finally {
            await fixture.stop();
        }
        expect(actions[method]).toBe(native);
    }
);

it("keeps captured text without marking a failed native deletion as deleted", async () => {
    const id = "true_synthetic@c.us_FAILED";
    const failure = new Error("synthetic failure");
    const actions = { sendRevoke: vi.fn((_input: unknown) => Promise.reject(failure)) };
    const fixture = captureFixture([], actions);
    try {
        await expect(actions.sendRevoke({ type: "message", data: { id, body: "Still here" } })).rejects.toBe(
            failure
        );
        await vi.waitFor(async () => {
            const record = await fixture.read(id);
            expect(record?.originalText).toBe("Still here");
            expect(record?.isDeleted).toBe(false);
        });
    } finally {
        await fixture.stop();
    }
});

it("keeps the original and every rapid edit when a message is immediately deleted", async () => {
    const indexedDB = new IDBFactory();
    vi.stubGlobal("indexedDB", indexedDB);
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });
    const handlers = new Map<string, (msg: Record<string, unknown>) => void>();
    const cleanup: Array<() => void> = [];
    const ctx = {
        settings: { notifyOnRevoke: false, retentionDays: 30 },
        alias: () => undefined,
        messageId: (msg: Record<string, unknown>) => msg.id,
        onMessage: (event: string, handler: (msg: Record<string, unknown>) => void) =>
            handlers.set(event, handler),
        dispose: (fn: () => void) => cleanup.push(fn),
        style: () => undefined,
        observe: () => undefined,
        interval: () => undefined,
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;
    history.start?.(ctx);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("whatsforge_anti_revoke_v1");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    const id = "false_synthetic@c.us_HISTORY";
    try {
        handlers.get("added")?.({ id, body: "original" });
        handlers.get("edited")?.({ id, body: "first edit" });
        handlers.get("edited")?.({ id, body: "second edit" });
        handlers.get("revoked")?.({
            id: "false_synthetic@c.us_REVOKE",
            protocolMessageKey: { toString: () => id },
            type: "revoked"
        });
        handlers.get("edited")?.({ id, body: "late hydration" });
        await vi.waitFor(
            async () => {
                const record = await new Promise<any>(resolve => {
                    const request = db.transaction("messages").objectStore("messages").get(id);
                    request.onsuccess = () => resolve(request.result);
                });
                expect(record?.isDeleted).toBe(true);
                expect(record.originalText).toBe("original");
                expect(record.revisions.map((revision: { text: string }) => revision.text)).toEqual([
                    "original",
                    "first edit",
                    "second edit"
                ]);
            },
            { timeout: 500, interval: 10 }
        );
    } finally {
        for (const fn of cleanup.reverse()) fn();
        db.close();
    }
});

it("debounces reduced retention to protect slider drags and repeats pruning while running", async () => {
    const indexedDB = new IDBFactory();
    vi.stubGlobal("indexedDB", indexedDB);
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });
    const cleanups: Array<() => void> = [];
    const intervals: Array<() => void> = [];
    const ctx = {
        settings: { retentionDays: 30 },
        alias: () => undefined,
        messageId: () => undefined,
        onMessage: () => undefined,
        dispose: (fn: () => void) => cleanups.push(fn),
        style: () => undefined,
        observe: () => undefined,
        interval: (fn: () => void) => intervals.push(fn),
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;
    history.start?.(ctx);
    const db = await new Promise<IDBDatabase>(resolve => {
        const request = indexedDB.open("whatsforge_anti_revoke_v1");
        request.onsuccess = () => resolve(request.result);
    });
    const seed = async (id: string, days: number) =>
        new Promise<void>(resolve => {
            const tx = db.transaction("messages", "readwrite");
            tx.objectStore("messages").put({
                id,
                updatedAt: Date.now() - days * 86400_000,
                originalText: "Synthetic",
                revisions: []
            });
            tx.oncomplete = () => resolve();
        });
    const ids = async () =>
        new Promise<IDBValidKey[]>(resolve => {
            const r = db.transaction("messages").objectStore("messages").getAllKeys();
            r.onsuccess = () => resolve(r.result);
        });
    try {
        await seed("recent", 1);
        await seed("old", 15);
        ctx.settings.retentionDays = 7;
        history.settingsChanged?.(ctx);
        expect(await ids()).toEqual(["old", "recent"]);
        await vi.waitFor(async () => expect(await ids()).toEqual(["recent"]), { timeout: 2500 });
        await seed("expired-later", 8);
        for (const tick of intervals) tick();
        await vi.waitFor(async () => expect(await ids()).toEqual(["recent"]));
    } finally {
        for (const fn of cleanups.reverse()) fn();
        db.close();
    }
});

it("retains document metadata without treating thumbnail changes as edits", async () => {
    const id = "false_synthetic@c.us_FILE";
    const msg = {
        id,
        type: "document",
        filename: "example.pdf",
        mimetype: "application/pdf",
        size: 512,
        body: `/9j/${"A".repeat(200)}`
    };
    const fixture = captureFixture([msg]);
    try {
        fixture.handlers.get("edited")?.({ ...msg, body: `/9j/${"B".repeat(250)}` });
        fixture.handlers.get("revoked")?.({ id, type: "revoked" });
        fixture.handlers.get("revoked")?.({ id, type: "revoked" });
        await vi.waitFor(async () => {
            const record = await fixture.read(id);
            expect(record).toMatchObject({
                originalText: "",
                currentText: "",
                isDeleted: true,
                isEdited: false,
                attachment: { name: "example.pdf", mime: "application/pdf", size: 512 }
            });
            expect(record.revisions).toHaveLength(1);
            expect(record.deletedAt).toBeGreaterThan(0);
        });
    } finally {
        await fixture.stop();
    }
});

it("snapshots available file bytes before native revoke clears mediaData", async () => {
    const id = "false_synthetic@c.us_CACHED";
    const blob = new Blob(["%PDF-synthetic"], { type: "application/pdf" });
    const msg: Record<string, unknown> = {
        id,
        type: "document",
        filename: "example.pdf",
        mediaData: { mediaBlob: { forceToBlob: () => blob } }
    };
    const fixture = captureFixture([msg]);
    try {
        Object.assign(msg, { type: "revoked", mediaData: undefined });
        fixture.handlers.get("revoked")?.(msg);
        await vi.waitFor(async () => {
            const record = await fixture.read(id);
            expect(await record.attachment.blob.text()).toBe("%PDF-synthetic");
            expect(record.isDeleted).toBe(true);
        });
    } finally {
        await fixture.stop();
    }
});

it("marks previously saved IDB history deleted when startup seeds a revoked model, without creating unknown tombstones", async () => {
    const idb = new IDBFactory();
    vi.stubGlobal("indexedDB", idb);
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });

    const preDb = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = idb.open("whatsforge_anti_revoke_v1", 1);
        req.onupgradeneeded = () => {
            const store = req.result.createObjectStore("messages", { keyPath: "id" });
            store.createIndex("chatId", "chatId", { unique: false });
            store.createIndex("updatedAt", "updatedAt", { unique: false });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
    const knownOrigId = "false_person@c.us_PRIOR_SESSION";
    const unknownOrigId = "false_person@c.us_UNSEEN_ORIGINAL";
    await new Promise<void>(resolve => {
        const tx = preDb.transaction("messages", "readwrite");
        tx.objectStore("messages").put({
            id: knownOrigId,
            chatId: "person@c.us",
            sender: "person@c.us",
            originalText: "Saved in prior session",
            currentText: "Saved in prior session",
            isDeleted: false,
            isEdited: false,
            createdAt: Date.now() - 10_000,
            updatedAt: Date.now() - 10_000,
            revisions: [{ text: "Saved in prior session", timestamp: Date.now() - 10_000 }]
        });
        tx.oncomplete = () => resolve();
    });
    preDb.close();

    const cleanup: Array<() => void> = [];
    const ctx = {
        settings: { notifyOnRevoke: false, retentionDays: 30 },
        alias: (name: string) =>
            name === "messages"
                ? {
                      MsgCollection: {
                          getModelsArray: () => [
                              {
                                  id: "false_person@c.us_REV_KNOWN",
                                  protocolMessageKey: knownOrigId,
                                  type: "revoked"
                              },
                              {
                                  id: "false_person@c.us_REV_UNKNOWN",
                                  protocolMessageKey: unknownOrigId,
                                  type: "revoked"
                              }
                          ]
                      }
                  }
                : undefined,
        messageId: (msg: Record<string, unknown>) => msg.id,
        onMessage: () => undefined,
        wrap: () => undefined,
        dispose: (fn: () => void) => cleanup.push(fn),
        style: () => undefined,
        interval: () => undefined,
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;

    history.start?.(ctx);

    const db = await new Promise<IDBDatabase>(resolve => {
        const req = idb.open("whatsforge_anti_revoke_v1");
        req.onsuccess = () => resolve(req.result);
    });
    const read = (id: string) =>
        new Promise<any>(resolve => {
            const req = db.transaction("messages").objectStore("messages").get(id);
            req.onsuccess = () => resolve(req.result);
        });
    try {
        await vi.waitFor(async () => {
            const known = await read(knownOrigId);
            expect(known?.isDeleted).toBe(true);
            expect(known?.originalText).toBe("Saved in prior session");
        });
        expect(await read(unknownOrigId)).toBeUndefined();
    } finally {
        for (const fn of cleanup.reverse()) fn();
        db.close();
    }
});

it("captures offline-deleted text and video before Blocking Offline Resume wipes them in IndexedDB", async () => {
    const videoBytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });

    const onModuleHandlers = new Map<string, Array<(mod: Record<string, unknown>) => void>>();
    const downloadAndMaybeDecrypt = vi.fn(async () => videoBytes.buffer);
    const cleanup: Array<() => void> = [];
    const aliases: Record<string, any> = {
        downloads: { downloadManager: { downloadAndMaybeDecrypt } }
    };

    const ctx = {
        settings: { notifyOnRevoke: false, retentionDays: 30, retainMedia: true },
        alias: (name: string) => aliases[name],
        onModule: (name: string, fn: (mod: Record<string, unknown>) => void) => {
            if (!onModuleHandlers.has(name)) onModuleHandlers.set(name, []);
            onModuleHandlers.get(name)!.push(fn);
        },
        messageId: (msg: Record<string, unknown>) => msg.id,
        onMessage: () => undefined,
        wrap: (target: Record<string, any>, key: string, wrapper: (...args: any[]) => any) => {
            const original = target[key];
            target[key] = (...args: unknown[]) => wrapper(original, ...args);
            cleanup.push(() => {
                target[key] = original;
            });
        },
        dispose: (fn: () => void) => cleanup.push(fn),
        style: () => undefined,
        interval: () => undefined,
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;

    // Starts cleanly at document_start before WAWebMsgCollection is defined.
    expect(history.compatibility?.(ctx)).toBe(true);
    history.start?.(ctx);

    const renderableMod = { processRenderableMessages: vi.fn(async () => undefined) };
    const storeMsgsMod = {
        storeMsgs: vi.fn(async () => undefined),
        processOfflineRevokes: vi.fn(async () => new Set())
    };
    const dbRevokeMod = {
        processRevokeMsgs: vi.fn(async () => undefined),
        processRevokeMsgsAndGetCleanupEligibleKeys: vi.fn(async () => new Set())
    };
    for (const fn of onModuleHandlers.get("WAWebMessageProcessRenderable") ?? []) fn(renderableMod);
    for (const fn of onModuleHandlers.get("WAWebStoreMsgs") ?? []) fn(storeMsgsMod);
    for (const fn of onModuleHandlers.get("WAWebDBProcessRevokeMsgs") ?? []) fn(dbRevokeMod);

    const textId = "false_group@g.us_OFF_TXT_member@lid";
    const deletedVideoId = "false_group@g.us_OFF_VID_DEL_member@lid";
    const keptVideoId = "false_group@g.us_OFF_VID_KEPT_member@lid";

    const origText = { id: textId, type: "chat", body: "Deleted while offline", t: 1000 };
    const origDeletedVideo = {
        id: deletedVideoId,
        type: "video",
        caption: "Clip deleted offline",
        mimetype: "video/mp4",
        size: 12,
        filehash: "fh-del-vid",
        encFilehash: "enc-del-vid",
        directPath: "/v/del-vid",
        mediaKey: "mk-del-vid",
        t: 1001
    };
    const origKeptVideo = {
        id: keptVideoId,
        type: "video",
        mimetype: "video/mp4",
        size: 1024,
        filehash: "fh-kept-vid",
        encFilehash: "enc-kept-vid",
        directPath: "/v/kept-vid",
        mediaKey: "mk-kept-vid",
        t: 1002
    };
    const revokeText = {
        id: "false_group@g.us_REV_TXT_member@lid",
        type: "protocol",
        kind: "protocol_revoke",
        subtype: "sender_revoke",
        protocolMessageKey: textId,
        t: 1005
    };
    const revokeVideo = {
        id: "false_group@g.us_REV_VID_member@lid",
        type: "protocol",
        kind: "protocol_revoke",
        subtype: "sender_revoke",
        protocolMessageKey: deletedVideoId,
        t: 1006
    };

    // Blocking Offline Resume never calls MsgCollection or MsgBridgeApi.
    await renderableMod.processRenderableMessages([origText, origDeletedVideo, origKeptVideo], {
        offline: "1"
    });
    // Non-deleted offline media must NOT burn network budget during catch-up.
    expect(downloadAndMaybeDecrypt).not.toHaveBeenCalled();

    await storeMsgsMod.storeMsgs([origText, origDeletedVideo, origKeptVideo, revokeText, revokeVideo]);
    await dbRevokeMod.processRevokeMsgsAndGetCleanupEligibleKeys([
        { revokeMsgKey: textId, newMsgKey: revokeText.id },
        { revokeMsgKey: deletedVideoId, newMsgKey: revokeVideo.id }
    ]);

    const db = await new Promise<IDBDatabase>(resolve => {
        const req = indexedDB.open("whatsforge_anti_revoke_v1");
        req.onsuccess = () => resolve(req.result);
    });
    const read = (id: string) =>
        new Promise<any>(resolve => {
            const req = db.transaction("messages").objectStore("messages").get(id);
            req.onsuccess = () => resolve(req.result);
        });
    try {
        await vi.waitFor(async () => {
            const textRec = await read(textId);
            const vidRec = await read(deletedVideoId);
            const keptRec = await read(keptVideoId);
            expect(textRec).toMatchObject({ originalText: "Deleted while offline", isDeleted: true });
            expect(vidRec).toMatchObject({ originalText: "Clip deleted offline", isDeleted: true });
            expect(vidRec?.attachment?.blob?.size).toBe(12);
            expect(vidRec?.attachment?.descriptor?.directPath).toBe("/v/del-vid");
            expect(keptRec?.isDeleted).toBe(false);
            expect(keptRec?.attachment?.descriptor?.directPath).toBe("/v/kept-vid");
        });
        expect(downloadAndMaybeDecrypt).toHaveBeenCalledTimes(1);
    } finally {
        for (const fn of cleanup.reverse()) fn();
        db.close();
    }
});

it("captures orphan-revoked originals before filterAndReplaceMessages wipes them", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });

    const origId = "false_orphan@c.us_ORIG1";
    const filterMod = {
        filterAndReplaceMessages: vi.fn(async (msgs: any[]) => ({
            newMsgs: msgs.map(m => ({
                id: m.id,
                protocolMessageKey: m.id,
                type: "revoked",
                subtype: "sender"
            }))
        }))
    };
    const cleanup: Array<() => void> = [];
    const ctx = {
        settings: { notifyOnRevoke: false, retentionDays: 30, retainMedia: true },
        alias: (name: string) => (name === "filterAndReplaceMessages" ? filterMod : undefined),
        messageId: (msg: Record<string, unknown>) => msg.id,
        onMessage: () => undefined,
        wrap: (target: Record<string, any>, key: string, wrapper: (...args: any[]) => any) => {
            const original = target[key];
            target[key] = (...args: unknown[]) => wrapper(original, ...args);
            cleanup.push(() => {
                target[key] = original;
            });
        },
        dispose: (fn: () => void) => cleanup.push(fn),
        style: () => undefined,
        interval: () => undefined,
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;

    history.start?.(ctx);
    const out = await filterMod.filterAndReplaceMessages([
        { id: origId, type: "chat", body: "Arrived after revoke" }
    ]);
    expect(out.newMsgs[0].type).toBe("revoked");

    const db = await new Promise<IDBDatabase>(resolve => {
        const req = indexedDB.open("whatsforge_anti_revoke_v1");
        req.onsuccess = () => resolve(req.result);
    });
    const read = (id: string) =>
        new Promise<any>(resolve => {
            const req = db.transaction("messages").objectStore("messages").get(id);
            req.onsuccess = () => resolve(req.result);
        });
    try {
        await vi.waitFor(async () => {
            const rec = await read(origId);
            expect(rec).toMatchObject({ originalText: "Arrived after revoke", isDeleted: true });
        });
    } finally {
        for (const fn of cleanup.reverse()) fn();
        db.close();
    }
});

it("rescues unopened-chat originals from WhatsApp DB before processRevokeMsgs and processEditProtocolMsgs overwrite them", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });

    const nativeDb = new Map<string, Record<string, unknown>>([
        [
            "false_closed@c.us_OLD_REV",
            { id: "false_closed@c.us_OLD_REV", type: "chat", body: "Unopened original", t: 500 }
        ],
        [
            "false_closed@c.us_OLD_EDIT",
            { id: "false_closed@c.us_OLD_EDIT", type: "chat", body: "Before edit", t: 600 }
        ]
    ]);
    const dbMsgUtils = {
        getMsgsByMsgKey: vi.fn(async (keys: string[]) => keys.map(k => nativeDb.get(k)).filter(Boolean))
    };
    const dbRevokeMod = {
        processRevokeMsgsAndGetCleanupEligibleKeys: vi.fn(async (revokes: any[]) => {
            // Simulates WhatsApp deleting the original row when native revoke runs.
            for (const r of revokes) nativeDb.delete(String(r.revokeMsgKey));
            return new Set(revokes.map(r => String(r.revokeMsgKey)));
        })
    };
    const dbEditMod = {
        processEditProtocolMsgs: vi.fn(async (edits: any[]) => {
            for (const e of edits) {
                const row = nativeDb.get(String(e.protocolMessageKey));
                if (row) row.body = e.body;
            }
            return [];
        })
    };
    const cleanup: Array<() => void> = [];
    const ctx = {
        settings: { notifyOnRevoke: false, retentionDays: 30, retainMedia: true },
        alias: (name: string) =>
            ({
                dbMsgUtils,
                dbProcessRevokeMsgs: dbRevokeMod,
                dbProcessEditMsgs: dbEditMod
            })[name],
        messageId: (msg: Record<string, unknown>) => msg.id,
        onMessage: () => undefined,
        wrap: (target: Record<string, any>, key: string, wrapper: (...args: any[]) => any) => {
            const original = target[key];
            target[key] = (...args: unknown[]) => wrapper(original, ...args);
            cleanup.push(() => {
                target[key] = original;
            });
        },
        dispose: (fn: () => void) => cleanup.push(fn),
        style: () => undefined,
        interval: () => undefined,
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;

    history.start?.(ctx);

    await dbRevokeMod.processRevokeMsgsAndGetCleanupEligibleKeys([
        { revokeMsgKey: "false_closed@c.us_OLD_REV", newMsgKey: "false_closed@c.us_REV_KEY" }
    ]);
    await dbEditMod.processEditProtocolMsgs([
        {
            id: "false_closed@c.us_EDIT_PROTO",
            type: "protocol",
            subtype: "message_edit",
            protocolMessageKey: "false_closed@c.us_OLD_EDIT",
            body: "After edit",
            latestEditSenderTimestampMs: 700_000
        }
    ]);

    expect(nativeDb.has("false_closed@c.us_OLD_REV")).toBe(false);
    expect(nativeDb.get("false_closed@c.us_OLD_EDIT")?.body).toBe("After edit");

    const db = await new Promise<IDBDatabase>(resolve => {
        const req = indexedDB.open("whatsforge_anti_revoke_v1");
        req.onsuccess = () => resolve(req.result);
    });
    const read = (id: string) =>
        new Promise<any>(resolve => {
            const req = db.transaction("messages").objectStore("messages").get(id);
            req.onsuccess = () => resolve(req.result);
        });
    try {
        await vi.waitFor(async () => {
            const revRec = await read("false_closed@c.us_OLD_REV");
            const editRec = await read("false_closed@c.us_OLD_EDIT");
            expect(revRec).toMatchObject({ originalText: "Unopened original", isDeleted: true });
            expect(editRec).toMatchObject({
                originalText: "Before edit",
                currentText: "After edit",
                isEdited: true
            });
            expect(editRec.revisions.map((r: any) => r.text)).toEqual(["Before edit", "After edit"]);
        });
    } finally {
        for (const fn of cleanup.reverse()) fn();
        db.close();
    }
});

it("resolves PN and LID alternate keys across revoke and lookup", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });

    const pnId = "false_12345@c.us_MIGRATED";
    const lidId = "false_99999@lid_MIGRATED";
    const handlers = new Map<string, (msg: Record<string, unknown>) => void>();
    const cleanup: Array<() => void> = [];
    const ctx = {
        settings: { notifyOnRevoke: false, retentionDays: 30 },
        alias: (name: string) =>
            name === "lidMigration"
                ? { getAlternateMsgKey: (k: string) => (k === lidId ? pnId : k === pnId ? lidId : null) }
                : name === "msgKey"
                  ? { default: { fromString: (s: string) => s } }
                  : undefined,
        messageId: (msg: Record<string, unknown>) => msg.id,
        onMessage: (ev: string, fn: (msg: Record<string, unknown>) => void) => handlers.set(ev, fn),
        dispose: (fn: () => void) => cleanup.push(fn),
        style: () => undefined,
        interval: () => undefined,
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;

    history.start?.(ctx);
    handlers.get("added")?.({ id: pnId, type: "chat", body: "Captured under PN" });
    handlers.get("revoked")?.({
        id: "false_99999@lid_REV_KEY",
        protocolMessageKey: lidId,
        type: "revoked"
    });

    const db = await new Promise<IDBDatabase>(resolve => {
        const req = indexedDB.open("whatsforge_anti_revoke_v1");
        req.onsuccess = () => resolve(req.result);
    });
    const read = (id: string) =>
        new Promise<any>(resolve => {
            const req = db.transaction("messages").objectStore("messages").get(id);
            req.onsuccess = () => resolve(req.result);
        });
    try {
        await vi.waitFor(async () => {
            const rec = await read(pnId);
            expect(rec).toMatchObject({ originalText: "Captured under PN", isDeleted: true });
        });
    } finally {
        for (const fn of cleanup.reverse()) fn();
        db.close();
    }
});

it("preserves every message across concurrent multi-chat bursts, simultaneous revokes, and out-of-order orphan revokes", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("document", { body: {}, querySelector: () => null, querySelectorAll: () => [] });

    const storeMsgsMod = {
        storeMsgs: vi.fn(async () => undefined),
        processOfflineRevokes: vi.fn(async () => undefined)
    };
    const filterMod = {
        filterAndReplaceMessages: vi.fn(async (msgs: any[]) => ({
            newMsgs: msgs.map(m =>
                m.id === "false_chat4@g.us_ORPHAN"
                    ? { id: "false_chat4@g.us_ORPHAN_TOMB", protocolMessageKey: m.id, type: "revoked" }
                    : m
            )
        }))
    };
    const dbRevokeMod = {
        processRevokeMsgsAndGetCleanupEligibleKeys: vi.fn(async () => [])
    };
    const cleanup: Array<() => void> = [];
    const ctx = {
        settings: { notifyOnRevoke: false, retentionDays: 30, retainMedia: false },
        alias: (name: string) =>
            name === "storeMsgs"
                ? storeMsgsMod
                : name === "filterAndReplaceMessages"
                  ? filterMod
                  : name === "dbProcessRevokeMsgs"
                    ? dbRevokeMod
                    : undefined,
        messageId: (msg: Record<string, unknown>) => msg.id,
        onMessage: () => undefined,
        wrap: (target: Record<string, any>, key: string, wrapper: (...args: any[]) => any) => {
            const original = target[key];
            target[key] = (...args: any[]) => wrapper(original, ...args);
            cleanup.push(() => {
                target[key] = original;
            });
        },
        dispose: (fn: () => void) => cleanup.push(fn),
        style: () => undefined,
        interval: () => undefined,
        listen: () => undefined,
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;

    history.start?.(ctx);

    // Simultaneous burst across 5 chats + out-of-order orphan revoke
    const chats = ["chat0@c.us", "chat1@g.us", "chat2@c.us", "chat3@g.us", "chat4@g.us"];
    const burst = chats.flatMap((c, ci) =>
        Array.from({ length: 4 }, (_, mi) => ({
            id: `false_${c}_B${ci}_${mi}`,
            type: "chat",
            body: `Burst ${ci}-${mi}`,
            t: 1_700_000_000 + ci * 10 + mi
        }))
    );
    const revokes = chats.map((c, ci) => ({
        revokeMsgKey: `false_${c}_B${ci}_1`
    }));

    await Promise.all([
        storeMsgsMod.storeMsgs(burst),
        dbRevokeMod.processRevokeMsgsAndGetCleanupEligibleKeys(revokes),
        filterMod.filterAndReplaceMessages([
            { id: "false_chat4@g.us_ORPHAN", type: "chat", body: "Arrived after orphan revoke" }
        ])
    ]);

    const db = await new Promise<IDBDatabase>(resolve => {
        const req = indexedDB.open("whatsforge_anti_revoke_v1");
        req.onsuccess = () => resolve(req.result);
    });
    const read = (id: string) =>
        new Promise<any>(resolve => {
            const req = db.transaction("messages").objectStore("messages").get(id);
            req.onsuccess = () => resolve(req.result);
        });
    try {
        await vi.waitFor(async () => {
            for (let ci = 0; ci < chats.length; ci++) {
                const deleted = await read(`false_${chats[ci]}_B${ci}_1`);
                expect(deleted).toMatchObject({ originalText: `Burst ${ci}-1`, isDeleted: true });
                const intact = await read(`false_${chats[ci]}_B${ci}_3`);
                expect(intact).toMatchObject({ originalText: `Burst ${ci}-3`, isDeleted: false });
            }
            const orphan = await read("false_chat4@g.us_ORPHAN");
            expect(orphan).toMatchObject({
                originalText: "Arrived after orphan revoke",
                isDeleted: true
            });
        });
    } finally {
        for (const fn of cleanup.reverse()) fn();
        db.close();
    }
});

it("prunes non-deleted media blobs before touching deleted or edited history and merges IDB revisions after restart", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const { pruneExpiredHistory, createRamStore } = await import("../anti-revoke/store");

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open("whatsforge_anti_revoke_v1", 1);
        req.onupgradeneeded = () => {
            const d = req.result;
            if (!d.objectStoreNames.contains("messages")) {
                const store = d.createObjectStore("messages", { keyPath: "id" });
                store.createIndex("chatId", "chatId", { unique: false });
                store.createIndex("updatedAt", "updatedAt", { unique: false });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });

    const now = Date.now();
    const bigBlob = new Blob([new Uint8Array(8000)], { type: "video/mp4" });
    await new Promise<void>(resolve => {
        const tx = db.transaction("messages", "readwrite");
        const st = tx.objectStore("messages");
        // Deleted message (older than newer video!)
        st.put({
            id: "false_grp@g.us_DELETED1_a@lid",
            chatId: "grp@g.us",
            sender: "a@lid",
            originalText: "Important deleted text",
            currentText: "Edited before delete",
            isDeleted: true,
            isEdited: true,
            createdAt: now - 5000,
            updatedAt: now - 5000,
            deletedAt: now - 4000,
            revisions: [
                { text: "Important deleted text", timestamp: now - 5000 },
                { text: "Edited before delete", timestamp: now - 4500 }
            ]
        });
        // Multi-edit non-deleted message
        st.put({
            id: "true_grp@g.us_EDITED1_me@lid",
            chatId: "grp@g.us",
            sender: "me@lid",
            originalText: "v1 typo",
            currentText: "v2 fixed",
            isDeleted: false,
            isEdited: true,
            createdAt: now - 4000,
            updatedAt: now - 4000,
            revisions: [
                { text: "v1 typo", timestamp: now - 4000 },
                { text: "v2 fixed", timestamp: now - 3500 }
            ]
        });
        // Non-deleted newer media message whose blob blows past cap (4500 bytes)
        st.put({
            id: "false_grp@g.us_VIDEO1_b@lid",
            chatId: "grp@g.us",
            sender: "b@lid",
            originalText: "Video caption",
            currentText: "Video caption",
            isDeleted: false,
            isEdited: false,
            createdAt: now - 1000,
            updatedAt: now - 1000,
            attachment: {
                kind: "video",
                mime: "video/mp4",
                name: "vid.mp4",
                size: 8000,
                blob: bigBlob,
                descriptor: {
                    filehash: "fh-1",
                    encFilehash: "enc-1",
                    directPath: "/v/1",
                    mediaKey: "mk-1",
                    deprecatedMms3Url: "",
                    staticUrl: "",
                    mimetype: "video/mp4",
                    msgType: "video",
                    mmsMediaType: "video",
                    size: 8000,
                    filename: "vid.mp4",
                    isGif: false,
                    isNewsletter: false,
                    isViewOnce: false,
                    isAnimated: false,
                    isLottie: false
                }
            },
            revisions: [{ text: "Video caption", timestamp: now - 1000 }]
        });
        tx.oncomplete = () => resolve();
    });

    pruneExpiredHistory(db, 30, 5000);

    const getRow = (id: string) =>
        new Promise<any>(resolve => {
            const req = db.transaction("messages").objectStore("messages").get(id);
            req.onsuccess = () => resolve(req.result);
        });

    await vi.waitFor(async () => {
        const vid = await getRow("false_grp@g.us_VIDEO1_b@lid");
        expect(vid).toBeDefined();
        expect(vid.attachment.blob).toBeUndefined();
    });

    const deleted = await getRow("false_grp@g.us_DELETED1_a@lid");
    expect(deleted.isDeleted).toBe(true);
    expect(deleted.revisions).toHaveLength(2);
    const edited = await getRow("true_grp@g.us_EDITED1_me@lid");
    expect(edited.isEdited).toBe(true);
    expect(edited.revisions).toHaveLength(2);

    // Simulate post-reload RAM store seeding only the latest 1-revision model text
    const ctx = { settings: { retentionDays: 30 } } as unknown as PluginContext;
    const ram = createRamStore(
        ctx,
        () => false,
        Promise.resolve(db),
        () => undefined
    );
    ram.attachDb(db);
    ram.upsert(
        "true_grp@g.us_EDITED1_me@lid",
        () => ({
            id: "true_grp@g.us_EDITED1_me@lid",
            chatId: "grp@g.us",
            sender: "me@lid",
            originalText: "v2 fixed",
            currentText: "v2 fixed",
            isDeleted: false,
            isEdited: true,
            createdAt: now - 4000,
            updatedAt: now - 100,
            revisions: [{ text: "v2 fixed", timestamp: now - 100 }]
        }),
        "seed"
    );
    const merged = await ram.read(db, "true_grp@g.us_EDITED1_me@lid");
    expect(merged?.revisions.map(r => r.text)).toEqual(["v1 typo", "v2 fixed"]);

    ram.dispose();
    db.close();
});

it("deduplicates overlapping and idempotent revision histories in mergeRecords", async () => {
    const { mergeRecords } = await import("../anti-revoke/store");
    const makeRecord = (texts: string[], startTs = 1000, isEdited = texts.length > 1) => ({
        id: "true_chat@c.us_MERGE_me@lid",
        chatId: "chat@c.us",
        sender: "me@lid",
        originalText: texts[0]!,
        currentText: texts.at(-1)!,
        isDeleted: false,
        isEdited,
        createdAt: startTs,
        updatedAt: startTs + (texts.length - 1) * 100,
        revisions: texts.map((text, index) => ({ text, timestamp: startTs + index * 100 }))
    });

    const three = makeRecord(["first version", "second version", "third version"]);
    expect(mergeRecords(three, three).revisions.map(r => r.text)).toEqual([
        "first version",
        "second version",
        "third version"
    ]);

    const two = makeRecord(["first version", "second version"]);
    expect(mergeRecords(two, three).revisions.map(r => r.text)).toEqual([
        "first version",
        "second version",
        "third version"
    ]);

    const tailOnly = makeRecord(["third version"], 1200, true);
    expect(mergeRecords(three, tailOnly).revisions.map(r => r.text)).toEqual([
        "first version",
        "second version",
        "third version"
    ]);

    const reverted = makeRecord(["first version", "second version", "first version"]);
    expect(mergeRecords(two, reverted).revisions.map(r => r.text)).toEqual([
        "first version",
        "second version",
        "first version"
    ]);

    // Keeping a saved media file preserves its download descriptor across merges so Tier 1a/2a stripping still has fallback info.
    const desc = {
        filehash: "fh-keep",
        encFilehash: "enc-keep",
        directPath: "/v/keep",
        mediaKey: "mk-keep",
        deprecatedMms3Url: "",
        staticUrl: "",
        mimetype: "image/jpeg",
        msgType: "image",
        mmsMediaType: "image",
        size: 1024,
        filename: "photo.jpg",
        isGif: false,
        isNewsletter: false,
        isViewOnce: false,
        isAnimated: false,
        isLottie: false
    };
    const withDesc = {
        ...makeRecord(["photo"]),
        attachment: { name: "photo.jpg", mime: "image/jpeg", size: 1024, kind: "image", descriptor: desc }
    };
    const withBlob = {
        ...makeRecord(["photo"]),
        attachment: {
            name: "photo.jpg",
            mime: "image/jpeg",
            size: 1024,
            kind: "image",
            blob: new Blob(["ok"], { type: "image/jpeg" })
        }
    };
    expect(mergeRecords(withDesc, withBlob).attachment?.descriptor?.directPath).toBe("/v/keep");
});

function installMockRewindVault(initialRecords: Record<string, Record<string, unknown>> = {}) {
    const vault = new Map<string, Record<string, unknown>>();
    for (const [key, value] of Object.entries(initialRecords)) {
        vault.set(key, structuredClone(value));
    }
    const calls: string[] = [];
    const resolveRpc = (id: number, response: Record<string, unknown>) => {
        const fn = (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.rpc.resolve")] as
            | ((reqId: number, res: Record<string, unknown>) => void)
            | undefined;
        fn?.(id, response);
    };
    const isProt = (rec: Record<string, unknown>) =>
        rec.isDeleted === true ||
        rec.isEdited === true ||
        (Array.isArray(rec.revisions) && rec.revisions.length > 1);
    const matchKey = (id: string) => {
        if (vault.has(id)) return id;
        const parts = id.split("_");
        const fromMe = parts[0];
        const mid = parts[2];
        if (!mid || mid.length < 6) return undefined;
        for (const cand of vault.keys()) {
            const c = cand.split("_");
            if (c[0] === fromMe && c[2] === mid) return cand;
        }
        return undefined;
    };

    vi.stubGlobal("__whatsforge_rewind_rpc", (raw: string) => {
        const parsed = JSON.parse(raw) as { reqId: number; op: string; [k: string]: unknown };
        calls.push(parsed.op);
        queueMicrotask(() => {
            if (parsed.op === "listProtected") {
                const records = [...vault.values()].filter(isProt).map(r => structuredClone(r));
                resolveRpc(parsed.reqId, { ok: true, records });
                return;
            }
            if (parsed.op === "readRecord") {
                const key = matchKey(String(parsed.id ?? ""));
                resolveRpc(parsed.reqId, { ok: true, record: key ? structuredClone(vault.get(key)) : null });
                return;
            }
            if (parsed.op === "saveRecord") {
                const rec = parsed.record as Record<string, unknown>;
                vault.set(String(rec.id), structuredClone(rec));
                resolveRpc(parsed.reqId, {
                    ok: true,
                    stats: {
                        usedBytes: 0,
                        limitBytes: 0,
                        messageCount: vault.size,
                        protectedCount: 0,
                        mediaCount: 0,
                        mediaMode: "smart",
                        neverAutoDeleteProtected: true,
                        normalMediaDays: 3,
                        warningLevel: "none"
                    }
                });
                return;
            }
            if (parsed.op === "saveBatch") {
                const items = (parsed.records as Record<string, unknown>[]) ?? [];
                for (const rec of items) vault.set(String(rec.id), structuredClone(rec));
                resolveRpc(parsed.reqId, {
                    ok: true,
                    stats: {
                        usedBytes: 0,
                        limitBytes: 0,
                        messageCount: vault.size,
                        protectedCount: 0,
                        mediaCount: 0,
                        mediaMode: "smart",
                        neverAutoDeleteProtected: true,
                        normalMediaDays: 3,
                        warningLevel: "none"
                    }
                });
                return;
            }
            resolveRpc(parsed.reqId, { ok: true });
        });
    });

    return { vault, calls };
}

it("recovers post-logout Rewind history from Windows Vault across wiped IDB and PN/LID shifts", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const { createRamStore, initDb } = await import("../anti-revoke/store");
    const now = Date.now();
    const { vault } = installMockRewindVault({
        "false_11111@lid_3EB0LOGOUT1": {
            id: "false_11111@lid_3EB0LOGOUT1",
            chatId: "11111@lid",
            sender: "11111@lid",
            originalText: "Captured before logout delete",
            currentText: "Captured before logout delete",
            isDeleted: true,
            isEdited: false,
            createdAt: now - 5000,
            updatedAt: now - 4000,
            deletedAt: now - 4000,
            revisions: [{ text: "Captured before logout delete", timestamp: now - 5000 }]
        },
        "false_11111@lid_3EB0NORMAL1": {
            id: "false_11111@lid_3EB0NORMAL1",
            chatId: "11111@lid",
            sender: "11111@lid",
            originalText: "Normal text pre-logout",
            currentText: "Normal text pre-logout",
            isDeleted: false,
            isEdited: false,
            createdAt: now - 3000,
            updatedAt: now - 3000,
            revisions: [{ text: "Normal text pre-logout", timestamp: now - 3000 }]
        },
        "false_11111@lid_3EB0EDIT2": {
            id: "false_11111@lid_3EB0EDIT2",
            chatId: "11111@lid",
            sender: "11111@lid",
            originalText: "v1 before logout",
            currentText: "v2 after logout",
            isDeleted: false,
            isEdited: true,
            createdAt: now - 6000,
            updatedAt: now - 1000,
            revisions: [
                { text: "v1 before logout", timestamp: now - 6000 },
                { text: "v2 after logout", timestamp: now - 1000 }
            ]
        }
    });

    const ctx = {
        settings: { retentionDays: 30 },
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;
    const onHydrate = vi.fn();
    const db = (await initDb(ctx))!;
    // Simulate shallow post-logout re-sync of an edited message under the @c.us key
    await new Promise<void>(resolve => {
        const tx = db.transaction("messages", "readwrite");
        tx.objectStore("messages").put({
            id: "false_99999@c.us_3EB0EDIT2",
            chatId: "99999@c.us",
            sender: "99999@c.us",
            originalText: "v2 after logout",
            currentText: "v2 after logout",
            isDeleted: false,
            isEdited: true,
            createdAt: now - 1000,
            updatedAt: now - 1000,
            revisions: [{ text: "v2 after logout", timestamp: now - 1000 }]
        });
        tx.oncomplete = () => resolve();
    });

    const ram = createRamStore(
        ctx,
        () => false,
        Promise.resolve(db),
        id => (id === "false_99999@c.us_3EB0EDIT2" ? "false_11111@lid_3EB0EDIT2" : undefined),
        onHydrate
    );

    await vi.waitFor(() => expect(onHydrate).toHaveBeenCalled());
    // Protected deleted record is immediately available under both original LID and new PN bubble key
    expect(ram.get("false_11111@lid_3EB0LOGOUT1")?.originalText).toBe("Captured before logout delete");
    expect(ram.get("false_99999@c.us_3EB0LOGOUT1")?.isDeleted).toBe(true);

    // Works even when IDB handle passed to read() is null
    const recoveredNullDb = await ram.read(null, "false_99999@c.us_3EB0NORMAL1");
    expect(recoveredNullDb?.originalText).toBe("Normal text pre-logout");

    // Shallow [v2] in post-logout IDB still merges [v1] from Windows Vault
    const mergedEdit = await ram.read(db, "false_99999@c.us_3EB0EDIT2");
    expect(mergedEdit?.revisions.map(r => r.text)).toEqual(["v1 before logout", "v2 after logout"]);

    // markDeleted recovers pre-logout plain messages from Windows Vault when RAM + IDB are empty
    vault.set("false_99999@c.us_3EB0REMOTEDEL", {
        id: "false_99999@c.us_3EB0REMOTEDEL",
        chatId: "99999@c.us",
        sender: "99999@c.us",
        originalText: "Revoked after re-login",
        currentText: "Revoked after re-login",
        isDeleted: false,
        isEdited: false,
        createdAt: now - 2000,
        updatedAt: now - 2000,
        revisions: [{ text: "Revoked after re-login", timestamp: now - 2000 }]
    });
    ram.attachDb(db);
    ram.markDeleted("false_99999@c.us_3EB0REMOTEDEL");
    await vi.waitFor(() => {
        expect(ram.get("false_99999@c.us_3EB0REMOTEDEL")?.isDeleted).toBe(true);
        expect(vault.get("false_99999@c.us_3EB0REMOTEDEL")?.isDeleted).toBe(true);
    });

    ram.dispose();
    db.close();
});

it("backfills pre-existing IndexedDB records to Windows Vault via batched RPC on upgrade", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const { createRamStore, initDb } = await import("../anti-revoke/store");
    const { vault, calls } = installMockRewindVault();
    const ctx = {
        settings: { retentionDays: 30 },
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;
    const db = (await initDb(ctx))!;
    const now = Date.now();
    await new Promise<void>(resolve => {
        const tx = db.transaction("messages", "readwrite");
        tx.objectStore("messages").put({
            id: "false_old@c.us_3EB0PREUPG1",
            chatId: "old@c.us",
            sender: "old@c.us",
            originalText: "Pre-vault normal",
            currentText: "Pre-vault normal",
            isDeleted: false,
            isEdited: false,
            createdAt: now - 1000,
            updatedAt: now - 1000,
            revisions: [{ text: "Pre-vault normal", timestamp: now - 1000 }]
        });
        tx.objectStore("messages").put({
            id: "false_old@c.us_3EB0PREUPG2",
            chatId: "old@c.us",
            sender: "old@c.us",
            originalText: "Pre-vault deleted",
            currentText: "Pre-vault deleted",
            isDeleted: true,
            isEdited: false,
            createdAt: now - 500,
            updatedAt: now - 500,
            deletedAt: now - 500,
            revisions: [{ text: "Pre-vault deleted", timestamp: now - 500 }]
        });
        tx.oncomplete = () => resolve();
    });

    const ram = createRamStore(
        ctx,
        () => false,
        Promise.resolve(db),
        () => undefined
    );
    ram.attachDb(db);

    await vi.waitFor(() => {
        expect(calls).toContain("saveBatch");
        expect(vault.get("false_old@c.us_3EB0PREUPG1")?.originalText).toBe("Pre-vault normal");
        expect(vault.get("false_old@c.us_3EB0PREUPG2")?.isDeleted).toBe(true);
    });

    ram.dispose();
    db.close();
});

it("snapshots vaultBatch blobs before RAM eviction, retries IDB delete descriptors, and avoids poisoning failed Vault reads", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const { createRamStore, initDb, RAM_PERSISTED_BLOB_BYTES } = await import("../anti-revoke/store");
    const retried: string[] = [];
    const resolveRpc = (id: number, response: Record<string, unknown>) => {
        const fn = (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.rpc.resolve")] as
            | ((reqId: number, res: Record<string, unknown>) => void)
            | undefined;
        fn?.(id, response);
    };

    const savedPayloads: Record<string, unknown>[] = [];
    let failReadCount = 1;
    let readAttempts = 0;
    vi.stubGlobal("__whatsforge_rewind_rpc", (raw: string) => {
        const parsed = JSON.parse(raw) as { reqId: number; op: string; [k: string]: unknown };
        queueMicrotask(() => {
            if (parsed.op === "listProtected") {
                resolveRpc(parsed.reqId, { ok: true, records: [] });
                return;
            }
            if (parsed.op === "saveRecord") {
                const rec = parsed.record as Record<string, unknown>;
                savedPayloads.push(rec);
                resolveRpc(parsed.reqId, {
                    ok: true,
                    stats: {
                        usedBytes: 0,
                        limitBytes: 0,
                        messageCount: savedPayloads.length,
                        protectedCount: 0,
                        mediaCount: savedPayloads.length,
                        mediaMode: "smart",
                        neverAutoDeleteProtected: true,
                        normalMediaDays: 3,
                        warningLevel: "none"
                    }
                });
                return;
            }
            if (parsed.op === "saveBatch") {
                savedPayloads.push(...((parsed.records as Record<string, unknown>[]) ?? []));
                resolveRpc(parsed.reqId, {
                    ok: true,
                    stats: {
                        usedBytes: 0,
                        limitBytes: 0,
                        messageCount: savedPayloads.length,
                        protectedCount: 0,
                        mediaCount: savedPayloads.length,
                        mediaMode: "smart",
                        neverAutoDeleteProtected: true,
                        normalMediaDays: 3,
                        warningLevel: "none"
                    }
                });
                return;
            }
            if (parsed.op === "readRecord") {
                readAttempts += 1;
                if (failReadCount > 0) {
                    failReadCount -= 1;
                    resolveRpc(parsed.reqId, { ok: false, error: "transient ipc error" });
                    return;
                }
                resolveRpc(parsed.reqId, {
                    ok: true,
                    record: {
                        id: "false_peer@c.us_3EB0RETRYVAULT",
                        chatId: "peer@c.us",
                        sender: "peer@c.us",
                        originalText: "recovered after retry",
                        currentText: "recovered after retry",
                        isDeleted: true,
                        isEdited: false,
                        createdAt: 1000,
                        updatedAt: 2000,
                        revisions: [{ text: "recovered after retry", timestamp: 1000 }]
                    }
                });
                return;
            }
            resolveRpc(parsed.reqId, { ok: true });
        });
    });

    const ctx = {
        settings: { retentionDays: 30 },
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;
    const db = (await initDb(ctx))!;
    const now = Date.now();
    // Seed an unopened IDB record that only has a descriptor (no blob yet)
    await new Promise<void>(resolve => {
        const tx = db.transaction("messages", "readwrite");
        tx.objectStore("messages").put({
            id: "false_peer@c.us_3EB0IDBDESC",
            chatId: "peer@c.us",
            sender: "peer@c.us",
            originalText: "",
            currentText: "",
            isDeleted: false,
            isEdited: false,
            createdAt: now - 1000,
            updatedAt: now - 1000,
            revisions: [{ text: "", timestamp: now - 1000 }],
            attachment: {
                kind: "image",
                mime: "image/jpeg",
                name: "pic.jpg",
                size: 1024,
                descriptor: {
                    filehash: "abc",
                    encFilehash: "def",
                    directPath: "/v/pic",
                    mediaKey: "k",
                    mmsMediaType: "image",
                    mimetype: "image/jpeg",
                    isGif: false,
                    isNewsletter: false,
                    isViewOnce: false,
                    isAnimated: false,
                    isLottie: false
                }
            }
        });
        tx.oncomplete = () => resolve();
    });

    const ram = createRamStore(
        ctx,
        () => false,
        Promise.resolve(db),
        () => undefined,
        undefined,
        id => retried.push(id)
    );
    ram.attachDb(db);

    // Push a > RAM_PERSISTED_BLOB_BYTES blob so tx.oncomplete immediately triggers evictIfNeeded().
    const hugeBlob = new Blob(["vault-media-bytes"], {
        type: "application/octet-stream"
    });
    Object.defineProperty(hugeBlob, "size", { value: RAM_PERSISTED_BLOB_BYTES + 1024 });
    ram.upsert(
        "false_peer@c.us_3EB0HUGE1",
        () => ({
            id: "false_peer@c.us_3EB0HUGE1",
            chatId: "peer@c.us",
            sender: "peer@c.us",
            originalText: "big file",
            currentText: "big file",
            isDeleted: false,
            isEdited: false,
            createdAt: now,
            updatedAt: now,
            revisions: [{ text: "big file", timestamp: now }],
            attachment: {
                kind: "document",
                mime: "application/octet-stream",
                name: "huge.bin",
                size: RAM_PERSISTED_BLOB_BYTES + 1024,
                blob: hugeBlob
            }
        }),
        "live"
    );

    await vi.waitFor(() => {
        const sent = savedPayloads.find(p => p.id === "false_peer@c.us_3EB0HUGE1");
        expect(sent).toBeDefined();
        expect((sent?.attachment as { blobBase64?: string } | undefined)?.blobBase64).toBeTruthy();
    });

    ram.markDeleted("false_peer@c.us_3EB0IDBDESC");
    await vi.waitFor(() => {
        expect(retried).toContain("false_peer@c.us_3EB0IDBDESC");
    });

    const first = await ram.read(db, "false_peer@c.us_3EB0RETRYVAULT");
    expect(first).toBeNull();
    const second = await ram.read(db, "false_peer@c.us_3EB0RETRYVAULT");
    expect(readAttempts).toBe(2);
    expect(second?.originalText).toBe("recovered after retry");

    ram.dispose();
    db.close();
});

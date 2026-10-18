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
            expect(record.revisions).toHaveLength(2);
        });
        expect(await fixture.read(tombstone)).toBeUndefined();
        expect(await fixture.read(String(msg.id))).toBeUndefined();
    } finally {
        await fixture.stop();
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
                expect(record?.revisions).toHaveLength(2);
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
                    "second edit",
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

it("applies reduced retention immediately and repeats pruning while running", async () => {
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
        await vi.waitFor(async () => expect(await ids()).toEqual(["recent"]));
        await seed("expired-later", 8);
        for (const tick of intervals) tick();
        await vi.waitFor(async () => expect(await ids()).toEqual(["recent"]));
    } finally {
        for (const fn of cleanups.reverse()) fn();
        db.close();
    }
});

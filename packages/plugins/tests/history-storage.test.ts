import type { PluginContext } from "@whatsforge/core";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import history from "../anti-revoke";

afterEach(() => vi.unstubAllGlobals());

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
        handlers.get("revoked")?.({ id, type: "revoked" });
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

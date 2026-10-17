/**
 * Active-chat navigation wiring. The fake collection mirrors the small
 * Backbone-style surface WhatsApp exposes without touching a real account.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chatCollection, onActiveChatChange, readActiveChat } from "../src/modules/chats";
import { install } from "../src/modules/registry";

type Handler = (...args: unknown[]) => void;

class FakeCollection {
    current: unknown;
    readonly listeners = new Map<string, Set<Handler>>();

    on(event: string, handler: Handler): void {
        const set = this.listeners.get(event) ?? new Set();
        set.add(handler);
        this.listeners.set(event, set);
    }

    off(event: string, handler: Handler): void {
        this.listeners.get(event)?.delete(handler);
    }

    getActive(): unknown {
        return this.current;
    }

    emit(event: string, model: unknown): void {
        for (const handler of [...(this.listeners.get(event) ?? [])]) handler(model);
    }

    count(event = "change:active"): number {
        return this.listeners.get(event)?.size ?? 0;
    }
}

let collection: FakeCollection;
let previousWindow: unknown;
let previousRequire: unknown;

beforeEach(() => {
    collection = new FakeCollection();
    previousWindow = (globalThis as unknown as Record<string, unknown>).window;
    previousRequire = (globalThis as unknown as Record<string, unknown>).require;
    (globalThis as unknown as Record<string, unknown>).window = globalThis;
    (globalThis as unknown as Record<string, unknown>).require = (name: string) =>
        name === "WAWebChatCollection" ? { ChatCollection: collection } : undefined;
    install();
    (window as unknown as { __d: (...args: unknown[]) => void }).__d(
        "WAWebChatCollection",
        [],
        () => undefined
    );
});

afterEach(() => {
    if (previousWindow === undefined) delete (globalThis as unknown as Record<string, unknown>).window;
    else (globalThis as unknown as Record<string, unknown>).window = previousWindow;
    if (previousRequire === undefined) delete (globalThis as unknown as Record<string, unknown>).require;
    else (globalThis as unknown as Record<string, unknown>).require = previousRequire;
});

describe("chatCollection", () => {
    it("resolves the active-chat collection and reads its current model", () => {
        const active = {};
        collection.current = active;

        expect(chatCollection()).toBe(collection);
        expect(readActiveChat()).toEqual({ available: true, value: active });
    });

    it("fires for change:active and detaches cleanly", () => {
        const active = {};
        const changed = {};
        collection.current = active;
        const seen: unknown[] = [];

        const unsubscribe = onActiveChatChange((next, model) => seen.push(next, model));
        expect(collection.count()).toBe(1);

        collection.current = changed;
        collection.emit("change:active", changed);
        expect(seen).toEqual([changed, changed]);

        unsubscribe?.();
        expect(collection.count()).toBe(0);
    });

    it("does not turn an active-chat read failure into navigation", () => {
        let reads = 0;
        collection.getActive = () => {
            reads++;
            throw new Error("temporary host read failure");
        };
        const seen: unknown[] = [];
        onActiveChatChange(active => seen.push(active));

        collection.emit("change:active", {});
        expect(reads).toBe(1);
        expect(seen).toHaveLength(0);
    });

    it("contains a throwing consumer", () => {
        onActiveChatChange(() => {
            throw new Error("consumer failure");
        });
        expect(() => collection.emit("change:active", {})).not.toThrow();
    });
});

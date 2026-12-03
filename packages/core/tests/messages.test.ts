/**
 * Message events off WhatsApp's collection, and the permission that gates them.
 *
 * Three plugins used to get this capability from `window.WPP` — WA-JS's global,
 * which WhatsForge never loads — so all three silently captured nothing. These
 * tests stand a fake collection in for `MsgCollection` and check the wiring the
 * plugins now depend on.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { messageId, onMessage } from "../src/modules/messages";
import { install } from "../src/modules/registry";
import { createContext } from "../src/plugins/context";
import { definePlugin } from "../src/plugins/types";

type Handler = (...args: unknown[]) => void;

/** Backbone-ish: `on`/`off` keyed by event name, plus a way to fire one. */
class FakeCollection {
    readonly listeners = new Map<string, Set<Handler>>();

    on(event: string, handler: Handler): void {
        const set = this.listeners.get(event) ?? new Set();
        set.add(handler);
        this.listeners.set(event, set);
    }

    off(event: string, handler: Handler): void {
        this.listeners.get(event)?.delete(handler);
    }

    emit(event: string, payload: unknown): void {
        for (const handler of [...(this.listeners.get(event) ?? [])]) handler(payload);
    }

    count(): number {
        let total = 0;
        for (const set of this.listeners.values()) total += set.size;
        return total;
    }
}

let collection: FakeCollection;

beforeEach(() => {
    collection = new FakeCollection();

    // `resolve({ alias: "messages" })` goes through the registry's require(), so
    // the cheapest honest fake is a require() that answers for that one module.
    (globalThis as unknown as Record<string, unknown>).window = globalThis;
    (globalThis as unknown as { require?: unknown }).require = (name: string) =>
        name === "WAWebMsgCollection" ? { MsgCollection: collection } : undefined;
    install();
    (window as unknown as { __d: (...args: unknown[]) => void }).__d(
        "WAWebMsgCollection",
        [],
        () => undefined
    );
});

afterEach(() => {
    delete (globalThis as unknown as { require?: unknown }).require;
});

describe("messageId", () => {
    it("prefers the serialized id", () => {
        expect(messageId({ id: { _serialized: "false_test-contact@c.us_ABC" } })).toBe(
            "false_test-contact@c.us_ABC"
        );
    });

    it("takes a plain string id as it is", () => {
        expect(messageId({ id: "false_test-contact@c.us_ABC" })).toBe("false_test-contact@c.us_ABC");
    });

    // Measured on 2.2631.102.0: MsgKey has no `_serialized`, its toString() carries
    // an addressing-mode suffix, and that string is the collection's own index key.
    // Rebuilding from the parts drops the suffix, so anything filed under the
    // rebuilt spelling could not be found again.
    it("uses the key's own string form ahead of the parts", () => {
        const key = {
            fromMe: true,
            remote: "test-contact@lid",
            id: "ABC",
            toString: () => "true_test-contact@lid_ABC_out"
        };
        expect(messageId({ id: key })).toBe("true_test-contact@lid_ABC_out");
    });

    it("ignores a toString too short to be a key", () => {
        const key = {
            fromMe: false,
            remote: "test-group@g.us",
            id: "XYZ",
            toString: () => "test-group@g.us"
        };
        expect(messageId({ id: key })).toBe("false_test-group@g.us_XYZ");
    });

    it("falls back when toString throws", () => {
        const key = {
            fromMe: false,
            remote: "test-group@g.us",
            id: "XYZ",
            toString: () => {
                throw new Error("no");
            }
        };
        expect(messageId({ id: key })).toBe("false_test-group@g.us_XYZ");
    });

    // The project notes are explicit that WA-JS has minified `_serialized` before,
    // so the pieces have to be enough on their own.
    it("rebuilds an id from its parts when _serialized is gone", () => {
        expect(
            messageId({ id: { fromMe: true, remote: { _serialized: "test-contact@c.us" }, id: "ABC" } })
        ).toBe("true_test-contact@c.us_ABC");
        expect(messageId({ id: { fromMe: false, remote: "test-group@g.us", id: "XYZ" } })).toBe(
            "false_test-group@g.us_XYZ"
        );
    });

    it("gives up rather than inventing an id", () => {
        expect(messageId(undefined)).toBeUndefined();
        expect(messageId({})).toBeUndefined();
        expect(messageId({ id: { fromMe: true } })).toBeUndefined();
    });
});

describe("onMessage", () => {
    it("fires on a new message", () => {
        const seen: unknown[] = [];
        onMessage("added", msg => seen.push(msg));
        collection.emit("add", { body: "hello" });
        expect(seen).toEqual([{ body: "hello" }]);
    });

    it("watches the body as well as the edit key, so an edit is not missed", () => {
        const seen: string[] = [];
        onMessage("edited", msg => seen.push(String(msg.body)));
        collection.emit("change:latestEditMsgKey", { body: "one" });
        collection.emit("change:body", { body: "two" });
        expect(seen).toEqual(["one", "two"]);
    });

    // `change:type` fires for plenty of transitions that are not deletions, and
    // treating them all as one would mark live messages as deleted.
    it("only reports a revoke when the message actually looks revoked", () => {
        const seen: unknown[] = [];
        onMessage("revoked", msg => seen.push(msg));

        collection.emit("change:type", { type: "image" });
        expect(seen).toHaveLength(0);

        collection.emit("change:type", { type: "revoked" });
        collection.emit("change:revokeTimestamp", { revokeTimestamp: 1_700_000_000 });
        collection.emit("change:revokeSender", { revokeSender: "test-contact@c.us" });
        expect(seen).toHaveLength(3);
    });

    it("detaches every signal it attached", () => {
        const off = onMessage("edited", () => undefined);
        expect(collection.count()).toBe(3);
        off?.();
        expect(collection.count()).toBe(0);
    });

    it("ignores a payload that is not a message", () => {
        const seen: unknown[] = [];
        onMessage("added", msg => seen.push(msg));
        collection.emit("add", undefined);
        collection.emit("add", "not a model");
        expect(seen).toHaveLength(0);
    });

    it("does not let a throwing listener escape into WhatsApp's code", () => {
        onMessage("added", () => {
            throw new Error("plugin bug");
        });
        expect(() => collection.emit("add", { body: "x" })).not.toThrow();
    });

    it("returns undefined when there is no collection to listen on", () => {
        (globalThis as unknown as { require?: unknown }).require = () => undefined;
        expect(onMessage("added", () => undefined)).toBeUndefined();
    });
});

describe("ctx.onMessage permission gate", () => {
    const withPermissions = (permissions: string[]) =>
        createContext(
            definePlugin({
                id: "test-plugin",
                name: "Test",
                description: "Test",
                authors: ["t"],
                version: "1.0.0",
                category: "utility",
                permissions: permissions as never
            })
        );

    it("delivers messages to a plugin that asked for messages:read", () => {
        const live = withPermissions(["messages:read"]);
        const seen: unknown[] = [];
        live.ctx.onMessage("added", msg => seen.push(msg));
        collection.emit("add", { body: "hi" });
        expect(seen).toHaveLength(1);
        live.teardown();
    });

    // The risk badge is derived from `permissions`, so the permission has to gate
    // something real or the badge is decoration. Only the behaviour is asserted:
    // log.ts binds `console.error` at module load on purpose, so it cannot be spied.
    it("refuses a plugin that did not", () => {
        const live = withPermissions(["ui"]);
        const seen: unknown[] = [];
        live.ctx.onMessage("added", msg => seen.push(msg));
        collection.emit("add", { body: "hi" });

        expect(seen).toHaveLength(0);
        // And nothing was attached, so the refusal is not merely a silent handler.
        expect(collection.count()).toBe(0);
        live.teardown();
    });

    it("detaches on teardown, so a stopped plugin stops receiving", () => {
        const live = withPermissions(["messages:read"]);
        const seen: unknown[] = [];
        live.ctx.onMessage("added", msg => seen.push(msg));

        collection.emit("add", { body: "one" });
        live.teardown();
        collection.emit("add", { body: "two" });

        expect(seen).toHaveLength(1);
    });

    it("lazily attaches when WAWebMsgCollection becomes ready after ctx.onMessage is called", async () => {
        const lateCollection = new FakeCollection();
        const pendingCallbacks: Array<(exports: unknown) => void> = [];
        (globalThis as unknown as { require?: unknown }).require = () => undefined;
        (globalThis as unknown as { requireLazy?: unknown }).requireLazy = (
            names: string[],
            cb: (exports: unknown) => void
        ) => {
            if (names.includes("WAWebMsgCollection")) pendingCallbacks.push(cb);
        };

        const live = withPermissions(["messages:read"]);
        const seen: unknown[] = [];
        live.ctx.onMessage("added", msg => seen.push(msg));
        await Promise.resolve();

        expect(pendingCallbacks).toHaveLength(1);
        pendingCallbacks[0]!({ MsgCollection: lateCollection });
        lateCollection.emit("add", { body: "late" });
        expect(seen).toEqual([{ body: "late" }]);

        live.teardown();
        lateCollection.emit("add", { body: "after-teardown" });
        expect(seen).toEqual([{ body: "late" }]);
        delete (globalThis as unknown as { requireLazy?: unknown }).requireLazy;
    });
});

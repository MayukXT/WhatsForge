/**
 * Message events, without WA-JS.
 *
 * Three plugins were listening on `window.WPP` — WA-JS's global. WhatsForge never
 * loads WA-JS and never will (it rewrites WhatsApp's webpack registry and broke
 * outgoing sends in the predecessor), so `WPP` is always undefined and all three
 * silently captured nothing. This is the same capability off WhatsApp's own
 * collection instead.
 *
 * `MsgCollection` is a Backbone-style collection, so it emits `add` and
 * `change:<attribute>`. The attribute names below were read off a live model on
 * 2.2631.102.0 rather than guessed — `revokeTimestamp` / `revokeSender` for
 * deletions, `latestEditMsgKey` for edits. On that build a message key has no
 * `_serialized` at all; see `messageId`.
 */
import { log } from "../log";
import { resolve } from "./find";

export type MessageEvent = "added" | "edited" | "revoked";

/** Anything the collection hands us. Opaque — plugins narrow it themselves. */
export type MessageLike = Record<string, unknown>;

interface Emitter {
    on(event: string, handler: (...args: unknown[]) => void): unknown;
    off?(event: string, handler: (...args: unknown[]) => void): unknown;
    removeListener?(event: string, handler: (...args: unknown[]) => void): unknown;
}

/**
 * Which collection events stand in for each of ours.
 *
 * `edited` watches `body` and `caption` as well as the edit key, because a
 * WhatsApp release that stops setting `latestEditMsgKey` should degrade to
 * "we noticed the text change" rather than to nothing.
 */
const SIGNALS: Record<MessageEvent, readonly string[]> = {
    added: ["add"],
    edited: ["change:latestEditMsgKey", "change:body", "change:caption"],
    revoked: ["change:revokeTimestamp", "change:revokeSender", "change:type"]
};

function collection(): Emitter | undefined {
    const found = resolve({ alias: "messages" });
    const store = found.exports?.MsgCollection ?? found.exports?.default ?? found.exports;
    const candidate = store as Emitter | undefined;
    if (!candidate || typeof candidate.on !== "function") return undefined;
    return candidate;
}

/** True when this model has actually been deleted, not merely changed type. */
function looksRevoked(msg: MessageLike): boolean {
    if (msg.revokeTimestamp) return true;
    if (msg.revokeSender) return true;
    return msg.type === "revoked";
}

/**
 * A stable string id for a message, or undefined.
 *
 * Order matters here, and it was wrong to begin with. `MsgKey.toString()` is the
 * string `MsgCollection` indexes by, so an id taken from it round-trips through
 * `get()`; it also carries the addressing-mode suffix (a trailing `_out` on this
 * build's `@lid` keys) that rebuilding from the pieces silently drops. Storing
 * under the rebuilt spelling and looking up under the real one is a miss, which is
 * how a captured revision could not be found again. `_serialized` is kept as a
 * fallback because older builds had it — this one does not have it at all.
 */
export function messageId(msg: MessageLike | undefined): string | undefined {
    const id = msg?.id;
    if (typeof id === "string") return id;
    if (!id || typeof id !== "object") return undefined;

    const parts = id as Record<string, unknown>;

    const own = keyString(id);
    if (own) return own;

    if (typeof parts._serialized === "string") return parts._serialized;

    const remote = parts.remote as Record<string, unknown> | string | undefined;
    const chat =
        typeof remote === "string"
            ? remote
            : typeof remote?._serialized === "string"
              ? remote._serialized
              : undefined;
    if (chat && typeof parts.id === "string") {
        return `${parts.fromMe ? "true" : "false"}_${chat}_${parts.id}`;
    }
    return undefined;
}

/** The key's own string form, if it has a real one rather than Object's. */
function keyString(id: object): string | undefined {
    try {
        const text = String(id);
        if (text.startsWith("[object ")) return undefined;
        // A key is at minimum fromMe, chat and id, so two separators or it is
        // something else wearing a toString.
        return text.split("_").length >= 3 ? text : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Subscribes to one kind of message event. Returns the unsubscribe, or undefined
 * if the collection is not there — in which case the caller simply gets nothing,
 * the same way an unresolvable module leaves a surface absent.
 */
export function onMessage(
    event: MessageEvent,
    handler: (msg: MessageLike) => void
): (() => void) | undefined {
    const store = collection();
    if (!store) {
        log.debug("messages", `no message collection — "${event}" listeners will not fire`);
        return undefined;
    }

    const wrapped = (...args: unknown[]) => {
        const msg = args[0] as MessageLike | undefined;
        if (!msg || typeof msg !== "object") return;
        // `change:type` is not revoke-specific, so the filter is what stops a
        // plugin treating every type transition as a deletion.
        if (event === "revoked" && !looksRevoked(msg)) return;
        try {
            handler(msg);
        } catch (err) {
            log.error("messages", `a "${event}" listener threw`, err);
        }
    };

    const attached: string[] = [];
    for (const signal of SIGNALS[event]) {
        try {
            store.on(signal, wrapped);
            attached.push(signal);
        } catch (err) {
            log.debug("messages", `could not listen for "${signal}"`, err);
        }
    }

    if (attached.length === 0) return undefined;

    return () => {
        for (const signal of attached) {
            try {
                (store.off ?? store.removeListener)?.call(store, signal, wrapped);
            } catch (err) {
                log.debug("messages", `could not stop listening for "${signal}"`, err);
            }
        }
    };
}

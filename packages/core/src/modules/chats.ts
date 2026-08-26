/**
 * The active-chat signal WhatsForge needs for navigation-aware UI.
 *
 * WhatsApp's chat collection forwards model events, including `change:active`,
 * through its Backbone-style emitter. Keeping this small adapter here means the
 * rail does not have to know the shape of WhatsApp's internal collection, and a
 * renamed or incomplete module simply disables the signal instead of throwing
 * into WhatsApp's event loop.
 */
import { log } from "../log";
import { resolve } from "./find";

export const ACTIVE_CHAT_EVENT = "change:active";

export interface ChatCollectionLike {
    getActive(): unknown;
    on(event: string, handler: (...args: unknown[]) => void): unknown;
    off?: (event: string, handler: (...args: unknown[]) => void) => unknown;
    removeListener?: (event: string, handler: (...args: unknown[]) => void) => unknown;
}

export interface ActiveChatSnapshot {
    readonly available: boolean;
    readonly value: unknown;
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
    return value !== null && (typeof value === "object" || typeof value === "function");
}

/** Returns the confirmed ChatCollection export, or no capability on this build. */
export function chatCollection(): ChatCollectionLike | undefined {
    const found = resolve({ alias: "chats" });
    const candidate = found.exports?.ChatCollection;
    if (!isObjectLike(candidate)) {
        log.debug("chats", `ChatCollection unavailable: ${found.reason ?? "missing export"}`);
        return undefined;
    }

    const collection = candidate as unknown as Partial<ChatCollectionLike>;
    if (typeof collection.getActive !== "function" || typeof collection.on !== "function") {
        log.debug("chats", "ChatCollection has no active-chat event interface");
        return undefined;
    }
    return collection as ChatCollectionLike;
}

/** Reads the active chat without letting an internal getter failure escape. */
export function readActiveChat(
    collection: ChatCollectionLike | undefined = chatCollection()
): ActiveChatSnapshot {
    if (!collection) return { available: false, value: undefined };
    try {
        return { available: true, value: collection.getActive() };
    } catch (err) {
        log.debug("chats", "could not read the active chat", err);
        return { available: false, value: undefined };
    }
}

/**
 * Subscribes to chat selection changes. A handler is never invoked when the
 * active-chat read itself failed, because an error must not look like a real
 * navigation and close a user's surface unexpectedly.
 */
export function onActiveChatChange(
    handler: (active: unknown, changedModel: unknown) => void
): (() => void) | undefined {
    const collection = chatCollection();
    if (!collection) return undefined;

    const wrapped = (...args: unknown[]) => {
        const snapshot = readActiveChat(collection);
        if (!snapshot.available) return;
        try {
            handler(snapshot.value, args[0]);
        } catch (err) {
            log.error("chats", "an active-chat listener threw", err);
        }
    };

    try {
        collection.on(ACTIVE_CHAT_EVENT, wrapped);
    } catch (err) {
        log.debug("chats", "could not listen for active-chat changes", err);
        return undefined;
    }

    return () => {
        try {
            (collection.off ?? collection.removeListener)?.call(collection, ACTIVE_CHAT_EVENT, wrapped);
        } catch (err) {
            log.debug("chats", "could not stop active-chat listening", err);
        }
    };
}

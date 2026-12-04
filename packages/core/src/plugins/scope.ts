/**
 * One scope predicate, shared.
 *
 * Almost every plugin eventually wants "only in groups" or "not in chats I've
 * muted", and every plugin that implements it itself gets the JID handling
 * subtly wrong. So the options live here as a schema fragment a plugin can spread
 * into its own settings, and the matching test lives here too.
 */
import { resolve } from "../modules/find";
import type { BooleanOption, SelectOption, SettingsValues } from "./types";

/**
 * Spread into a plugin's `settings` to get the scope controls, then call
 * `ctx.inScope(chat)` before acting. Both default to "everywhere", so adding
 * them changes nothing until the user narrows it.
 */
export const SCOPE_OPTIONS: { scopeChats: SelectOption; skipMuted: BooleanOption } = {
    scopeChats: {
        type: "select",
        label: "Apply in",
        default: "all",
        choices: [
            { value: "all", label: "All chats" },
            { value: "groups", label: "Group chats only" },
            { value: "direct", label: "One-to-one chats only" }
        ]
    },
    skipMuted: {
        type: "boolean",
        label: "Skip muted chats",
        default: false
    }
};

/** `undefined` when the shape is not something we recognise. */
function jidOf(subject: unknown): string | undefined {
    if (typeof subject === "string") return subject;
    if (!subject || typeof subject !== "object") return undefined;

    const record = subject as Record<string, unknown>;
    const remote = jidOf(record.remote);
    if (remote) return remote;
    if (typeof record._serialized === "string") return record._serialized;
    if (typeof record.user === "string" && typeof record.server === "string")
        return `${record.user}@${record.server}`;

    const nested = record.chat ?? record.chatId ?? record.jid ?? record.id;
    if (typeof nested === "string") return nested;
    if (nested && typeof nested === "object") return jidOf(nested);
    return undefined;
}

function isGroup(subject: unknown): boolean | undefined {
    if (subject && typeof subject === "object") {
        const record = subject as Record<string, unknown>;
        if (typeof record.isGroup === "boolean") return record.isGroup;
    }
    const jid = jidOf(subject);
    if (!jid) return undefined;
    if (jid.endsWith("@g.us")) return true;
    if (jid.endsWith("@c.us") || jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid")) return false;
    return undefined;
}

function isMuted(subject: unknown): boolean | undefined {
    if (subject && typeof subject === "object") {
        const mute = (subject as Record<string, unknown>).mute as Record<string, unknown> | undefined;
        if (mute && typeof mute.isMuted === "boolean") return mute.isMuted;
        if (typeof mute?.expiration === "number") return mute.expiration * 1000 > Date.now();
    }

    const jid = jidOf(subject);
    if (!jid) return undefined;

    const collection = resolve({ alias: "mutes" }).exports;
    const store = collection?.MuteCollection ?? collection?.default ?? collection;
    const get = (store as { get?: (id: string) => unknown } | undefined)?.get;
    if (typeof get !== "function") return undefined;

    const entry = get.call(store, jid) as Record<string, unknown> | undefined;
    if (!entry) return false;
    if (typeof entry.isMuted === "boolean") return entry.isMuted;
    if (typeof entry.expiration === "number") return entry.expiration * 1000 > Date.now();
    return undefined;
}

/**
 * Whether a plugin holding these option values should act on this chat.
 *
 * An unanswerable question is answered "yes". These options narrow a plugin's
 * reach, and for the privacy plugins that use them, failing open means "keep
 * suppressing" — the safe direction. Failing closed would mean a WhatsApp rename
 * silently starts leaking typing notifications.
 */
export function inScope(subject: unknown, values: SettingsValues): boolean {
    const wanted = values.scopeChats;
    if (wanted === "groups" && isGroup(subject) === false) return false;
    if (wanted === "direct" && isGroup(subject) === true) return false;
    if (values.skipMuted === true && isMuted(subject) === true) return false;
    return true;
}

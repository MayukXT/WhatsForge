import type { PluginContext } from "@whatsforge/core";
import { isSerializedMessageId, serializeKey } from "./safety";

type Model = Record<string, any>;

export interface ChatMessageIndex {
    readonly models: Model[];
    readonly byFull: Map<string, Model>;
    readonly byMid: Map<string, Model | null>;
    readonly positionByFull: Map<string, number>;
}

const SHORT_ID_PATTERN = /^[A-Za-z0-9-]+$/;

/** The DOM carries a bare MID on current Desktop; storage uses the complete MsgKey. */
export function messageMatchesId(message: Model, id: string): boolean {
    const key = serializeKey(message.id);
    if (isSerializedMessageId(id)) return key === id;
    if (!id || !SHORT_ID_PATTERN.test(id)) return false;
    return key.split("_")[2] === id;
}

export function chatMessages(chat: Model | undefined): Model[] {
    const models = chat?.msgs?.getModelsArray?.() ?? chat?.msgs?.models;
    return Array.isArray(models) ? models : [];
}

/** Single-pass O(models) index so per-bubble DOM lookups stay O(1) while rejecting ambiguous short IDs. */
export function createChatMessageIndex(chat: Model | undefined): ChatMessageIndex {
    const models = chatMessages(chat);
    const byFull = new Map<string, Model>();
    const byMid = new Map<string, Model | null>();
    const positionByFull = new Map<string, number>();
    for (let i = 0; i < models.length; i++) {
        const model = models[i]!;
        const key = serializeKey(model.id);
        if (!key) continue;
        byFull.set(key, model);
        if (!positionByFull.has(key)) positionByFull.set(key, i);
        const mid = key.split("_")[2];
        if (mid) {
            byMid.set(mid, byMid.has(mid) ? null : model);
        }
    }
    return { models, byFull, byMid, positionByFull };
}

export function lookupChatMessage(index: ChatMessageIndex, id: string): Model | undefined {
    if (!id) return undefined;
    if (isSerializedMessageId(id)) return index.byFull.get(id);
    if (!SHORT_ID_PATTERN.test(id)) return undefined;
    return index.byMid.get(id) ?? undefined;
}

/** Short keys are resolved only inside the current chat, never by a global suffix search. */
export function findMessage(
    ctx: PluginContext,
    id: string,
    chat?: Model,
    index?: ChatMessageIndex
): Model | undefined {
    if (isSerializedMessageId(id)) {
        const fromCollection = (ctx.alias("messages") as Model | undefined)?.MsgCollection?.get?.(id);
        if (fromCollection) return fromCollection;
        if (index) return lookupChatMessage(index, id);
    }
    if (index) return lookupChatMessage(index, id);
    const current = chat ?? (ctx.alias("chats") as Model | undefined)?.ChatCollection?.getActive?.();
    const matches = chatMessages(current).filter(message => messageMatchesId(message, id));
    return matches.length === 1 ? matches[0] : undefined;
}

export function canonicalMessageId(
    ctx: PluginContext,
    id: string,
    chat?: Model,
    index?: ChatMessageIndex
): string {
    return isSerializedMessageId(id) ? id : serializeKey(findMessage(ctx, id, chat, index)?.id);
}

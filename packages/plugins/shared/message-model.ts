import type { PluginContext } from "@whatsforge/core";
import { isSerializedMessageId, serializeKey } from "./safety";

type Model = Record<string, any>;

/** The DOM carries a bare MID on current Desktop; storage uses the complete MsgKey. */
export function messageMatchesId(message: Model, id: string): boolean {
    const key = serializeKey(message.id);
    if (isSerializedMessageId(id)) return key === id;
    if (!id || !/^[A-Za-z0-9-]+$/.test(id)) return false;
    return key.split("_")[2] === id;
}

export function chatMessages(chat: Model | undefined): Model[] {
    const models = chat?.msgs?.getModelsArray?.() ?? chat?.msgs?.models;
    return Array.isArray(models) ? models : [];
}

/** Short keys are resolved only inside the current chat, never by a global suffix search. */
export function findMessage(ctx: PluginContext, id: string, chat?: Model): Model | undefined {
    if (isSerializedMessageId(id)) {
        return (ctx.alias("messages") as Model | undefined)?.MsgCollection?.get?.(id);
    }
    const current = chat ?? (ctx.alias("chats") as Model | undefined)?.ChatCollection?.getActive?.();
    const matches = chatMessages(current).filter(message => messageMatchesId(message, id));
    return matches.length === 1 ? matches[0] : undefined;
}

export function canonicalMessageId(ctx: PluginContext, id: string, chat?: Model): string {
    return isSerializedMessageId(id) ? id : serializeKey(findMessage(ctx, id, chat)?.id);
}

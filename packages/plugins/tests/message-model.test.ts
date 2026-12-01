// @vitest-environment jsdom
import type { PluginContext } from "@whatsforge/core";
import { afterEach, describe, expect, it } from "vitest";
import {
    canonicalMessageId,
    createChatMessageIndex,
    findMessage,
    lookupChatMessage
} from "../shared/message-model";
import { isMessageBubble } from "../shared/safety";

afterEach(() => {
    document.body.innerHTML = "";
});

describe("Desktop message identity", () => {
    it("resolves a bare MID in the current group and preserves the participant suffix", () => {
        const key = "false_group@g.us_MID_participant@lid";
        const message = { id: { toString: () => key } };
        const context = {
            alias: () => ({
                ChatCollection: { getActive: () => ({ msgs: { getModelsArray: () => [message] } }) }
            })
        } as unknown as PluginContext;
        expect(findMessage(context, "MID")).toBe(message);
        expect(canonicalMessageId(context, "MID")).toBe(key);
        expect(findMessage(context, "UNKNOWN")).toBeUndefined();
    });
    it("refuses ambiguous short keys instead of choosing a sender", () => {
        const chat = {
            msgs: {
                getModelsArray: () => [
                    { id: "false_group@g.us_MID_a@lid" },
                    { id: "false_group@g.us_MID_b@lid" }
                ]
            }
        };
        expect(findMessage({} as PluginContext, "MID", chat)).toBeUndefined();
    });
    it("requires message structure inside the conversation for a bare DOM key", () => {
        document.body.innerHTML =
            '<div data-id="MID"><span data-testid="msg-meta"></span></div><div id="main"><div data-id="MID"></div><div data-id="MID"><div data-testid="msg-container"></div></div></div>';
        const rows = [...document.querySelectorAll<HTMLElement>("[data-id]")];
        expect(rows.map(isMessageBubble)).toEqual([false, false, true]);
    });
    it("indexes chat messages in one pass while still rejecting ambiguous short keys", () => {
        const unique = { id: "false_group@g.us_UNIQ_a@lid" };
        const dupA = { id: "false_group@g.us_DUP_a@lid" };
        const dupB = { id: "false_group@g.us_DUP_b@lid" };
        const index = createChatMessageIndex({ msgs: { getModelsArray: () => [unique, dupA, dupB] } });
        expect(lookupChatMessage(index, "UNIQ")).toBe(unique);
        expect(lookupChatMessage(index, dupB.id)).toBe(dupB);
        expect(lookupChatMessage(index, "DUP")).toBeUndefined();
        expect(index.positionByFull.get(dupB.id)).toBe(2);
    });
});

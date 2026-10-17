import { describe, expect, it } from "vitest";
import { readActionArgs } from "../ghost-mode";

describe("ghost mode read action", () => {
    it("uses WhatsApp's chat/thread envelope for manual receipts", () => {
        const chat = { id: { _serialized: "test-contact@lid" } };

        expect(readActionArgs(chat)).toEqual({ chat, threadId: null });
    });

    it("does not create an action envelope without a resolved chat", () => {
        expect(readActionArgs(undefined)).toBeUndefined();
    });
});

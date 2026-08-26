import { describe, expect, it } from "vitest";
import {
    isMessageBubble,
    isRenderableMediaSource,
    jidOf,
    safeJid,
    safeWallpaperValue,
    serializeKey
} from "../shared/safety";

describe("shared plugin safety guards", () => {
    it("preserves WhatsApp's serialized message key before rebuilding it", () => {
        const key = { toString: () => "false_test-contact@c.us_ABC_7" };
        expect(serializeKey(key)).toBe("false_test-contact@c.us_ABC_7");
        expect(serializeKey({ _serialized: "true_test-contact@c.us_X" })).toBe("true_test-contact@c.us_X");
    });

    it("does not invent JIDs from arbitrary values", () => {
        expect(jidOf({ id: "123" })).toBe("");
        expect(jidOf({ _serialized: "test-contact@c.us" })).toBe("test-contact@c.us");
        expect(safeJid("test-contact@c.us")).toBe("test-contact@c.us");
        expect(safeJid("member_1")).toBeUndefined();
    });

    it("accepts only rendered media protocols", () => {
        expect(isRenderableMediaSource("blob:https://web.whatsapp.com/abc")).toBe(true);
        expect(isRenderableMediaSource("data:image/png;base64,AAAA")).toBe(true);
        expect(isRenderableMediaSource("javascript:alert(1)")).toBe(false);
    });

    it("limits persistent wallpaper values to safe URL, image, and color forms", () => {
        expect(safeWallpaperValue("#0f172a")).toBe("#0f172a");
        expect(safeWallpaperValue("https://example.com/wallpaper.jpg")).toBe(
            "https://example.com/wallpaper.jpg"
        );
        expect(safeWallpaperValue("blob:https://web.whatsapp.com/no-persist")).toBeUndefined();
        expect(safeWallpaperValue("https://user:password@example.com/a")).toBeUndefined();
    });

    it("never classifies an ordinary chat-list row as a message without DOM evidence", () => {
        expect(isMessageBubble(null)).toBe(false);
    });
});

import type { PluginContext } from "@whatsforge/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import bypass from "../bypass-msg-restrictions";
import cleanUrls from "../clean-urls";
import focus from "../focus-mode";
import inspector from "../msg-inspector";
import pins from "../unlimited-pins";

afterEach(() => vi.unstubAllGlobals());

function context(settings: Record<string, unknown>) {
    const cleanup: Array<() => void> = [];
    const timers: Array<() => void> = [];
    const ctx = {
        settings,
        dispose: (fn: () => void) => cleanup.push(fn),
        interval: (fn: () => void) => timers.push(fn),
        style: () => () => undefined,
        listen: () => undefined,
        alias: () => ({ ChatCollection: { getActive: () => ({ id: "test@c.us" }) } }),
        log: { debug: vi.fn(), warn: vi.fn(), error: vi.fn() }
    } as unknown as PluginContext;
    return { ctx, cleanup, timers };
}

describe("plugin regression cases", () => {
    it("clears inspector decoration so controls can return after re-enabling", () => {
        const bubble = { dataset: { wfInspectDecorated: "synthetic-message" } };
        let attached = true;
        const button = {
            closest: () => (attached ? bubble : null),
            remove: () => {
                attached = false;
            }
        };
        vi.stubGlobal("document", { querySelectorAll: () => [button] });
        const { ctx, cleanup } = context({});
        inspector.start?.(ctx);
        for (const fn of cleanup.reverse()) fn();
        expect(bubble.dataset.wfInspectDecorated).toBeUndefined();
    });

    it("reports a read-only pin limit as incompatible", () => {
        const { ctx } = context({});
        ctx.module = () => Object.freeze({ MAX_PINNED_CHATS: 3 });
        expect(pins.compatibility?.(ctx)).toContain("read-only");
    });

    it("clears the pin tint when WhatsApp recycles a row for an unpinned chat", () => {
        const row = { dataset: { wfPinned: "true" }, querySelector: () => null };
        const pane = {
            querySelectorAll: (selector: string) => (selector === "[data-wf-pinned]" ? [row] : [])
        };
        vi.stubGlobal("document", { querySelector: () => pane, querySelectorAll: () => [] });
        const { ctx, timers, cleanup } = context({ highlightPinned: true, includeChannels: false });
        const caps = { MAX_PINNED_CHATS: 3, MAX_PINNED_NEWSLETTERS: 2 };
        Object.defineProperty(caps, "MAX_PINNED_NEWSLETTERS", { writable: false });
        ctx.module = () => caps;
        try {
            expect(() => pins.start?.(ctx)).not.toThrow();
            timers[0]?.();
            expect(row.dataset.wfPinned).toBeUndefined();
        } finally {
            pins.stop?.(ctx);
            for (const fn of cleanup.reverse()) fn();
        }
    });

    it("leaves pasted URLs outside the message composer alone", () => {
        class OutsideElement {
            closest() {
                return null;
            }
        }
        vi.stubGlobal("Element", OutsideElement);
        const insert = vi.fn();
        vi.stubGlobal("document", { execCommand: insert });
        const { ctx } = context({ onPaste: true, params: "utm_*" });
        let paste: ((event: Event) => void) | undefined;
        ctx.listen = (_target, type, handler) => {
            if (type === "paste") paste = handler;
        };
        cleanUrls.start?.(ctx);
        paste?.({
            target: new OutsideElement(),
            clipboardData: { getData: () => "https://example.com/?utm_source=test" }
        } as unknown as Event);
        expect(insert).not.toHaveBeenCalled();
    });

    it("returns a closable notification when Focus suppresses a toast", () => {
        class NativeNotification extends EventTarget {
            static permission = "granted";
            static requestPermission = vi.fn();
        }
        const host = { Notification: NativeNotification };
        vi.stubGlobal("window", host);
        vi.stubGlobal("document", { querySelector: () => null });
        const { ctx, cleanup } = context({ muteMessages: true });
        focus.start?.(ctx);
        try {
            const notification = new host.Notification() as any;
            expect(typeof notification.close).toBe("function");
            expect(() => notification.close()).not.toThrow();
        } finally {
            for (const fn of cleanup.reverse()) fn();
        }
        expect(host.Notification).toBe(NativeNotification);
    });

    it("clears the OTP decoration before detaching its button", () => {
        const parent = { dataset: { wfOtpDecorated: "true" } };
        let attached = true;
        const chip = {
            closest: () => (attached ? parent : null),
            remove: () => {
                attached = false;
            }
        };
        vi.stubGlobal("document", { querySelectorAll: () => [chip] });
        bypass.settingsChanged?.(context({ quickCopyOtp: false }).ctx);
        expect(parent.dataset.wfOtpDecorated).toBeUndefined();
    });
});

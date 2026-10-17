// @vitest-environment jsdom
import { notificationsBlocked } from "@whatsforge/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import focus from "../focus-mode";
import { domContext } from "./dom-context";

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const fn of cleanup.splice(0)) fn();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
});

describe("Focus on the Windows hybrid notification paths", () => {
    it("silences native banners, sounds and incoming popouts, with independent call/message options", async () => {
        const banner = vi.fn();
        const ring = vi.fn();
        const tone = vi.fn();
        const message = vi.fn(async () => undefined);
        const native = { showMessageNotification: banner, playTone: tone };
        const ringtone = { playCallRingtone: ring };
        const backend = { showMsgNotification: message };
        const gating = {
            isWinHybridPlusIncomingPopoutEnabled: vi.fn(() => true),
            isWinHybridPlusOutgoingPopoutEnabled: vi.fn(() => true)
        };
        const mutes = {
            getGlobalCallNotifications: vi.fn(() => true),
            getGlobalCallRingtone: vi.fn(() => true)
        };
        const h = domContext(focus);
        h.ctx.module = name =>
            ({
                WAWebWindowsNotificationHelpers: native,
                WAWebCallRingtone: ringtone,
                WAWebNotificationBackend: backend,
                WAWebVoipGatingUtils: gating
            })[name as "WAWebCallRingtone"];
        h.ctx.alias = name => (name === "mutes" ? { MuteCollection: mutes } : undefined);
        h.start();
        cleanup.push(h.stop);
        native.showMessageNotification();
        native.playTone();
        ringtone.playCallRingtone();
        await backend.showMsgNotification();
        expect(banner).not.toHaveBeenCalled();
        expect(tone).not.toHaveBeenCalled();
        expect(ring).not.toHaveBeenCalled();
        expect(message).not.toHaveBeenCalled();
        expect(gating.isWinHybridPlusIncomingPopoutEnabled()).toBe(false);
        expect(gating.isWinHybridPlusOutgoingPopoutEnabled()).toBe(true);
        expect(mutes.getGlobalCallNotifications()).toBe(false);
        expect(notificationsBlocked()).toBe(true);
        h.ctx.settings.muteMessages = false;
        focus.settingsChanged?.(h.ctx);
        native.showMessageNotification();
        ringtone.playCallRingtone();
        expect(banner).toHaveBeenCalledTimes(1);
        expect(ring).not.toHaveBeenCalled();
        expect(notificationsBlocked()).toBe(false);
        h.stop();
        expect(native.showMessageNotification).toBe(banner);
        expect(ringtone.playCallRingtone).toBe(ring);
        expect(gating.isWinHybridPlusIncomingPopoutEnabled()).toBe(true);
        expect(mutes.getGlobalCallNotifications()).toBe(true);
    });
    it("retries modules that arrive after startup and does not mark missing native hooks ready", () => {
        const h = domContext(focus);
        let native: any;
        h.ctx.module = () => native;
        h.start();
        cleanup.push(h.stop);
        expect(h.ctx.reportFeature).toHaveBeenCalledWith("Message alerts", "waiting", expect.any(String));
        const banner = vi.fn();
        native = { showMessageNotification: banner, showMsgNotification: vi.fn() };
        h.scan();
        h.scan();
        native.showMessageNotification();
        expect(banner).not.toHaveBeenCalled();
        h.stop();
        expect(native.showMessageNotification).toBe(banner);
    });
});

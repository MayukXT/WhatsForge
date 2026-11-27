// @vitest-environment jsdom
import { FOCUS_SESSION_STORAGE_KEY, notificationsBlocked } from "@whatsforge/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import focus from "../focus-mode";
import { domContext } from "./dom-context";

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const fn of cleanup.splice(0).reverse()) fn();
    document.body.innerHTML = "";
    document.getElementById("wf-focus-blackout")?.remove();
    document.getElementById("wf-focus-break-pill")?.remove();
    document.getElementById("wf-focus-prelock-toast")?.remove();
    document.getElementById("wf-focus-picker")?.remove();
    localStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe("Focus on the Windows hybrid notification & VoIP paths", () => {
    it("supports passive alwaysMute DND, independent call/message options, and full restoration", async () => {
        const banner = vi.fn();
        const ring = vi.fn();
        const tone = vi.fn();
        const message = vi.fn(async () => undefined);
        const triggerNotification = vi.fn(async () => undefined);
        const updateBadge = vi.fn();
        const busTrigger = vi.fn();
        const soundPlay = vi.fn();
        const offerNotice = vi.fn(async () => undefined);

        const native = { showMessageNotification: banner, playTone: tone };
        const ringtone = { playCallRingtone: ring };
        const backend = { showMsgNotification: message };
        const notifController = {
            WANotificationController: {
                triggerNotification,
                closeOrCancelAllNotifications: vi.fn()
            }
        };
        const taskbarController = {
            WATaskbarController: {
                UpdateTaskbarBadge: updateBadge,
                ResetTaskbarBadge: vi.fn()
            }
        };
        const callBus = { trigger: busTrigger };
        const reachability = {
            VoipBridgeCallReachabilityHandlers: {
                getVoipCallReachability: vi.fn(() => ({
                    canReceiveCalls: true,
                    callNotifications: true,
                    callSound: true
                }))
            }
        };
        const offerNoticeMod = { default: offerNotice };
        const soundMod = { SoundCollection: { play: soundPlay } };
        const gating = {
            isWinHybridPlusIncomingPopoutEnabled: vi.fn(() => true),
            isWinHybridPlusOutgoingPopoutEnabled: vi.fn(() => true)
        };
        const mutes = {
            getGlobalCallNotifications: vi.fn(() => true),
            getGlobalCallRingtone: vi.fn(() => true)
        };

        const h = domContext(focus, { alwaysMute: false });
        h.ctx.module = name =>
            ({
                WAWebWindowsNotificationHelpers: native,
                WAWebCallRingtone: ringtone,
                WAWebNotificationBackend: backend,
                WAWebNotificationController: notifController,
                WAWebWindowsTaskbarController: taskbarController,
                WAWebCallNotificationBus: callBus,
                WAWebVoipBridgeCallReachabilityHandlers: reachability,
                WAWebIncomingOfferNoticeVoipHandlerAction: offerNoticeMod,
                WAWebSoundCollection: soundMod,
                WAWebMuteCollection: { MuteCollection: mutes },
                WAWebVoipGatingUtils: gating
            })[name as "WAWebCallRingtone"];
        h.ctx.onModule = (name, handler) => {
            const exports = h.ctx.module(name);
            if (exports) handler(exports);
        };
        h.ctx.alias = name => (name === "mutes" ? { MuteCollection: mutes } : undefined);
        h.start();
        cleanup.push(h.stop);

        // With alwaysMute=false and no active Focus session, alerts pass through normally.
        native.showMessageNotification();
        notifController.WANotificationController.triggerNotification();
        taskbarController.WATaskbarController.UpdateTaskbarBadge(4);
        expect(banner).toHaveBeenCalledTimes(1);
        expect(triggerNotification).toHaveBeenCalledTimes(1);
        expect(updateBadge).toHaveBeenLastCalledWith(4);
        expect(notificationsBlocked()).toBe(false);

        // Enabling alwaysMute engages passive DND immediately.
        h.ctx.settings.alwaysMute = true;
        focus.settingsChanged?.(h.ctx);

        native.showMessageNotification();
        native.playTone();
        ringtone.playCallRingtone();
        const silencedTriggerPromise = notifController.WANotificationController.triggerNotification();
        expect(silencedTriggerPromise).toBeInstanceOf(Promise);
        await expect(silencedTriggerPromise).resolves.toBeUndefined();
        taskbarController.WATaskbarController.UpdateTaskbarBadge(9);
        callBus.trigger("alert_call");
        callBus.trigger("call_ended");
        soundMod.SoundCollection.play("message_chime");
        await offerNoticeMod.default();
        await backend.showMsgNotification();

        expect(banner).toHaveBeenCalledTimes(1);
        expect(tone).not.toHaveBeenCalled();
        expect(ring).not.toHaveBeenCalled();
        expect(triggerNotification).toHaveBeenCalledTimes(1);
        expect(updateBadge).toHaveBeenLastCalledWith(0);
        expect(busTrigger).toHaveBeenCalledTimes(1);
        expect(busTrigger).toHaveBeenCalledWith("call_ended");
        expect(soundPlay).not.toHaveBeenCalled();
        expect(offerNotice).not.toHaveBeenCalled();
        expect(message).not.toHaveBeenCalled();
        expect(reachability.VoipBridgeCallReachabilityHandlers.getVoipCallReachability()).toEqual({
            canReceiveCalls: true,
            callNotifications: false,
            callSound: false
        });
        expect(gating.isWinHybridPlusIncomingPopoutEnabled()).toBe(false);
        expect(gating.isWinHybridPlusOutgoingPopoutEnabled()).toBe(true);
        expect(mutes.getGlobalCallNotifications()).toBe(false);
        expect(notificationsBlocked()).toBe(true);

        // Disabling muteMessages while keeping muteCalls leaves calls muted and messages unmuted.
        h.ctx.settings.muteMessages = false;
        focus.settingsChanged?.(h.ctx);
        native.showMessageNotification();
        ringtone.playCallRingtone();
        expect(banner).toHaveBeenCalledTimes(2);
        expect(ring).not.toHaveBeenCalled();
        expect(notificationsBlocked()).toBe(false);

        h.stop();
        expect(native.showMessageNotification).toBe(banner);
        expect(ringtone.playCallRingtone).toBe(ring);
        expect(gating.isWinHybridPlusIncomingPopoutEnabled()).toBe(true);
        expect(mutes.getGlobalCallNotifications()).toBe(true);
    });

    it("suppresses VoIP stack & hybrid bridge paths during an active Focus session and syncs window title/taskbar", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 2, 10, 0, 0));
        document.title = "(3) WhatsApp";

        const bridgeShowMsg = vi.fn();
        const bridgePlayTone = vi.fn();
        const bridgeBadge = vi.fn();
        const bridgeOffer = vi.fn();
        const bridgeSignalMsg = vi.fn();
        const bridge = {
            systemIntegrationsBridge: {
                showMessageNotification: bridgeShowMsg,
                playTone: bridgePlayTone,
                updateTaskbarBadge: bridgeBadge
            },
            voip: {
                handleIncomingSignalingOffer: bridgeOffer,
                handleIncomingSignalingMessage: bridgeSignalMsg
            }
        };
        const bridgeFactory = {
            getWindowsBridge: vi.fn(() => bridge)
        };

        const stackOffer = vi.fn();
        const stackSignalMsg = vi.fn();
        const createdStack = {
            handleIncomingSignalingOffer: stackOffer,
            handleIncomingSignalingMessage: stackSignalMsg
        };
        const voipWin = {
            createWAWebVoipStackInterface: vi.fn(() => createdStack)
        };

        const cachedOffer = vi.fn();
        const cachedSignalMsg = vi.fn();
        const cachedStack = {
            handleIncomingSignalingOffer: cachedOffer,
            handleIncomingSignalingMessage: cachedSignalMsg
        };
        const voipIface = {
            getCachedVoipStackInterface: vi.fn(() => cachedStack)
        };

        const closeAllNotifs = vi.fn();
        const resetBadge = vi.fn();
        const updateBadge = vi.fn();
        const notifController = {
            WANotificationController: {
                triggerNotification: vi.fn(),
                closeOrCancelAllNotifications: closeAllNotifs
            }
        };
        const taskbarController = {
            WATaskbarController: {
                UpdateTaskbarBadge: updateBadge,
                ResetTaskbarBadge: resetBadge
            }
        };

        // Pre-persist an active flexible Focus session before startup.
        localStorage.setItem(
            FOCUS_SESSION_STORAGE_KEY,
            JSON.stringify({
                id: "s-active",
                mode: "timer",
                strict: false,
                phase: "focus",
                startedAt: Date.now(),
                endsAt: Date.now() + 10 * 60_000,
                focusMinutes: 10,
                shortBreakMinutes: 0,
                longBreakMinutes: 0,
                cycleIndex: 1,
                totalCycles: 1,
                label: "Study",
                breakUnlocked: false,
                breakPolicy: "prompt"
            })
        );

        const h = domContext(focus, { alwaysMute: false });
        h.ctx.module = name =>
            ({
                WAWebWindowsHybridBridgeFactory: bridgeFactory,
                WAWebVoipStackInterfaceWindows: voipWin,
                WAWebVoipStackInterface: voipIface,
                WAWebNotificationController: notifController,
                WAWebWindowsTaskbarController: taskbarController
            })[name as "WAWebVoipStackInterface"];
        h.ctx.onModule = (name, handler) => {
            const exports = h.ctx.module(name);
            if (exports) handler(exports);
        };
        h.ctx.alias = name =>
            name === "chats" ? { ChatCollection: { getUnreadCount: () => 7 } } : undefined;

        h.start();
        cleanup.push(h.stop);

        // Window state synchronized immediately on startup.
        expect(closeAllNotifs).toHaveBeenCalledTimes(1);
        expect(resetBadge).toHaveBeenCalledTimes(1);
        expect(document.title).toBe("WhatsApp — Focus Mode");

        // Hybrid bridge & VoIP stacks intercepted.
        const resolvedBridge = bridgeFactory.getWindowsBridge();
        resolvedBridge.systemIntegrationsBridge.showMessageNotification();
        resolvedBridge.systemIntegrationsBridge.playTone();
        resolvedBridge.systemIntegrationsBridge.updateTaskbarBadge(5);
        await resolvedBridge.voip.handleIncomingSignalingOffer({ callId: "c1" });
        await resolvedBridge.voip.handleIncomingSignalingMessage({ type: "offer", callId: "c1" });
        await resolvedBridge.voip.handleIncomingSignalingMessage({ type: "terminate", callId: "c1" });

        expect(bridgeShowMsg).not.toHaveBeenCalled();
        expect(bridgePlayTone).not.toHaveBeenCalled();
        expect(bridgeBadge).toHaveBeenCalledWith(0);
        expect(bridgeOffer).not.toHaveBeenCalled();
        expect(bridgeSignalMsg).toHaveBeenCalledTimes(1);
        expect(bridgeSignalMsg).toHaveBeenCalledWith({ type: "terminate", callId: "c1" });

        const stack = voipWin.createWAWebVoipStackInterface();
        await stack.handleIncomingSignalingOffer({ callId: "c2" });
        await stack.handleIncomingSignalingMessage({ tag: "offer" });
        await stack.handleIncomingSignalingMessage({ tag: "reject" });
        expect(stackOffer).not.toHaveBeenCalled();
        expect(stackSignalMsg).toHaveBeenCalledTimes(1);
        expect(stackSignalMsg).toHaveBeenCalledWith({ tag: "reject" });

        await cachedStack.handleIncomingSignalingOffer({ callId: "c3" });
        expect(cachedOffer).not.toHaveBeenCalled();

        // Ending flexible Focus restores document.title and refreshes unread badge count.
        document.querySelector<HTMLButtonElement>('[data-wf-focus-action="end-session"]')?.click();
        expect(document.title).toBe("(3) WhatsApp");
        expect(updateBadge).toHaveBeenCalledWith(7);
    });

    it("binds modules that execute after startup without polling or marking missing hooks ready", () => {
        const h = domContext(focus, { alwaysMute: true });
        const listeners = new Map<string, (exports: Record<string, unknown>) => void>();
        h.ctx.onModule = (name, handler) => {
            listeners.set(name, handler);
        };
        h.start();
        cleanup.push(h.stop);
        expect(h.ctx.reportFeature).toHaveBeenCalledWith("Message alerts", "waiting", expect.any(String));
        const banner = vi.fn();
        const native = { showMessageNotification: banner };
        listeners.get("WAWebWindowsNotificationHelpers")!(native);
        listeners.get("WAWebNotificationBackend")!({ showMsgNotification: vi.fn() });
        native.showMessageNotification();
        expect(banner).not.toHaveBeenCalled();
        h.stop();
        expect(native.showMessageNotification).toBe(banner);
        listeners.get("WAWebWindowsNotificationHelpers")!(native);
        expect(native.showMessageNotification).toBe(banner);
    });
});

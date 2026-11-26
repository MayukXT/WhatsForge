// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import acp from "../bypass-acp";
import { domContext } from "./dom-context";

const cleanup: Array<() => void> = [];

afterEach(() => {
    for (const stop of cleanup.splice(0).reverse()) stop();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
});

function createModuleSet() {
    const uiUtils = {
        isLimitSharingReceiverEnabled: vi.fn(() => true),
        isLimitSharingReceiverEnabledFor: vi.fn((arg?: { limitSharing?: unknown; acp2Setting?: unknown }) =>
            Boolean(arg?.limitSharing || arg?.acp2Setting)
        ),
        isLimitSharingReceiverEnabledForValue: vi.fn(() => true),
        isLimitSharingReceiverEnabledForUsers: vi.fn(() => true),
        isLimitSharingReceiverEnabledForUsersFor: vi.fn(() => true),
        isAcp2ReceiverEnabled: vi.fn(() => true),
        isAcp2ReceiverEnabledFor: vi.fn(() => true),
        isAcp2ReceiverEnabledForValue: vi.fn(() => true),
        showLimitSharingInvokeBlockedPopup: vi.fn(() => "blocked-popup"),
        maybeOpusProcessChatOnOpen: vi.fn(() => "opus-processed"),
        // Honest Chat Info status rows and notifications must remain untouched.
        getAcpSettingRow: vi.fn(() => ({ label: "Advanced chat privacy: On" })),
        getAcpSettingRowFor: vi.fn(() => ({ label: "Restricted chat" })),
        showLimitSharingDrawer: vi.fn(() => "drawer-open"),
        showAcp2Drawer: vi.fn(() => "acp2-drawer-open"),
        getLimitSharingMessageNotification: vi.fn(() => "acp-notice"),
        getAcp2MessageNotification: vi.fn(() => "acp2-notice")
    };

    const gatingUtils = {
        isChatAcp2Restricted: vi.fn(() => true),
        isAcp2RestrictedSetting: vi.fn(() => true)
    };

    const hideReceivedMsgs = {
        hideMsgsReceivedInAcp2RestrictedChat: vi.fn(
            async (_input: { messageType?: string; msgs: unknown[]; proto?: unknown }) => [] as unknown[]
        ),
        hideScheduledMsgInAcp2RestrictedChat: vi.fn(
            async (_input: { chatWid?: string; messageType?: string; t?: number }) => true
        ),
        wouldHideMsgInAcp2RestrictedChat: vi.fn(
            async (_input: { chatWid?: string; messageType?: string }) => true
        )
    };

    const exportGatingUtils = {
        canExportChatFor: vi.fn(
            (input: {
                acp2Setting?: unknown;
                chatId?: string;
                hasLoadedMsgs?: boolean;
                isNewsletter?: boolean;
                isPSA?: boolean;
                lastReceivedKey?: string;
                limitSharing?: unknown;
            }) =>
                !input.isNewsletter &&
                !input.isPSA &&
                Boolean(input.hasLoadedMsgs) &&
                Boolean(input.lastReceivedKey) &&
                !input.limitSharing &&
                !input.acp2Setting &&
                !uiUtils.isLimitSharingReceiverEnabledFor(input)
        ),
        canExportChat(chat: {
            id: string;
            msgs: { length: number };
            getIsNewsletter: () => boolean;
            getIsPSA: () => boolean;
            lastReceivedKey?: string;
            limitSharing?: unknown;
            acp2Setting?: unknown;
        }) {
            return exportGatingUtils.canExportChatFor({
                acp2Setting: chat.acp2Setting,
                chatId: chat.id,
                hasLoadedMsgs: chat.msgs.length > 0,
                isNewsletter: chat.getIsNewsletter(),
                isPSA: chat.getIsPSA(),
                lastReceivedKey: chat.lastReceivedKey,
                limitSharing: chat.limitSharing
            });
        }
    };

    return { uiUtils, gatingUtils, hideReceivedMsgs, exportGatingUtils };
}

describe("bypass-acp", () => {
    it("exposes updated search terms for ACP, ACP2 and export chat", () => {
        expect(acp.searchTerms).toEqual(
            expect.arrayContaining([
                "advanced chat privacy",
                "ACP",
                "restrictions",
                "export chat",
                "e2ee",
                "restricted chat",
                "acp2"
            ])
        );
    });

    it("unlocks all ACP/ACP2 predicates and no-ops popups while keeping Chat Info status rows intact", () => {
        const { uiUtils, gatingUtils, hideReceivedMsgs, exportGatingUtils } = createModuleSet();
        const originals = {
            getAcpSettingRow: uiUtils.getAcpSettingRow,
            getAcpSettingRowFor: uiUtils.getAcpSettingRowFor,
            showLimitSharingDrawer: uiUtils.showLimitSharingDrawer,
            showAcp2Drawer: uiUtils.showAcp2Drawer,
            getLimitSharingMessageNotification: uiUtils.getLimitSharingMessageNotification,
            getAcp2MessageNotification: uiUtils.getAcp2MessageNotification,
            blockedPopup: uiUtils.showLimitSharingInvokeBlockedPopup,
            opusProcess: uiUtils.maybeOpusProcessChatOnOpen
        };

        const h = domContext(acp);
        cleanup.push(h.stop);
        h.ctx.module = name =>
            ({
                WAWebLimitSharingUIUtils: uiUtils,
                WAWebLimitSharingGatingUtils: gatingUtils,
                WAWebLimitSharingAcp2HideReceivedMsgs: hideReceivedMsgs,
                WAWebExportChatGatingUtils: exportGatingUtils
            })[name];

        h.start();

        expect(uiUtils.isLimitSharingReceiverEnabled()).toBe(false);
        expect(uiUtils.isLimitSharingReceiverEnabledFor({ limitSharing: { enabled: true } })).toBe(false);
        expect(uiUtils.isLimitSharingReceiverEnabledForValue()).toBe(false);
        expect(uiUtils.isLimitSharingReceiverEnabledForUsers()).toBe(false);
        expect(uiUtils.isLimitSharingReceiverEnabledForUsersFor()).toBe(false);
        expect(uiUtils.isAcp2ReceiverEnabled()).toBe(false);
        expect(uiUtils.isAcp2ReceiverEnabledFor()).toBe(false);
        expect(uiUtils.isAcp2ReceiverEnabledForValue()).toBe(false);

        expect(uiUtils.showLimitSharingInvokeBlockedPopup()).toBeUndefined();
        expect(originals.blockedPopup).not.toHaveBeenCalled();
        expect(uiUtils.maybeOpusProcessChatOnOpen()).toBeUndefined();
        expect(originals.opusProcess).not.toHaveBeenCalled();

        expect(gatingUtils.isChatAcp2Restricted()).toBe(false);
        expect(gatingUtils.isAcp2RestrictedSetting()).toBe(false);

        // Chat Info rows, drawers and message notifications stay intact.
        expect(uiUtils.getAcpSettingRow).toBe(originals.getAcpSettingRow);
        expect(uiUtils.getAcpSettingRowFor).toBe(originals.getAcpSettingRowFor);
        expect(uiUtils.showLimitSharingDrawer).toBe(originals.showLimitSharingDrawer);
        expect(uiUtils.showAcp2Drawer).toBe(originals.showAcp2Drawer);
        expect(uiUtils.getLimitSharingMessageNotification).toBe(originals.getLimitSharingMessageNotification);
        expect(uiUtils.getAcp2MessageNotification).toBe(originals.getAcp2MessageNotification);
        expect(uiUtils.getAcpSettingRow()).toEqual({ label: "Advanced chat privacy: On" });
        expect(uiUtils.showLimitSharingDrawer()).toBe("drawer-open");
    });

    it("unlocks Export Chat for ACP/ACP2 chats while preserving non-ACP gating and Backbone prototypes", () => {
        const { uiUtils, gatingUtils, hideReceivedMsgs, exportGatingUtils } = createModuleSet();
        const originalCanExportChatFor = exportGatingUtils.canExportChatFor;

        const h = domContext(acp);
        cleanup.push(h.stop);
        h.ctx.module = name =>
            ({
                WAWebLimitSharingUIUtils: uiUtils,
                WAWebLimitSharingGatingUtils: gatingUtils,
                WAWebLimitSharingAcp2HideReceivedMsgs: hideReceivedMsgs,
                WAWebExportChatGatingUtils: exportGatingUtils
            })[name];

        h.start();

        // Menu item & Chat Info section call canExportChatFor with plain objects.
        expect(
            exportGatingUtils.canExportChatFor({
                acp2Setting: { enabled: true },
                chatId: "friend@c.us",
                hasLoadedMsgs: true,
                isNewsletter: false,
                isPSA: false,
                lastReceivedKey: "false_friend@c.us_1",
                limitSharing: { enabled: true }
            })
        ).toBe(true);

        // The wrapped function strips ACP fields only on a shallow clone, keeping ordinary guards intact.
        expect(originalCanExportChatFor).toHaveBeenCalledWith(
            expect.objectContaining({
                chatId: "friend@c.us",
                hasLoadedMsgs: true,
                isNewsletter: false,
                isPSA: false,
                lastReceivedKey: "false_friend@c.us_1",
                acp2Setting: undefined,
                limitSharing: undefined
            })
        );

        expect(
            exportGatingUtils.canExportChatFor({
                acp2Setting: undefined,
                chatId: "channel@newsletter",
                hasLoadedMsgs: true,
                isNewsletter: true,
                isPSA: false,
                lastReceivedKey: "false_channel@newsletter_1",
                limitSharing: undefined
            })
        ).toBe(false);

        expect(
            exportGatingUtils.canExportChatFor({
                chatId: "psa@c.us",
                hasLoadedMsgs: true,
                isNewsletter: false,
                isPSA: true,
                lastReceivedKey: "false_psa@c.us_1",
                limitSharing: { enabled: true }
            })
        ).toBe(false);

        expect(
            exportGatingUtils.canExportChatFor({
                chatId: "empty@c.us",
                hasLoadedMsgs: false,
                isNewsletter: false,
                isPSA: false,
                lastReceivedKey: "false_empty@c.us_1",
                limitSharing: { enabled: true }
            })
        ).toBe(false);

        // Backbone-like Chat instance preserves prototype methods when passed to canExportChat.
        class ChatModel {
            id = "backbone@c.us";
            msgs = [{ id: "m1" }];
            lastReceivedKey = "false_backbone@c.us_1";
            limitSharing = { enabled: true };
            acp2Setting = { enabled: true };
            getIsNewsletter() {
                return false;
            }
            getIsPSA() {
                return false;
            }
        }
        expect(exportGatingUtils.canExportChat(new ChatModel())).toBe(true);
    });

    it("keeps received and scheduled messages visible in ACP2 restricted chats", async () => {
        const { uiUtils, gatingUtils, hideReceivedMsgs, exportGatingUtils } = createModuleSet();
        const originalHideMsgs = hideReceivedMsgs.hideMsgsReceivedInAcp2RestrictedChat;
        const originalHideScheduled = hideReceivedMsgs.hideScheduledMsgInAcp2RestrictedChat;

        const h = domContext(acp);
        cleanup.push(h.stop);
        h.ctx.module = name =>
            ({
                WAWebLimitSharingUIUtils: uiUtils,
                WAWebLimitSharingGatingUtils: gatingUtils,
                WAWebLimitSharingAcp2HideReceivedMsgs: hideReceivedMsgs,
                WAWebExportChatGatingUtils: exportGatingUtils
            })[name];

        h.start();

        const received = [{ id: "msg-1" }, { id: "msg-2" }];
        const scheduled = { chatWid: "friend@lid", messageType: "chat", t: 123 };

        await expect(
            hideReceivedMsgs.hideMsgsReceivedInAcp2RestrictedChat({
                messageType: "chat",
                msgs: received,
                proto: {}
            })
        ).resolves.toBe(received);
        expect(originalHideMsgs).not.toHaveBeenCalled();

        await expect(
            hideReceivedMsgs.hideMsgsReceivedInAcp2RestrictedChat({ messageType: "chat" } as never)
        ).resolves.toEqual([]);
        expect(originalHideMsgs).toHaveBeenCalledTimes(1);

        await expect(hideReceivedMsgs.hideScheduledMsgInAcp2RestrictedChat(scheduled)).resolves.toBe(false);
        expect(originalHideScheduled).not.toHaveBeenCalled();

        await expect(
            hideReceivedMsgs.wouldHideMsgInAcp2RestrictedChat({ chatWid: "friend@lid", messageType: "chat" })
        ).resolves.toBe(false);
    });

    it("unblocks copy, forward, download, reply, react and keep-in-chat predicates at actionDepth 0", () => {
        const { uiUtils, gatingUtils } = createModuleSet();

        const canForwardMsg = (msg: { available: boolean }, chat: unknown) =>
            msg.available &&
            !uiUtils.isLimitSharingReceiverEnabledFor(chat as never) &&
            !gatingUtils.isChatAcp2Restricted();
        const canCopyMessage = (msg: { hasText: boolean }) =>
            msg.hasText && !uiUtils.isLimitSharingReceiverEnabled() && !gatingUtils.isAcp2RestrictedSetting();
        const canDownloadMsg = (msg: { hasMedia: boolean }) =>
            msg.hasMedia && !uiUtils.isLimitSharingReceiverEnabledForValue();
        const canReply = () => !uiUtils.isAcp2ReceiverEnabled();
        const canReact = () => !uiUtils.isAcp2ReceiverEnabledFor();
        const canKeepInChat = () => !uiUtils.isAcp2ReceiverEnabledForValue();

        const h = domContext(acp);
        cleanup.push(h.stop);
        h.ctx.module = name =>
            ({
                WAWebLimitSharingUIUtils: uiUtils,
                WAWebLimitSharingGatingUtils: gatingUtils
            })[name];

        h.start();

        expect(canForwardMsg({ available: true }, { limitSharing: true })).toBe(true);
        expect(canForwardMsg({ available: false }, { limitSharing: true })).toBe(false);
        expect(canCopyMessage({ hasText: true })).toBe(true);
        expect(canCopyMessage({ hasText: false })).toBe(false);
        expect(canDownloadMsg({ hasMedia: true })).toBe(true);
        expect(canDownloadMsg({ hasMedia: false })).toBe(false);
        expect(canReply()).toBe(true);
        expect(canReact()).toBe(true);
        expect(canKeepInChat()).toBe(true);
    });

    it("binds modules arriving late via onModule without double-wrapping, reports features, and restores on stop", async () => {
        const { uiUtils, gatingUtils, hideReceivedMsgs, exportGatingUtils } = createModuleSet();
        const originals = {
            isLimitSharingReceiverEnabledFor: uiUtils.isLimitSharingReceiverEnabledFor,
            isChatAcp2Restricted: gatingUtils.isChatAcp2Restricted,
            hideMsgsReceivedInAcp2RestrictedChat: hideReceivedMsgs.hideMsgsReceivedInAcp2RestrictedChat,
            canExportChatFor: exportGatingUtils.canExportChatFor
        };

        const listeners = new Map<string, (exports: Record<string, unknown>) => void>();
        const h = domContext(acp);
        cleanup.push(h.stop);
        h.ctx.onModule = (name, handler) => {
            listeners.set(name, handler);
        };

        h.start();

        expect(h.ctx.reportFeature).toHaveBeenCalledWith("Local ACP actions", "waiting", expect.any(String));
        expect(h.ctx.reportFeature).toHaveBeenCalledWith("Export chat", "waiting", expect.any(String));
        expect(h.ctx.reportFeature).toHaveBeenCalledWith(
            "Restricted chats (ACP2)",
            "waiting",
            expect.any(String)
        );

        listeners.get("WAWebLimitSharingUIUtils")!(uiUtils);
        const firstWrappedRef = uiUtils.isLimitSharingReceiverEnabledFor;
        expect(h.ctx.reportFeature).toHaveBeenCalledWith("Local ACP actions", "ready", expect.any(String));
        expect(h.ctx.reportFeature).toHaveBeenCalledWith("Export chat", "ready", expect.any(String));

        listeners.get("WAWebLimitSharingGatingUtils")!(gatingUtils);
        // Re-firing update must not double-wrap already-bound exports.
        expect(uiUtils.isLimitSharingReceiverEnabledFor).toBe(firstWrappedRef);

        listeners.get("WAWebLimitSharingAcp2HideReceivedMsgs")!(hideReceivedMsgs);
        listeners.get("WAWebExportChatGatingUtils")!(exportGatingUtils);

        expect(h.ctx.reportFeature).toHaveBeenCalledWith(
            "Restricted chats (ACP2)",
            "ready",
            expect.any(String)
        );
        expect(
            exportGatingUtils.canExportChatFor({
                chatId: "late@c.us",
                hasLoadedMsgs: true,
                isNewsletter: false,
                isPSA: false,
                lastReceivedKey: "k1",
                limitSharing: { enabled: true }
            })
        ).toBe(true);

        h.stop();

        expect(uiUtils.isLimitSharingReceiverEnabledFor).toBe(originals.isLimitSharingReceiverEnabledFor);
        expect(gatingUtils.isChatAcp2Restricted).toBe(originals.isChatAcp2Restricted);
        expect(hideReceivedMsgs.hideMsgsReceivedInAcp2RestrictedChat).toBe(
            originals.hideMsgsReceivedInAcp2RestrictedChat
        );
        expect(exportGatingUtils.canExportChatFor).toBe(originals.canExportChatFor);

        expect(
            exportGatingUtils.canExportChatFor({
                chatId: "late@c.us",
                hasLoadedMsgs: true,
                isNewsletter: false,
                isPSA: false,
                lastReceivedKey: "k1",
                limitSharing: { enabled: true }
            })
        ).toBe(false);
        await expect(
            hideReceivedMsgs.hideMsgsReceivedInAcp2RestrictedChat({
                messageType: "chat",
                msgs: [{ id: "m1" }]
            })
        ).resolves.toEqual([]);

        // Late module callbacks after stop must remain ignored.
        listeners.get("WAWebLimitSharingGatingUtils")!(gatingUtils);
        expect(gatingUtils.isChatAcp2Restricted).toBe(originals.isChatAcp2Restricted);
    });
});

// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import allowVirtualDevices from "../allow-virtual-devices";
import betterChat from "../better-chat";
import discordPresence from "../discord-presence";
import { domContext } from "./dom-context";

const cleanup: Array<() => void> = [];

afterEach(() => {
    for (const stop of cleanup.splice(0).reverse()) stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (window as unknown as Record<string, unknown>).__whatsforge_discord_presence;
    document.body.innerHTML = "";
});

it("better-chat highlights mentions/replies via PN/LID equivalence and respects double-click reply vs edit fallback", () => {
    const mePn = "me@c.us";
    const meLid = "123456@lid";
    const openModal = vi.fn();
    const replyHandler = vi.fn();
    let editable = true;

    const main = document.createElement("div");
    main.id = "main";
    main.innerHTML = `
        <div role="row" id="r-mention"><div data-id="false_g@g.us_M1"><span class="selectable-text">hello</span></div></div>
        <div role="row" id="r-own"><div data-id="true_g@g.us_M2"><span class="selectable-text">my msg</span></div></div>
        <div role="row" id="r-other"><div data-id="false_g@g.us_M3"><span class="selectable-text">plain</span></div></div>
    `;
    document.body.append(main);

    const activeChat = { id: "g@g.us", isGroup: true };
    const msgs = new Map<string, Record<string, unknown>>([
        ["false_g@g.us_M1", { id: "false_g@g.us_M1", mentionedJidList: [meLid] }],
        ["true_g@g.us_M2", { id: "true_g@g.us_M2", fromMe: true }],
        ["false_g@g.us_M3", { id: "false_g@g.us_M3", fromMe: false }]
    ]);

    const h = domContext(betterChat, { expiredOwnMessageAction: "reply" });
    h.ctx.alias = name =>
        name === "chats"
            ? { ChatCollection: { getActive: () => activeChat } }
            : name === "messages"
              ? { MsgCollection: { get: (id: string) => msgs.get(id) } }
              : undefined;
    h.ctx.module = name =>
        ({
            WAWebUserPrefsMeUser: { getMeUser: () => mePn, getMaybeMeLidUser: () => meLid },
            WAWebMsgActionCapability: { canEnterEditingFlow: () => editable },
            "WAWebMessageEditFlow.react": { default: () => ({ ok: true }) },
            WAWebModalManager: { ModalManager: { open: openModal } },
            WAWebMessageHandlers: { handleMessageReply: replyHandler },
            WAWebWamEnumQuotedMessageUserJourneyEntryPoint: {
                QUOTED_MESSAGE_USER_JOURNEY_ENTRY_POINT: { CONTEXT_MENU_REPLY_BUTTON: 7 }
            }
        })[name];

    h.start();
    cleanup.push(h.stop);

    expect(document.getElementById("r-mention")!.classList.contains("wf-better-row")).toBe(true);
    expect(document.getElementById("r-other")!.classList.contains("wf-better-row")).toBe(false);

    // Double-clicking inside text must NOT hijack selection; double-clicking the row box triggers edit.
    document
        .querySelector("#r-own .selectable-text")!
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(openModal).not.toHaveBeenCalled();

    document.getElementById("r-own")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(openModal).toHaveBeenCalledTimes(1);

    // Expired own message defaults to reply when expiredOwnMessageAction === "reply".
    editable = false;
    document.getElementById("r-own")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(replyHandler).toHaveBeenCalledTimes(1);

    // Setting expiredOwnMessageAction to "none" disables fallback reply for own expired messages.
    h.ctx.settings.expiredOwnMessageAction = "none";
    document.getElementById("r-own")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(replyHandler).toHaveBeenCalledTimes(1);
});

it("discord-presence hides raw phone numbers and hides while preserving startTimestamp across unfocus", () => {
    vi.useFakeTimers();
    const sent: Array<Record<string, unknown>> = [];
    (window as unknown as Record<string, unknown>).__whatsforge_discord_presence = (raw: string) => {
        sent.push(JSON.parse(raw));
    };

    let focused = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);

    const activeChat: Record<string, unknown> = {
        id: "15551234567@c.us",
        isGroup: false,
        formattedTitle: "+1 (555) 123-4567"
    };

    const h = domContext(discordPresence, {
        showPersonalChatName: true,
        hideWhenUnfocused: true,
        unfocusGraceSeconds: 2
    });
    h.ctx.alias = name =>
        name === "chats" ? { ChatCollection: { getActive: () => activeChat } } : undefined;

    h.start();
    cleanup.push(h.stop);

    expect(sent.at(-1)).toMatchObject({
        action: "set",
        details: "Reading a chat"
    });
    expect(JSON.stringify(sent.at(-1))).not.toContain("555");
    const initialStart = sent.at(-1)!.startTimestamp;
    expect(typeof initialStart).toBe("number");

    // Lose focus -> clears after grace period
    focused = false;
    window.dispatchEvent(new Event("blur"));
    vi.advanceTimersByTime(2000);
    expect(sent.at(-1)).toMatchObject({ action: "clear" });

    // Refocus on named group chat -> restores with SAME startTimestamp
    activeChat.id = "team@g.us";
    activeChat.isGroup = true;
    activeChat.formattedTitle = "Design Team";
    focused = true;
    window.dispatchEvent(new Event("focus"));
    vi.advanceTimersByTime(200);
    expect(sent.at(-1)).toMatchObject({
        action: "set",
        details: "Reading Design Team",
        startTimestamp: initialStart
    });
});

it("allow-virtual-devices patches VoIP flags and relaxes exact constraints to ideal after OverconstrainedError", async () => {
    const voipConfig: Record<string, unknown> = {
        allowVirtualDevices: false,
        isWinWebCallingEnabled: () => false
    };
    const fakeStream = { id: "obs-stream" } as unknown as MediaStream;
    const getUserMedia = vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error("Overconstrained"), { name: "OverconstrainedError" }))
        .mockResolvedValueOnce(fakeStream);

    vi.stubGlobal("navigator", {
        mediaDevices: { getUserMedia }
    });

    const h = domContext(allowVirtualDevices);
    h.ctx.module = name => (name === "WAWebVoipConfig" ? voipConfig : undefined);
    h.start();
    cleanup.push(h.stop);

    expect(voipConfig.allowVirtualDevices).toBe(true);
    expect((voipConfig.isWinWebCallingEnabled as () => boolean)()).toBe(true);

    const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { exact: 1280 }, frameRate: { exact: 30 } },
        audio: true
    });
    expect(stream).toBe(fakeStream);
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(getUserMedia.mock.calls[1]![0]).toEqual({
        video: { width: { ideal: 1280 }, frameRate: { ideal: 30 } },
        audio: true
    });
});

it("better-chat observes #main mounted after startup and resolves named MessageEditFlow export", async () => {
    vi.useFakeTimers();
    const openModal = vi.fn();
    const mePn = "me@c.us";
    const activeChat = { id: "g@g.us", isGroup: true };
    const msgs = new Map<string, Record<string, unknown>>([
        ["false_g@g.us_M1", { id: "false_g@g.us_M1", mentionedJidList: [mePn] }],
        ["true_g@g.us_M2", { id: "true_g@g.us_M2", fromMe: true }]
    ]);

    const h = domContext(betterChat);
    h.ctx.alias = name =>
        name === "chats"
            ? { ChatCollection: { getActive: () => activeChat } }
            : name === "messages"
              ? { MsgCollection: { get: (id: string) => msgs.get(id) } }
              : undefined;
    h.ctx.module = name =>
        ({
            WAWebUserPrefsMeUser: { getMeUser: () => mePn },
            WAWebMsgActionCapability: { canEnterEditingFlow: () => true },
            "WAWebMessageEditFlow.react": { MessageEditFlow: () => ({ ok: true }) },
            WAWebModalManager: { ModalManager: { open: openModal } }
        })[name];

    // Start before #main exists (simulating document_start).
    h.start();
    cleanup.push(h.stop);

    const main = document.createElement("div");
    main.id = "main";
    main.innerHTML = `
        <div role="row" id="r-late"><div data-id="false_g@g.us_M1"><span class="selectable-text">hi</span></div></div>
        <div role="row" id="r-own-named"><div data-id="true_g@g.us_M2"><span class="selectable-text">mine</span></div></div>
    `;
    document.body.append(main);

    await vi.advanceTimersByTimeAsync(150);
    expect(document.getElementById("r-late")!.classList.contains("wf-better-row")).toBe(true);

    document.getElementById("r-own-named")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(openModal).toHaveBeenCalledTimes(1);
});

it("allow-virtual-devices passes non-OverconstrainedError errors through without re-prompting", async () => {
    const getUserMedia = vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error("Permission denied"), { name: "NotAllowedError" }));

    vi.stubGlobal("navigator", {
        mediaDevices: { getUserMedia }
    });

    const h = domContext(allowVirtualDevices);
    h.start();
    cleanup.push(h.stop);

    await expect(
        navigator.mediaDevices.getUserMedia({ video: { width: { exact: 1280 } }, audio: true })
    ).rejects.toThrow("Permission denied");
    expect(getUserMedia).toHaveBeenCalledTimes(1);
});

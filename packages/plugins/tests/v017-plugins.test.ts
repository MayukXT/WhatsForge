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
    vi.resetModules();
    delete (window as unknown as Record<string, unknown>).__whatsforge_discord_presence;
    delete (window as unknown as Record<string, unknown>).__d;
    delete (window as unknown as Record<string, unknown>).require;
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

it("better-chat paints symmetric row highlights and edits own messages with bare mid and SafeMsg", async () => {
    vi.resetModules();
    Object.assign(window, {
        __d: () => undefined,
        require: (name: string) =>
            name === "react"
                ? {
                      createElement: (type: unknown, props: any, ...children: unknown[]) => ({
                          type,
                          props,
                          children
                      })
                  }
                : undefined
    });
    const { install } = await import("../../core/src/modules/registry");
    install();
    (window as unknown as { __d: (id: string, deps: unknown[], fn: () => void) => void }).__d(
        "react",
        [],
        () => undefined
    );
    const { default: freshBetterChat } = await import("../better-chat");

    const openModal = vi.fn();
    const replyHandler = vi.fn();
    const editFlowSpy = vi.fn(() => ({ ok: true }));

    const main = document.createElement("div");
    main.id = "main";
    main.innerHTML = `
        <div role="row" id="r-bare-own"><div data-id="3EB0BAREOWNMID"><span class="selectable-text">recent mine</span></div></div>
        <div role="row" id="r-getter-own"><div data-id="3EB0GETTEROWN"><span class="selectable-text">by getter</span></div></div>
    `;
    document.body.append(main);

    const bareModel = {
        id: { id: "3EB0BAREOWNMID", fromMe: true, _serialized: "true_me@c.us_3EB0BAREOWNMID" }
    };
    const getterModel = {
        id: { id: "3EB0GETTEROWN", _serialized: "other_me@c.us_3EB0GETTEROWN" }
    };
    const bareProxy = { id: bareModel.id, raw: bareModel };
    const getterProxy = { id: getterModel.id, raw: getterModel };
    const safeByRaw = new Map<unknown, unknown>([
        [bareModel, { kind: "safe", raw: bareModel, unsafe: () => bareModel }],
        [getterModel, { kind: "safe", raw: getterModel, unsafe: () => getterModel }]
    ]);
    const activeChat = {
        id: "friend@c.us",
        msgs: {
            getModelsArray: () => [bareProxy, getterProxy]
        }
    };

    const h = domContext(freshBetterChat, { expiredOwnMessageAction: "reply" });
    h.ctx.alias = name =>
        name === "chats" ? { ChatCollection: { getActive: () => activeChat } } : undefined;
    h.ctx.module = name =>
        ({
            WAWebStateUtils: { unproxy: (m: { raw?: unknown }) => m.raw ?? m },
            WAWebMsgGetters: {
                getIsSentByMe: (m: unknown) => m === getterModel
            },
            WAWebFrontendMsgGetters: {
                getSafeMsg: (m: unknown) => safeByRaw.get(m) ?? m
            },
            WAWebMsgActionCapability: { canEnterEditingFlow: () => true },
            "WAWebMessageEditFlow.react": { default: editFlowSpy },
            WAWebModalManager: {
                ModalManager: {
                    open: (el: { type: (p: unknown) => unknown; props: unknown }) => {
                        openModal(el);
                        if (typeof el?.type === "function") el.type(el.props);
                    }
                }
            },
            WAWebMessageHandlers: { handleMessageReply: replyHandler },
            WAWebWamEnumQuotedMessageUserJourneyEntryPoint: {
                QUOTED_MESSAGE_USER_JOURNEY_ENTRY_POINT: { CONTEXT_MENU_REPLY_BUTTON: 7 }
            }
        })[name];

    h.start();
    cleanup.push(h.stop);

    const injectedCss = Array.from(document.head.querySelectorAll("style"))
        .map(s => s.textContent ?? "")
        .join("\n");
    expect(injectedCss).toContain(".wf-better-row::before");
    expect(injectedCss).toContain("inset: var(--wf-row-top, 0px) 0 var(--wf-row-bottom, 6px) 0;");

    document.getElementById("r-bare-own")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(replyHandler).not.toHaveBeenCalled();
    expect(openModal).toHaveBeenCalledTimes(1);
    expect(editFlowSpy).toHaveBeenCalledTimes(1);
    const passedProps = editFlowSpy.mock.calls[0]![0] as { msg: { unsafe?: () => unknown } };
    expect(typeof passedProps.msg.unsafe).toBe("function");
    expect(passedProps.msg.unsafe?.()).toBe(bareModel);

    document.getElementById("r-getter-own")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(replyHandler).not.toHaveBeenCalled();
    expect(openModal).toHaveBeenCalledTimes(2);
    expect(editFlowSpy).toHaveBeenCalledTimes(2);
    const passedGetterProps = editFlowSpy.mock.calls[1]![0] as { msg: { unsafe?: () => unknown } };
    expect(passedGetterProps.msg.unsafe?.()).toBe(getterModel);
});

it("better-chat dynamically adjusts top and bottom highlight insets for tight neighbors and reaction pills", () => {
    const mePn = "me@c.us";
    const main = document.createElement("div");
    main.id = "main";
    main.innerHTML = `
        <div role="row" id="r-prev-tight"><div data-id="false_g@g.us_P1"><div data-testid="msg-container">prev same</div></div></div>
        <div role="row" id="r-tight-top"><div data-id="false_g@g.us_M1"><div data-testid="msg-container">tight top</div></div></div>
        <div role="row" id="r-prev-norm"><div data-id="false_g@g.us_P2"><div data-testid="msg-container">prev norm</div></div></div>
        <div role="row" id="r-rxn-bot"><div data-id="false_g@g.us_M2"><div data-testid="msg-container">with rxn</div><button class="rxn-pill">👍</button></div></div>
        <div role="row" id="r-tight-bot"><div data-id="false_g@g.us_M3"><div data-testid="msg-container">tight bot</div></div></div>
        <div role="row" id="r-after-tight"><div data-id="false_g@g.us_P3"><div data-testid="msg-container">after tight</div></div></div>
    `;
    document.body.append(main);

    const rectMap = new Map<Element, { top: number; bottom: number }>([
        // r-prev-tight has only 2px bottom gutter before r-tight-top
        [document.getElementById("r-prev-tight")!, { top: 0, bottom: 50 }],
        [document.querySelector("#r-prev-tight [data-testid='msg-container']")!, { top: 0, bottom: 48 }],
        // r-tight-top has 2px gap above and 12px gap below
        [document.getElementById("r-tight-top")!, { top: 50, bottom: 130 }],
        [document.querySelector("#r-tight-top [data-testid='msg-container']")!, { top: 50, bottom: 118 }],
        // r-prev-norm ends 12px above r-rxn-bot
        [document.getElementById("r-prev-norm")!, { top: 130, bottom: 200 }],
        [document.querySelector("#r-prev-norm [data-testid='msg-container']")!, { top: 130, bottom: 188 }],
        // r-rxn-bot has 12px above, 38px msg bottom gap with a 22px reaction pill leaving 16px underneath
        [document.getElementById("r-rxn-bot")!, { top: 200, bottom: 320 }],
        [document.querySelector("#r-rxn-bot [data-testid='msg-container']")!, { top: 200, bottom: 282 }],
        [document.querySelector("#r-rxn-bot .rxn-pill")!, { top: 280, bottom: 304 }],
        // r-tight-bot has 16px gap above (from rxn pill? here next sibling of rxn row is 320, so r-rxn-bot rxn leaves 16px) and 2px tight gap below
        [document.getElementById("r-tight-bot")!, { top: 320, bottom: 390 }],
        [document.querySelector("#r-tight-bot [data-testid='msg-container']")!, { top: 320, bottom: 388 }],
        [document.getElementById("r-after-tight")!, { top: 390, bottom: 450 }],
        [document.querySelector("#r-after-tight [data-testid='msg-container']")!, { top: 390, bottom: 438 }]
    ]);

    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const box = rectMap.get(this) ?? { top: 0, bottom: 0 };
        const height = Math.max(0, box.bottom - box.top);
        return {
            x: 0,
            y: box.top,
            top: box.top,
            bottom: box.bottom,
            left: 0,
            right: 400,
            width: 400,
            height,
            toJSON: () => undefined
        } as DOMRect;
    });

    const activeChat = { id: "g@g.us", isGroup: true };
    const msgs = new Map<string, Record<string, unknown>>([
        ["false_g@g.us_P1", { id: "false_g@g.us_P1" }],
        ["false_g@g.us_M1", { id: "false_g@g.us_M1", mentionedJidList: [mePn] }],
        ["false_g@g.us_P2", { id: "false_g@g.us_P2" }],
        ["false_g@g.us_M2", { id: "false_g@g.us_M2", mentionedJidList: [mePn] }],
        ["false_g@g.us_M3", { id: "false_g@g.us_M3", mentionedJidList: [mePn] }],
        ["false_g@g.us_P3", { id: "false_g@g.us_P3" }]
    ]);

    const h = domContext(betterChat);
    h.ctx.alias = name =>
        name === "chats"
            ? { ChatCollection: { getActive: () => activeChat } }
            : name === "messages"
              ? { MsgCollection: { get: (id: string) => msgs.get(id) } }
              : undefined;
    h.ctx.module = name => (name === "WAWebUserPrefsMeUser" ? { getMeUser: () => mePn } : undefined);

    h.start();
    cleanup.push(h.stop);

    const tightTop = document.getElementById("r-tight-top")!;
    expect(tightTop.style.getPropertyValue("--wf-row-top")).toBe("0px");
    expect(tightTop.style.getPropertyValue("--wf-row-bottom")).toBe("6px");

    const rxnRow = document.getElementById("r-rxn-bot")!;
    expect(rxnRow.style.getPropertyValue("--wf-row-top")).toBe("-6px");
    expect(rxnRow.style.getPropertyValue("--wf-row-bottom")).toBe("6px");

    const tightBot = document.getElementById("r-tight-bot")!;
    expect(tightBot.style.getPropertyValue("--wf-row-top")).toBe("-6px");
    expect(tightBot.style.getPropertyValue("--wf-row-bottom")).toBe("2px");

    h.stop();
    expect(tightTop.classList.contains("wf-better-row")).toBe(false);
    expect(tightTop.style.getPropertyValue("--wf-row-top")).toBe("");
    expect(tightTop.style.getPropertyValue("--wf-row-bottom")).toBe("");
});

it("better-chat never highlights own outgoing messages even when quoting or mentioning yourself", () => {
    const mePn = "me@c.us";
    const main = document.createElement("div");
    main.id = "main";
    main.innerHTML = `
        <div role="row" id="r-self-quote"><div data-id="3EB0SELFQUOTE"><span class="selectable-text">@Friend bujli?</span></div></div>
        <div role="row" id="r-peer-reply"><div data-id="3EB0PEERREPLY"><span class="selectable-text">reply to me</span></div></div>
    `;
    document.body.append(main);

    const selfQuoteModel = {
        id: { id: "3EB0SELFQUOTE", fromMe: true, _serialized: "true_g@g.us_3EB0SELFQUOTE" },
        quotedMsg: { fromMe: true },
        quotedParticipant: mePn,
        mentionedJidList: ["friend@c.us", mePn]
    };
    const peerReplyModel = {
        id: { id: "3EB0PEERREPLY", fromMe: false, _serialized: "false_g@g.us_3EB0PEERREPLY" },
        quotedMsg: { fromMe: true }
    };
    const activeChat = {
        id: "g@g.us",
        isGroup: true,
        msgs: { getModelsArray: () => [selfQuoteModel, peerReplyModel] }
    };

    const h = domContext(betterChat);
    h.ctx.alias = name =>
        name === "chats" ? { ChatCollection: { getActive: () => activeChat } } : undefined;
    h.ctx.module = name => (name === "WAWebUserPrefsMeUser" ? { getMeUser: () => mePn } : undefined);

    h.start();
    cleanup.push(h.stop);

    expect(document.getElementById("r-self-quote")!.classList.contains("wf-better-row")).toBe(false);
    expect(document.getElementById("r-peer-reply")!.classList.contains("wf-better-row")).toBe(true);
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

it("discord-presence reports waiting/degraded status and retries when Discord connects later", async () => {
    vi.useFakeTimers();
    const sent: Array<Record<string, unknown>> = [];
    let discordOnline = false;
    (window as unknown as Record<string, unknown>).__whatsforge_discord_presence = (raw: string) => {
        const parsed = JSON.parse(raw) as { reqId: number; [k: string]: unknown };
        sent.push(parsed);
        const resolve = (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.rpc.resolve")] as
            | ((id: number, res: Record<string, unknown>) => void)
            | undefined;
        queueMicrotask(() => {
            if (parsed.action === "set") {
                resolve?.(
                    parsed.reqId,
                    discordOnline
                        ? { ok: true, status: "ready" }
                        : { ok: false, status: "not-running", error: "Discord offline" }
                );
            } else {
                resolve?.(parsed.reqId, { ok: true, status: "cleared" });
            }
        });
    };

    const reports: Array<[string, string]> = [];
    const h = domContext(discordPresence, {});
    h.ctx.reportFeature = (name, state) => reports.push([name, state]);
    h.start();
    cleanup.push(h.stop);

    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.clientId).toBe("");
    expect(reports.at(-1)).toEqual(["Discord IPC", "waiting"]);

    // Turn Discord online -> 5s tick resends even with same payload because signature wasn't cached as sent!
    discordOnline = true;
    h.scan();
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toHaveLength(2);
    expect(reports.at(-1)).toEqual(["Discord IPC", "ready"]);
});

it("shared identity helper passes Wid objects from createWid into toLid/toPn and reads getMaybeMePnUser", async () => {
    const { currentUserJids, equivalentJids } = await import("../shared/identity");
    const widCalls: unknown[] = [];
    const fakeCtx = {
        alias: (name: string) => {
            if (name === "widFactory") {
                return { createWid: (s: string) => ({ _serialized: s, isWid: true }) };
            }
            if (name === "lidMigration") {
                return {
                    toLid: (w: unknown) => {
                        widCalls.push(w);
                        if (typeof w !== "object") throw new Error("expected Wid");
                        return { _serialized: "222@lid" };
                    },
                    toPn: (w: unknown) => {
                        widCalls.push(w);
                        if (typeof w !== "object") throw new Error("expected Wid");
                        return { _serialized: "15550001@c.us" };
                    }
                };
            }
            if (name === "meUser") {
                return {
                    getMaybeMePnUser: () => ({ _serialized: "15550001@c.us" }),
                    getMaybeMeLidUser: () => ({ _serialized: "222@lid" })
                };
            }
            return undefined;
        },
        module: () => undefined
    } as unknown as Parameters<typeof equivalentJids>[0];

    const eq = equivalentJids(fakeCtx, "15550001@c.us");
    expect(eq.has("15550001@c.us")).toBe(true);
    expect(eq.has("222@lid")).toBe(true);
    expect(widCalls.every(v => typeof v === "object" && (v as { isWid?: boolean }).isWid === true)).toBe(
        true
    );
    expect(currentUserJids(fakeCtx).has("222@lid")).toBe(true);
});

it("better-chat double-click edit tolerates throwing getIsSentByMe getters and active window selections", () => {
    const openModal = vi.fn();
    vi.spyOn(window, "getSelection").mockReturnValue({
        toString: () => "selected elsewhere"
    } as unknown as Selection);

    const main = document.createElement("div");
    main.id = "main";
    main.innerHTML = `<div role="row" id="r-throw-getter"><div data-id="3EB0OWNSAFE"><span class="selectable-text">hello</span></div></div>`;
    document.body.append(main);

    const activeChat = {
        id: "peer@c.us",
        msgs: {
            getModelsArray: () => [
                { id: { id: "3EB0OWNSAFE", fromMe: true, _serialized: "true_peer@c.us_3EB0OWNSAFE" } }
            ]
        }
    };

    const h = domContext(betterChat);
    h.ctx.alias = name =>
        name === "chats" ? { ChatCollection: { getActive: () => activeChat } } : undefined;
    h.ctx.module = name =>
        ({
            WAWebMsgGetters: {
                getIsSentByMe: () => {
                    throw new Error("Getter was called with undefined data.");
                }
            },
            WAWebMsgActionCapability: { canEnterEditingFlow: () => true },
            "WAWebMessageEditFlow.react": { default: () => ({ ok: true }) },
            WAWebModalManager: { ModalManager: { open: openModal } }
        })[name];

    h.start();
    cleanup.push(h.stop);

    document.getElementById("r-throw-getter")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(openModal).toHaveBeenCalledTimes(1);
});

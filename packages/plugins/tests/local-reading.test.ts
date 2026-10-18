// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import ghost from "../ghost-mode";
import { LocalReading, pendingMentionIds, pendingMessageIds } from "../ghost-mode/local-reading";
import { domContext } from "./dom-context";

const jid = "test@g.us";
const ids = (n: number, start = 0) => Array.from({ length: n }, (_, i) => `false_${jid}_M${start + i}`);
const cleanups: Array<() => void> = [];
afterEach(() => {
    for (const stop of cleanups.splice(0)) stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
    document.body.innerHTML = "";
});

describe("device-local reading counts", () => {
    it("does not credit arrivals before their models load, and preserves later reads across an in-flight receipt", () => {
        const reading = new LocalReading(localStorage, "through");
        const oldTail = ids(5, 15);
        reading.readThrough(jid, 20, oldTail, [], oldTail.at(-1)!);
        const sending = reading.snapshot(jid);
        reading.reconcile(jid, 23, oldTail);
        expect(reading.counts(jid, 23)).toEqual({ kind: "unseen", count: 3 });
        reading.readThrough(jid, 23, [...oldTail, ...ids(3, 20)], [], ids(1, 22)[0]!);
        reading.acknowledge(jid, sending);
        reading.reconcile(jid, 3, ids(3, 20));
        expect(reading.counts(jid, 3)).toEqual({ kind: "held", count: 3 });
        reading.save();
        expect(new LocalReading(localStorage, "through").counts(jid, 3)).toEqual({ kind: "held", count: 3 });
    });
    it("retries failed persistence of mentions captured outside the active conversation", () => {
        const setItem = vi
            .fn()
            .mockImplementationOnce(() => {
                throw Error("quota");
            })
            .mockImplementation(() => undefined);
        const reading = new LocalReading({ getItem: () => null, setItem }, "retry");
        reading.rememberMentions(jid, ids(1));
        expect(reading.save()).toBe(false);
        expect(reading.dirty).toBe(true);
        expect(reading.save()).toBe(true);
        expect(reading.dirty).toBe(false);
    });
    it("keeps confirmed mentions across unloaded history and restart, then retires phone reads", () => {
        const reading = new LocalReading(localStorage, "mentions");
        reading.observe(jid, ids(20));
        reading.rememberMentions(jid, [ids(1)[0]!]);
        reading.reconcile(jid, 23, ids(3, 20));
        reading.save();
        const restored = new LocalReading(localStorage, "mentions");
        expect(restored.mentions(jid)).toEqual(ids(1));
        expect(restored.counts(jid, 23)).toEqual({ kind: "unseen", count: 3 });
        restored.reconcile(jid, 3, ids(3, 20));
        expect(restored.mentions(jid)).toEqual([]);
    });
    it("uses native unread eligibility without counting outgoing messages or service records", () => {
        const messages = ids(6).map((id, i) => ({ id, eligible: i !== 3 && i !== 5 }));
        const chat = { unreadCount: 2, msgs: { getModelsArray: () => messages } };
        expect(pendingMessageIds(chat, message => message.eligible)).toEqual([
            messages[2]!.id,
            messages[4]!.id
        ]);
    });
    it("does not resurrect an old mention just because unrelated messages are unread", () => {
        const chat = {
            unreadCount: 2,
            unreadMentionsOfMe: [{ id: ids(1)[0] }],
            msgs: { getModelsArray: () => ids(2, 10).map(id => ({ id, type: "chat" })) }
        };
        expect(pendingMentionIds(chat)).toEqual([]);
    });
    it("shows 20 yellow, then 3 green, then 23 yellow without receipts", () => {
        const reading = new LocalReading();
        expect(reading.counts(jid, 20)).toEqual({ count: 20, kind: "unseen" });
        reading.observe(jid, ids(20));
        expect(reading.counts(jid, 20)).toEqual({ count: 20, kind: "held" });
        expect(reading.counts(jid, 23)).toEqual({ count: 3, kind: "unseen" });
        reading.observe(jid, ids(3, 20));
        expect(reading.counts(jid, 23)).toEqual({ count: 23, kind: "held" });
    });
    it("deduplicates observations, persists only metadata and retires remote receipts", () => {
        const reading = new LocalReading(localStorage, "synthetic");
        reading.observe(jid, ids(20), ids(20).at(-1));
        reading.observe(jid, ids(20));
        expect(reading.save()).toBe(true);
        const restored = new LocalReading(localStorage, "synthetic");
        expect(restored.anchor(jid)).toBe(ids(20).at(-1));
        expect(restored.counts(jid, 23).count).toBe(3);
        restored.reconcile(jid, 3, ids(3, 20));
        expect(restored.counts(jid, 3)).toEqual({ count: 3, kind: "unseen" });
        restored.observe(jid, ids(3, 20));
        restored.reconcile(jid, 0);
        expect(restored.counts(jid, 0).count).toBe(0);
    });
    it("does not clear newly observed messages when an earlier receipt completes", () => {
        const reading = new LocalReading();
        reading.observe(jid, ids(20));
        const sending = reading.snapshot(jid);
        reading.observe(jid, ids(3, 20));
        reading.acknowledge(jid, sending);
        expect(reading.counts(jid, 3)).toEqual({ count: 3, kind: "held" });
    });
    it("contains corrupt and unavailable local storage", () => {
        localStorage.setItem("bad", "{");
        const reading = new LocalReading(localStorage, "bad");
        expect(reading.counts(jid, 2).count).toBe(2);
        expect(
            new LocalReading(
                {
                    getItem: () => null,
                    setItem: () => {
                        throw Error("quota");
                    }
                },
                "full"
            ).save()
        ).toBe(false);
    });
});

function rect(top: number, height: number, left = 0, width = 400): DOMRect {
    return {
        x: left,
        y: top,
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
        toJSON() {
            return undefined;
        }
    };
}
function fixture(archived = false) {
    vi.useFakeTimers();
    document.body.innerHTML = `<div ${archived ? 'data-testid="archived-chats"' : 'id="pane-side"'}><div role="row" data-jid="${jid}"><span class="slot"><span data-testid="icon-unread-count">20</span><i class="mute"></i></span></div></div><div id="main"><div class="messages" style="overflow-y:auto"></div></div>`;
    const main = document.querySelector<HTMLElement>("#main")!;
    const scroller = document.querySelector<HTMLElement>(".messages")!;
    const row = document.querySelector<HTMLElement>("[role=row]")!;
    const badge = row.querySelector<HTMLElement>("[data-testid=icon-unread-count]")!;
    vi.spyOn(main, "getBoundingClientRect").mockReturnValue(rect(0, 600));
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(rect(0, 600));
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    Object.defineProperties(scroller, { clientHeight: { value: 600 }, scrollHeight: { value: 2000 } });
    vi.spyOn(badge, "getBoundingClientRect").mockReturnValue(rect(80, 20, 300, 24));
    vi.spyOn(badge.parentElement!, "getBoundingClientRect").mockReturnValue(rect(50, 50, 250, 80));
    const models = ids(20).map(id => ({ id, type: "chat", getMsgChunk: () => ({ synthetic: true }) }));
    const chat = { id: jid, unreadCount: 20, msgs: { getModelsArray: () => models } };
    const send = vi.fn(async () => {
        chat.unreadCount = 0;
    });
    const unread = {
        sendSeen: send,
        sendSeenDebounced: vi.fn(),
        markSeen: vi.fn(() => {
            chat.unreadCount = 0;
        })
    };
    const cmd = { openChatFromUnread: vi.fn(), openChatAt: vi.fn() };
    const openAt = cmd.openChatAt;
    const h = domContext(ghost, { manualReadReceipts: true, markOnSend: false });
    h.ctx.alias = name =>
        ({
            chats: { ChatCollection: { getActive: () => chat, get: () => chat } },
            messages: { MsgCollection: { get: (id: string) => models.find(msg => msg.id === id) } },
            meUser: { getMaybeMePnUser: () => "me@c.us" },
            unreadActions: unread,
            cmd: { Cmd: cmd },
            presenceActions: { markComposing: vi.fn(), markRecording: vi.fn() }
        })[name as "chats"];
    const render = (messageIds: string[], top = 20) => {
        scroller.innerHTML = "";
        for (const id of messageIds) {
            const bubble = document.createElement("div");
            bubble.dataset.id = id;
            bubble.innerHTML = '<div data-testid="msg-container"><span data-testid="msg-meta"></span></div>';
            vi.spyOn(bubble, "getBoundingClientRect").mockReturnValue(rect(top, 20));
            scroller.append(bubble);
            top += 22;
        }
    };
    h.start();
    cleanups.push(h.stop);
    return { h, render, models, chat, unread, send, row, cmd, openAt, scroller };
}

describe("Ghost reading and archive integration", () => {
    it("reads a group below its nonmodal pinned-message dialog, but pauses behind a covering dialog", () => {
        const f = fixture();
        f.render(ids(20));
        const pinned = document.createElement("div");
        pinned.setAttribute("role", "dialog");
        document.querySelector("#main")!.prepend(pinned);
        vi.spyOn(pinned, "getBoundingClientRect").mockReturnValue(rect(-49, 49));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.dataset.wfReadingKind).toBe("held");
        f.models.push(
            ...ids(3, 20).map(id => ({ id, type: "chat", getMsgChunk: () => ({ synthetic: true }) }))
        );
        f.chat.unreadCount = 23;
        f.render(ids(3, 20));
        vi.mocked(pinned.getBoundingClientRect).mockReturnValue(rect(20, 400));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.dataset.wfReadingKind).toBe("unseen");
        pinned.remove();
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.dataset.wfReadingKind).toBe("held");
        expect(f.row.querySelector(".wf-local-count")?.textContent).toBe("23");
        expect(f.send).not.toHaveBeenCalled();
    });
    it("marks skipped messages through the visible position and keeps the timestamp in sync", () => {
        const f = fixture();
        const time = document.createElement("span");
        time.dataset.testid = "cell-frame-primary-detail";
        time.innerHTML = `<span data-testid="chat-list-timestamp"><span class="native-green">7:15 pm</span></span>`;
        const nativeStyle = document.createElement("style");
        nativeStyle.textContent = ".native-green { color: #25d366; }";
        document.body.append(nativeStyle);
        const timeText = time.querySelector(".native-green")!;
        f.row.prepend(time);
        f.render(ids(1, 9));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.textContent).toBe("10");
        expect(f.row.dataset.wfReadingKind).toBe("unseen");
        expect(getComputedStyle(timeText).color).toBe("var(--wf-local-unseen,#25d366)");
        f.render(ids(1, 19));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.textContent).toBe("20");
        expect(f.row.dataset.wfReadingKind).toBe("held");
        expect(getComputedStyle(time).color).toBe("var(--wf-local-held,#f4c34e)");
        expect(getComputedStyle(timeText).color).toBe("var(--wf-local-held,#f4c34e)");
        f.unread.markSeen();
        f.h.scan();
        expect(f.row.dataset.wfReadingKind).toBeUndefined();
        expect(getComputedStyle(timeText).color).toBe("rgb(37, 211, 102)");
        expect(f.send).not.toHaveBeenCalled();
    });
    it("counts the unloaded older prefix when the current history tail is known", () => {
        const f = fixture();
        f.models.splice(0, 15);
        Object.assign(f.chat, { lastReceivedKey: ids(1, 19)[0] });
        f.render(ids(1, 19));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("held");
        expect(f.row.querySelector(".wf-local-count")?.textContent).toBe("20");
        f.h.stop();
        const saved = new LocalReading(localStorage, "whatsforge.local_reading.v1:me@c.us");
        expect(saved.counts(jid, 23)).toEqual({ kind: "unseen", count: 3 });
        expect(saved.counts(jid, 20)).toEqual({ kind: "held", count: 20 });
        saved.reconcile(jid, 3, ids(3, 20));
        expect(saved.counts(jid, 3)).toEqual({ kind: "unseen", count: 3 });
    });
    it("does not mistake a historical chunk for the latest unread tail", () => {
        const f = fixture();
        f.models.splice(5);
        Object.assign(f.chat, { lastReceivedKey: ids(1, 19)[0] });
        f.render(ids(1, 4));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("unseen");
        expect(Number(f.row.querySelector(".wf-local-count")?.textContent)).toBeGreaterThanOrEqual(15);
    });
    it("reaches the unread tail through a non-counted call row and never rewinds the count", () => {
        const f = fixture();
        const call = { id: `true_${jid}_CALL`, type: "call_log", getMsgChunk: () => ({ synthetic: true }) };
        f.models.push(call);
        Object.assign(f.chat, { lastReceivedKey: call.id });
        const alias = f.h.ctx.alias;
        f.h.ctx.alias = name =>
            name === "msgGetters"
                ? { getIsUnreadType: (msg: { type: string }) => msg.type === "chat" }
                : alias(name);
        f.render([call.id]);
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("held");
        f.render(ids(1, 2));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.textContent).toBe("20");
        expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("held");
        expect(f.send).not.toHaveBeenCalled();
    });
    it("observes the short DOM message IDs used by Desktop and saves full model keys", () => {
        const f = fixture();
        f.render(ids(20).map(id => id.split("_")[2]!));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("held");
        expect(f.row.querySelector(".wf-local-count")?.textContent).toBe("20");
        f.h.stop();
        const saved = JSON.parse(localStorage.getItem("whatsforge.local_reading.v1:me@c.us")!);
        expect(saved.chats[0][1].anchor).toBe(ids(20).at(-1));
        expect(f.send).not.toHaveBeenCalled();
    });
    it("uses the native history context to resume when the saved message was unloaded", () => {
        const saved = new LocalReading(localStorage, "whatsforge.local_reading.v1:me@c.us");
        const anchor = ids(1, 50)[0]!;
        saved.observe(jid, [anchor], anchor);
        saved.save();
        const f = fixture();
        const key = { toString: () => anchor };
        const context = { collection: {}, key };
        const search = { getSearchContext: vi.fn(() => context) };
        const alias = f.h.ctx.alias;
        f.h.ctx.alias = name =>
            name === "chatSearch"
                ? search
                : name === "msgKey"
                  ? { default: { fromString: () => key } }
                  : alias(name);
        f.h.scan();
        (f.cmd.openChatFromUnread as any)({ chat: f.chat });
        expect(search.getSearchContext).toHaveBeenCalledWith({ chat: f.chat, msgKey: key });
        expect(f.openAt).toHaveBeenCalledWith(
            expect.objectContaining({
                msgContext: expect.objectContaining({
                    collection: context.collection,
                    key,
                    highlightMsg: false
                })
            })
        );
        expect(f.send).not.toHaveBeenCalled();
    });
    it("waits for native navigation before restoring the saved viewport offset", async () => {
        const saved = new LocalReading(localStorage, "whatsforge.local_reading.v1:me@c.us");
        saved.observe(jid, ids(20), ids(1, 19)[0], 240);
        saved.save();
        const f = fixture();
        f.h.scan();
        let finish!: (value: boolean) => void;
        f.openAt.mockImplementation(
            () =>
                new Promise<boolean>(resolve => {
                    finish = resolve;
                })
        );
        f.render(ids(1, 19), 400);
        const navigation = (f.cmd.openChatFromUnread as any)({ chat: f.chat });
        f.h.scan();
        expect(f.scroller.scrollTop).toBe(0);
        // The host scrolls after loading history; our alignment must happen afterwards.
        f.scroller.scrollTop = 100;
        finish(true);
        await navigation;
        f.h.scan();
        expect(f.scroller.scrollTop).toBe(260);
        expect(f.send).not.toHaveBeenCalled();
    });
    it("preserves explicit mention navigation while a previous resume is still loading", async () => {
        const saved = new LocalReading(localStorage, "whatsforge.local_reading.v1:me@c.us");
        saved.observe(jid, ids(20), ids(1, 19)[0], 240);
        saved.save();
        const f = fixture();
        f.h.scan();
        let finish!: (value: boolean) => void;
        f.openAt.mockImplementationOnce(
            () =>
                new Promise<boolean>(resolve => {
                    finish = resolve;
                })
        );
        const navigation = (f.cmd.openChatFromUnread as any)({ chat: f.chat });
        (f.cmd.openChatAt as any)({
            chat: f.chat,
            msgContext: { msg: f.models[0], highlightMentionMsg: true }
        });
        f.render(ids(20));
        f.scroller.scrollTop = 80;
        finish(true);
        await navigation;
        f.h.scan();
        expect(f.scroller.scrollTop).toBe(80);
    });
    it("lets phone read-status sync retire held counts without emitting Desktop receipts", () => {
        const f = fixture();
        f.render(ids(20));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("held");
        f.unread.markSeen();
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")).toBeNull();
        expect(f.send).not.toHaveBeenCalled();
    });
    it("preserves a locally read mention in the list after the native viewport clears its icon", () => {
        const f = fixture();
        Object.assign(f.chat, { unreadMentionsOfMe: [{ id: ids(1)[0] }], hasUnreadMention: false });
        f.render(ids(20));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        const mention = f.row.querySelector<HTMLElement>(".wf-local-mention");
        expect(mention?.textContent).toBe("@");
        expect(mention?.dataset.kind).toBe("held");
        f.chat.unreadCount = 0;
        f.h.scan();
        expect(f.row.querySelector(".wf-local-mention")).toBeNull();
        expect(f.send).not.toHaveBeenCalled();
    });
    it.each(["settings panel", "hidden conversation"])(
        "pauses local reading behind a %s and restarts the visible dwell",
        surface => {
            const f = fixture();
            f.render(ids(20));
            f.h.scan();
            vi.advanceTimersByTime(500);
            const main = document.querySelector<HTMLElement>("#main")!;
            const panel = document.createElement("div");
            panel.id = "whatsforge-panel-mount";
            vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(rect(0, 600));
            if (surface === "settings panel") document.body.append(panel);
            else main.style.visibility = "hidden";
            f.h.scan();
            vi.advanceTimersByTime(1000);
            f.h.scan();
            expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("unseen");
            panel.remove();
            main.style.removeProperty("visibility");
            f.h.scan();
            vi.advanceTimersByTime(500);
            f.h.scan();
            expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("unseen");
            vi.advanceTimersByTime(300);
            f.h.scan();
            expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("held");
            expect(f.send).not.toHaveBeenCalled();
        }
    );
    it("continues local reading when an unrelated dialog is hidden", () => {
        const f = fixture();
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        dialog.hidden = true;
        document.body.append(dialog);
        f.render(ids(20));
        f.h.scan();
        vi.advanceTimersByTime(800);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("held");
        expect(f.send).not.toHaveBeenCalled();
    });
    it("keeps the tick inside its unread slot at 200% CSS scale", () => {
        const f = fixture();
        const badge = f.row.querySelector<HTMLElement>("[data-testid=icon-unread-count]")!;
        const host = badge.parentElement!;
        Object.defineProperties(host, { offsetWidth: { value: 80 }, offsetHeight: { value: 50 } });
        vi.mocked(host.getBoundingClientRect).mockReturnValue(rect(100, 100, 500, 160));
        vi.mocked(badge.getBoundingClientRect).mockReturnValue(rect(160, 40, 600, 48));
        f.h.scan();
        const button = f.row.querySelector<HTMLElement>(".wf-mark-read-row-btn")!;
        expect(button.style.left).toBe("50px");
        expect(button.style.top).toBe("30px");
        expect(button.style.width).toBe("24px");
        expect(button.style.height).toBe("20px");
        expect(button.querySelector("svg")?.getAttribute("fill")).toBe("none");
    });
    it.each([false, true])(
        "uses the real unread slot, preserves neighbours, and sends only on click (archive=%s)",
        async archived => {
            const f = fixture(archived);
            const button = f.row.querySelector<HTMLButtonElement>(".wf-mark-read-row-btn")!;
            expect(button).not.toBeNull();
            expect(button.style.left).toBe("50px");
            expect(button.style.top).toBe("30px");
            expect(button.parentElement?.style.minWidth).toBe("");
            expect(f.row.querySelector(".mute")).not.toBeNull();
            f.render(ids(20));
            f.h.scan();
            expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("unseen");
            vi.advanceTimersByTime(800);
            f.h.scan();
            expect(f.row.querySelector(".wf-local-count")?.textContent).toBe("20");
            expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("held");
            await (f.unread.sendSeen as any)({ chat: f.chat });
            expect(f.send).not.toHaveBeenCalled();
            f.models.push(
                ...ids(3, 20).map(id => ({ id, type: "chat", getMsgChunk: () => ({ synthetic: true }) }))
            );
            f.chat.unreadCount = 23;
            f.h.scan();
            expect(f.row.querySelector(".wf-local-count")?.textContent).toBe("3");
            expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("unseen");
            f.render(ids(3, 20));
            f.h.scan();
            vi.advanceTimersByTime(800);
            f.h.scan();
            expect(f.row.querySelector(".wf-local-count")?.textContent).toBe("23");
            expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("held");
            (f.cmd.openChatFromUnread as any)({ chat: f.chat });
            expect(f.openAt).toHaveBeenCalledWith(
                expect.objectContaining({ msgContext: expect.objectContaining({ msg: f.models.at(-1) }) })
            );
            button.click();
            await Promise.resolve();
            await Promise.resolve();
            expect(f.send).toHaveBeenCalledTimes(1);
            f.h.stop();
            expect(f.row.querySelector(".wf-local-count, .wf-mark-read-row-btn")).toBeNull();
            expect(f.row.querySelector<HTMLElement>(".slot")?.style.position).toBe("");
        }
    );
    it("does not mark offscreen messages or messages in a background window locally read", () => {
        const f = fixture();
        f.render(ids(20), 800);
        f.h.scan();
        vi.advanceTimersByTime(1000);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("unseen");
        f.render(ids(20));
        vi.mocked(document.hasFocus).mockReturnValue(false);
        f.h.scan();
        vi.advanceTimersByTime(1000);
        f.h.scan();
        expect(f.row.querySelector(".wf-local-count")?.getAttribute("data-kind")).toBe("unseen");
    });
});

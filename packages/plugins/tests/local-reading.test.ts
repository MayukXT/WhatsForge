// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import ghost from "../ghost-mode";
import { LocalReading } from "../ghost-mode/local-reading";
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
    const unread = { sendSeen: send, sendSeenDebounced: vi.fn() };
    const cmd = { openChatFromUnread: vi.fn(), openChatAt: vi.fn() };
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
            bubble.className = "message-in";
            bubble.dataset.id = id;
            vi.spyOn(bubble, "getBoundingClientRect").mockReturnValue(rect(top, 20));
            scroller.append(bubble);
            top += 22;
        }
    };
    h.start();
    cleanups.push(h.stop);
    return { h, render, models, chat, unread, send, row, cmd, scroller };
}

describe("Ghost reading and archive integration", () => {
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
            expect(f.cmd.openChatAt).toHaveBeenCalledWith(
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

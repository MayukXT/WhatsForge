// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import timestamps from "../detailed-timestamps";
import direct from "../direct-message";
import mentions from "../quick-mentions";
import scroll from "../scroll-lock";
import { domContext } from "./dom-context";

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const stop of cleanup.splice(0).reverse()) stop();
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it("formats local time, preserves invalid native values and refreshes recycled timestamp tooltips", () => {
    document.body.innerHTML =
        '<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span data-testid="msg-meta"><span title="native">Time</span></span></div></main>';
    const native = vi.fn(() => "native");
    const clock = { timestampStr: native, getSkew: () => 0 };
    const h = domContext(timestamps, { showMilliseconds: true });
    const at = new Date(2026, 9, 7, 17, 4, 22).getTime() / 1000;
    h.ctx.module = () => ({ Clock: clock });
    h.ctx.alias = () => ({
        MsgCollection: { get: (id: string) => ({ t: at + (id.endsWith("B") ? 86400 : 0) }) }
    });
    h.start();
    cleanup.push(h.stop);
    expect((clock.timestampStr as any)(at)).toBe("17:04:22.000");
    h.ctx.settings.clock = "12h";
    expect((clock.timestampStr as any)(at)).toBe("5:04:22.000 PM");
    expect((clock.timestampStr as any)(1e30)).toBe("native");
    expect((clock.timestampStr as any)(NaN)).toBe("native");
    const time = document.querySelector<HTMLElement>("[title]")!;
    time.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    const before = time.title;
    document.querySelector<HTMLElement>(".message-in")!.dataset.id = "false_person@c.us_B";
    time.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(time.title).not.toBe(before);
    h.stop();
    expect(time.title).toBe("native");
    expect(clock.timestampStr).toBe(native);
});

it("opens a resolved native chat model, rejects invalid input and cancels stale async navigation", async () => {
    document.body.innerHTML = '<div id="side"><header><div role="toolbar"></div></header></div>';
    const chat = { id: "919876543210@c.us" };
    const open = vi.fn();
    const find = vi.fn(async () => ({ chat }));
    const h = domContext(direct, { defaultCountryCode: "+91" });
    h.ctx.alias = () => ({ Cmd: { openChatAt: open } });
    h.ctx.module = name =>
        name === "WAWebWidFactory"
            ? { createWid: (id: string) => ({ id }) }
            : name === "WAWebFindChatAction"
              ? { findOrCreateLatestChat: find }
              : undefined;
    h.start();
    cleanup.push(h.stop);
    h.scan();
    document.querySelector<HTMLButtonElement>(".wf-direct-msg-btn")!.click();
    const input = document.querySelector<HTMLInputElement>("#wf-phone-input")!;
    const form = document.querySelector("form")!;
    input.value = "wrong";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(find).not.toHaveBeenCalled();
    input.value = "+91 98765 43210";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(open).toHaveBeenCalledWith({ chat, msgContext: null, chatEntryPoint: "NewChat" });
    document.querySelector<HTMLButtonElement>(".wf-direct-msg-btn")!.click();
    document.querySelector<HTMLInputElement>("#wf-phone-input")!.value = "+91 98765 43210";
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    document.querySelector<HTMLButtonElement>(".wf-direct-cancel")!.click();
    await Promise.resolve();
    expect(open).toHaveBeenCalledTimes(1);
});

it("preserves mention drafts, chooses exact JID with duplicate names and pauses during IME", async () => {
    vi.useFakeTimers();
    document.body.innerHTML =
        '<main id="main"><footer><div contenteditable="true" aria-controls="picker">draft </div></footer><div id="picker"><div role="option" data-jid="one@c.us">Alex</div><div role="option" data-jid="two@c.us">Alex</div></div></main>';
    let chat: any = {
        id: "group@g.us",
        groupMetadata: {
            participants: [
                { id: "one@c.us", contact: { name: "Alex" } },
                { id: "two@c.us", contact: { name: "Alex" } }
            ]
        }
    };
    const h = domContext(mentions);
    h.ctx.alias = name =>
        name === "chats"
            ? { ChatCollection: { getActive: () => chat } }
            : { ProfilePicThumbCollection: { get: () => ({ img: "blob:avatar" }) } };
    h.start();
    cleanup.push(h.stop);
    h.scan();
    const button = document.querySelector<HTMLButtonElement>('.wf-mention-chip[data-jid="two@c.us"]')!;
    expect(button.querySelector("img")?.getAttribute("src")).toBe("blob:avatar");
    const options = document.querySelectorAll<HTMLElement>("[role=option]");
    const first = vi.fn();
    const second = vi.fn();
    options[0]!.addEventListener("click", first);
    options[1]!.addEventListener("click", second);
    document.dispatchEvent(new CompositionEvent("compositionstart"));
    button.click();
    expect(document.querySelector("[contenteditable]")?.textContent).toBe("draft ");
    document.dispatchEvent(new CompositionEvent("compositionend"));
    button.click();
    await vi.advanceTimersByTimeAsync(90);
    expect(document.querySelector("[contenteditable]")?.textContent).toContain("draft @Alex");
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    button.click();
    chat = { id: "other@g.us" };
    await vi.advanceTimersByTimeAsync(90);
    expect(second).toHaveBeenCalledTimes(1);
});

it("holds a viewport-relative reading anchor through image resize without fighting the bottom or recycled rows", () => {
    document.body.innerHTML =
        '<main id="main"><div id="messages" style="overflow-y:auto"><div class="message-in" data-id="false_person@c.us_A"></div></div></main>';
    const scroller = document.querySelector<HTMLElement>("#messages")!;
    const bubble = scroller.firstElementChild as HTMLElement;
    Object.defineProperties(scroller, { scrollHeight: { value: 2000 }, clientHeight: { value: 500 } });
    scroller.scrollTop = 500;
    const box = (top: number) => ({
        top,
        bottom: top + 500,
        height: 500,
        width: 600,
        left: 0,
        right: 600,
        x: 0,
        y: top,
        toJSON() {
            return undefined;
        }
    });
    let messageTop = 150;
    vi.spyOn(scroller, "getBoundingClientRect").mockImplementation(() => box(100));
    vi.spyOn(bubble, "getBoundingClientRect").mockImplementation(() => box(messageTop));
    const h = domContext(scroll);
    h.start();
    cleanup.push(h.stop);
    scroller.dispatchEvent(new Event("scroll"));
    messageTop = 210;
    window.dispatchEvent(new Event("resize"));
    expect(scroller.scrollTop).toBe(560);
    bubble.dataset.id = "false_person@c.us_B";
    messageTop = 300;
    window.dispatchEvent(new Event("resize"));
    expect(scroller.scrollTop).toBe(560);
    scroller.scrollTop = 1500;
    scroller.dispatchEvent(new Event("scroll"));
    messageTop = 400;
    window.dispatchEvent(new Event("resize"));
    expect(scroller.scrollTop).toBe(1500);
});

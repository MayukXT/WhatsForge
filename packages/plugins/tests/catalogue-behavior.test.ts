// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import timestamps from "../detailed-timestamps";
import direct from "../direct-message";
import scroll from "../scroll-lock";
import { domContext } from "./dom-context";

// Inspect the React element contract without bundling another React instance.
vi.mock("@whatsforge/core", async importOriginal => ({
    ...(await importOriginal<Record<string, unknown>>()),
    h: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }),
    react: () => ({ Fragment: "native-fragment" }),
    component: () => "native-menu-bar-item"
}));

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const stop of cleanup.splice(0).reverse()) stop();
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
});

it("formats local time, preserves invalid native values and refreshes recycled timestamp tooltips", () => {
    document.body.innerHTML =
        '<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span data-testid="msg-meta"><span title="native">17:04</span></span></div></main>';
    const native = vi.fn(() => "17:04");
    const clock = { timestampStr: native, getSkew: () => 0 };
    const h = domContext(timestamps, { showMilliseconds: true });
    const at = new Date(2026, 9, 7, 17, 4, 22).getTime() / 1000;
    h.ctx.module = () => ({ Clock: clock });
    h.ctx.alias = () => ({
        MsgCollection: { get: (id: string) => ({ t: at + (id.endsWith("B") ? 86400 : 0) }) }
    });
    h.start();
    cleanup.push(h.stop);
    expect(document.querySelector("[title]")!.textContent).toBe("17:04:22.000");
    expect(clock.timestampStr).toBe(native);
    h.ctx.settings.clock = "12h";
    timestamps.settingsChanged?.(h.ctx);
    expect(document.querySelector("[title]")!.textContent).toBe("5:04:22.000 PM");
    expect((clock.timestampStr as any)(1e30)).toBe("17:04");
    expect((clock.timestampStr as any)(NaN)).toBe("17:04");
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
    const native = vi.fn(() => "native-new-chat");
    const anchor = { default: native as (...args: any[]) => any };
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
    h.ctx.onModule = (name, handler) => {
        expect(name).toBe("WAWebNewChatMenuBarItem.react");
        handler(anchor);
    };
    h.start();
    cleanup.push(h.stop);
    const tree = anchor.default({ disabled: false });
    expect(native).toHaveBeenCalledTimes(1);
    expect(tree.children[0]).toBe("native-new-chat");
    const action = tree.children[1];
    expect(action.type).toBe("native-menu-bar-item");
    expect(action.props.title).toBe("Chat with unsaved number");
    expect(anchor.default({ disabled: true }).children[1].props.disabled).toBe(true);
    expect(h.scans).toHaveLength(0);
    action.props.onClick();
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
    action.props.onClick();
    document.querySelector<HTMLInputElement>("#wf-phone-input")!.value = "+91 98765 43210";
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    document.querySelector<HTMLButtonElement>(".wf-direct-cancel")!.click();
    await Promise.resolve();
    expect(open).toHaveBeenCalledTimes(1);
    h.stop();
    expect(anchor.default).toBe(native);
    action.props.onClick();
    expect(document.querySelector(".wf-direct-backdrop")).toBeNull();
});

it("does not double defaultCountryCode when configured without a leading plus sign", async () => {
    const anchor = { default: () => "native-new-chat" };
    const open = vi.fn();
    const find = vi.fn(async () => ({ chat: { id: "919876543210@c.us" } }));
    const h = domContext(direct, { defaultCountryCode: "91" });
    h.ctx.alias = () => ({ Cmd: { openChatAt: open } });
    h.ctx.module = name =>
        name === "WAWebWidFactory"
            ? { createWid: (id: string) => ({ id }) }
            : name === "WAWebFindChatAction"
              ? { findOrCreateLatestChat: find }
              : undefined;
    h.ctx.onModule = (_name, handler) => handler(anchor);
    h.start();
    cleanup.push(h.stop);

    const tree = anchor.default();
    (
        tree as unknown as { children: [unknown, { props: { onClick: () => void } }] }
    ).children[1].props.onClick();
    const input = document.querySelector<HTMLInputElement>("#wf-phone-input")!;
    expect(input.value).toBe("+91 ");
    input.value = `${input.value}9876543210`;
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(find).toHaveBeenCalledWith({ id: "919876543210@c.us" }, "whatsforgeDirectMessage");
    expect(open).toHaveBeenCalledWith({
        chat: { id: "919876543210@c.us" },
        msgContext: null,
        chatEntryPoint: "NewChat"
    });
    h.stop();
});

it.each([1, 2])("holds a reading anchor through image resize and row recycling at %sx scale", scale => {
    document.body.innerHTML =
        '<main id="main"><div id="messages" style="overflow-y:auto"><div class="message-in" data-id="false_person@c.us_A"></div></div></main>';
    const scroller = document.querySelector<HTMLElement>("#messages")!;
    const bubble = scroller.firstElementChild as HTMLElement;
    Object.defineProperties(scroller, {
        scrollHeight: { value: 2000 },
        clientHeight: { value: 500 },
        offsetHeight: { value: 500 / scale }
    });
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
    expect(scroller.scrollTop).toBe(500 + 60 / scale);
    bubble.dataset.id = "false_person@c.us_B";
    messageTop = 300;
    window.dispatchEvent(new Event("resize"));
    expect(scroller.scrollTop).toBe(500 + 60 / scale);
    scroller.scrollTop = 1500;
    scroller.dispatchEvent(new Event("scroll"));
    messageTop = 400;
    window.dispatchEvent(new Event("resize"));
    expect(scroller.scrollTop).toBe(1500);
});

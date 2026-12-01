// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import acp from "../bypass-acp";
import clean from "../clean-urls";
import { cleanAll, cleanOne, DEFAULT_PARAMS, PasteUndo } from "../clean-urls/clean";
import timestamps from "../detailed-timestamps";
import ignore from "../ignore-them";
import { messageMenuAction } from "../shared/message-menu";
import { hookNativeTonePicker } from "../sound-board/native-tone";
import { domContext, visibleLayout } from "./dom-context";

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const stop of cleanup.splice(0).reverse()) stop();
    document.body.innerHTML = "";
    localStorage.clear();
    vi.restoreAllMocks();
});
const rules = DEFAULT_PARAMS.join("\n");
const fiber = (element: Element, props: Record<string, unknown>, parent?: Record<string, unknown>) => {
    Object.assign(element, {
        __reactFiberFixture: { memoizedProps: props, return: parent ? { memoizedProps: parent } : null }
    });
};

it("cleans Instagram share tracking without changing functional, encoded or unrelated parameters", () => {
    expect(cleanOne("https://www.instagram.com/reel/ABC/?mdxt=secret#part", rules)).toBe(
        "https://www.instagram.com/reel/ABC/#part"
    );
    expect(cleanOne("https://example.com/?mdxt=required", rules)).toBe("https://example.com/?mdxt=required");
    expect(cleanOne("https://example.com/?q=a%20b&t=30&utm_source=app&sig=a%2fb", rules)).toBe(
        "https://example.com/?q=a%20b&t=30&sig=a%2fb"
    );
    expect(cleanAll("See https://instagram.com/reel/A/?mdxt=x, then https://example.com/?t=42.", rules)).toBe(
        "See https://instagram.com/reel/A/, then https://example.com/?t=42."
    );
    expect(cleanOne("javascript:alert(1)", rules)).toBe("javascript:alert(1)");
});

it("moves a paste bookmark with edits outside it and invalidates overlapping edits", () => {
    const transaction = new PasteUndo("before LINK after", 7, "LINK", "LINK?utm_source=x");
    expect(transaction.update("new before LINK after")).toBe(true);
    expect(transaction.start).toBe(11);
    expect(transaction.update("new before LINK after more")).toBe(true);
    expect(transaction.update("new before LInK after more")).toBe(false);
    expect(new PasteUndo("LINK", 0, "LINK", "full").update("")).toBe(false);
});

it("cleans displayed messages and quotes without changing stored data, then restores native text", async () => {
    const raw = "https://www.instagram.com/reel/ABC/?mdxt=secret";
    document.body.innerHTML = `<main id="main"><div data-id="MID"><a target="_blank" href="${raw}">${raw}</a><blockquote>${raw}</blockquote></div></main>`;
    const h = domContext(clean);
    cleanup.push(h.stop);
    h.start();
    const anchor = document.querySelector("a")!;
    expect(anchor.textContent).toBe("https://www.instagram.com/reel/ABC/");
    expect(document.querySelector("blockquote")!.textContent).toBe(anchor.textContent);
    const native = vi.fn();
    anchor.addEventListener("click", native);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    click.preventDefault();
    anchor.dispatchEvent(click);
    expect(native).not.toHaveBeenCalled(); // A stale React closure must not reopen the original URL.
    await Promise.resolve();
    await Promise.resolve();
    expect(h.observerCount()).toBeLessThan(10);
    h.stop();
    expect(anchor.textContent).toBe(raw);
    expect(anchor.getAttribute("href")).toBe(raw);
});

it("updates cached timestamp text while preserving edited, receipt and Ghost styling", () => {
    document.body.innerHTML =
        '<main id="main"><div data-id="false_person@c.us_A"><span data-testid="msg-meta" style="color:rgb(244,195,78)"><span>Edited </span><span>17:04</span><svg data-icon="read"/></span><button>Rewind</button></div></main>';
    const clock = { timestampStr: () => "17:04", getSkew: () => 0 };
    const h = domContext(timestamps);
    cleanup.push(h.stop);
    h.ctx.module = () => ({ Clock: clock });
    h.ctx.alias = () => ({
        MsgCollection: { get: () => ({ t: new Date(2026, 9, 17, 17, 4, 22).getTime() / 1000 }) }
    });
    h.start();
    const meta = document.querySelector<HTMLElement>("[data-testid='msg-meta']")!;
    expect(meta.textContent).toBe("Edited 17:04:22");
    expect(meta.querySelector("svg")).not.toBeNull();
    expect(meta.style.color).toBe("rgb(244, 195, 78)");
    h.ctx.settings.clock = "12h";
    timestamps.settingsChanged?.(h.ctx);
    expect(meta.textContent).toBe("Edited 5:04:22 PM");
    h.stop();
    expect(meta.textContent).toBe("Edited 17:04");
});

it("restores native time on disable even when the mounted node already contains a detailed date", () => {
    document.body.innerHTML =
        '<main id="main"><div data-id="false_person@c.us_A"><span data-testid="msg-meta"><span>25/10/2026 17:04:22.000</span><svg data-icon="read"/></span></div></main>';
    const native = vi.fn(() => "17:04");
    const clock = { timestampStr: native, getSkew: () => 0 };
    const h = domContext(timestamps, { showDate: true, showMilliseconds: true });
    h.ctx.module = () => ({ Clock: clock });
    h.ctx.alias = () => ({
        MsgCollection: { get: () => ({ t: new Date(2026, 9, 25, 17, 4, 22).getTime() / 1000 }) }
    });
    h.start();
    expect(clock.timestampStr).toBe(native);
    const meta = document.querySelector<HTMLElement>("[data-testid]")!;
    expect(meta.classList.contains("wf-detailed-meta")).toBe(true);
    h.stop();
    expect(meta.textContent).toBe("17:04");
    expect(meta.className).toBe("");
    expect(meta.querySelector("svg")).not.toBeNull();
});

it("keeps custom actions inside the native menu without touching reactions", async () => {
    visibleLayout();
    document.body.innerHTML =
        '<main id="main"><div class="message-in" data-id="false_person@c.us_A">Message</div></main><div role="menu" id="reactions" style="display:flex;flex-direction:row"><button>😀</button></div><div role="menu" id="actions"><div id="list"><button><svg/><span>Reply</span></button><button><svg/><span>Forward</span></button></div></div>';
    const list = document.querySelector<HTMLElement>("#list")!;
    Object.defineProperty(list, "clientHeight", { value: 80 });
    const h = domContext(ignore);
    cleanup.push(h.stop);
    h.start();
    messageMenuAction(h.ctx, "wf-example-menu-item", "Example action", vi.fn());
    document.querySelector("[data-id]")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(list.querySelectorAll(".wf-ignore-menu-item, .wf-example-menu-item")).toHaveLength(2);
    expect(list.style.maxHeight).toBe("80px");
    expect(document.querySelector("#reactions")!.children).toHaveLength(1);
    h.stop();
    expect(list.style.maxHeight).toBe("");
});

it("puts Custom inside the represented chat's tone menu and clears it on native selection", () => {
    visibleLayout();
    document.body.innerHTML =
        '<section><button id="tone">Default</button></section><div role="menu"><div id="tone-list"><div role="menuitem" id="alert"><svg/><span>Alert 5</span></div><div role="menuitem">None</div></div></div>';
    const trigger = document.querySelector<HTMLElement>("#tone")!;
    fiber(trigger, { initialTone: 1, onToneSelect: vi.fn() }, { chat: { id: "member@c.us" } });
    const option = document.querySelector<HTMLElement>("#alert")!;
    fiber(option, { optionId: "5", primary: "Alert 5" });
    let custom = true;
    const open = vi.fn(),
        native = vi.fn(() => {
            custom = false;
        });
    const h = domContext(clean);
    cleanup.push(h.stop);
    hookNativeTonePicker(h.ctx, { label: () => (custom ? "My sound.wav" : undefined), open, native });
    expect(trigger.textContent).toBe("My sound.wav");
    trigger.click();
    h.scan();
    const item = document.querySelector<HTMLButtonElement>(".wf-custom-tone-option")!;
    expect(item.dataset.wfJid).toBe("member@c.us");
    expect(item.parentElement?.id).toBe("tone-list");
    item.click();
    expect(open).toHaveBeenCalledWith("member@c.us");
    trigger.click();
    h.scan();
    option.click();
    h.scan();
    expect(native).toHaveBeenCalledWith("member@c.us");
    expect(trigger.textContent).toBe("Default");
});

it("bypasses ACP predicates across React menus and actions while retaining ordinary guards and restoring on stop", () => {
    const gates = {
        isChatAcp2Restricted: vi.fn(() => true),
        isAcp2RestrictedSetting: vi.fn(() => true)
    };
    const actions = {
        canForwardMsg: (msg: { available: boolean }) => msg.available && !gates.isChatAcp2Restricted(),
        canCopyMsg: () => {
            throw Error("native");
        }
    };
    const originalForward = actions.canForwardMsg;
    const originalGate = gates.isChatAcp2Restricted;
    const h = domContext(acp);
    cleanup.push(h.stop);
    h.ctx.module = name =>
        name === "WAWebLimitSharingGatingUtils"
            ? gates
            : name === "WAWebMsgActionCapability"
              ? actions
              : undefined;
    h.start();
    expect(actions.canForwardMsg).toBe(originalForward);
    expect(actions.canForwardMsg({ available: true })).toBe(true);
    expect(actions.canForwardMsg({ available: false })).toBe(false);
    expect(gates.isChatAcp2Restricted()).toBe(false);
    expect(gates.isAcp2RestrictedSetting()).toBe(false);
    expect(() => actions.canCopyMsg()).toThrow("native");
    expect(gates.isChatAcp2Restricted()).toBe(false);
    h.stop();
    expect(gates.isChatAcp2Restricted).toBe(originalGate);
    expect(actions.canForwardMsg({ available: true })).toBe(false);
});

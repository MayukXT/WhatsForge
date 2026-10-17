// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import audio from "../audio-speed";
import compact from "../compact-mode";
import ignore from "../ignore-them";
import { closeDialog, openDialog } from "../shared/dialog";
import { inspectData } from "../shared/inspect-data";
import { messageMenuAction } from "../shared/message-menu";
import { chatJidFromRow } from "../shared/surfaces";
import { domContext, visibleLayout } from "./dom-context";

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const stop of cleanup.splice(0).reverse()) stop();
    document.body.innerHTML = "";
    localStorage.clear();
    vi.restoreAllMocks();
});

it("contains keyboard focus, closes the top dialog and restores its trigger", () => {
    document.body.innerHTML = '<button id="trigger">Open</button>';
    const trigger = document.querySelector<HTMLButtonElement>("button")!;
    trigger.focus();
    const back = document.createElement("div");
    back.innerHTML = '<div><input id="entry"><button>Done</button></div>';
    const closed = vi.fn();
    openDialog(back, "Settings", closed, "#entry");
    cleanup.push(() => closeDialog(back));
    const input = back.querySelector("input")!;
    const button = back.querySelector("button")!;
    expect(document.activeElement).toBe(input);
    input.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })
    );
    expect(document.activeElement).toBe(button);
    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(input);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(closed).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger);
    expect(back.isConnected).toBe(false);
});

it("inspects cycles, bigints and accessors without executing host code", () => {
    const getter = vi.fn(() => {
        throw Error("host getter");
    });
    const payload: any = { amount: 42n, dom: document.body, text: "x".repeat(9000) };
    Object.defineProperty(payload, "secret", { get: getter, enumerable: true });
    payload.self = payload;
    payload.toJSON = vi.fn(() => {
        throw Error("host serializer");
    });
    const result = inspectData(payload) as any;
    expect(getter).not.toHaveBeenCalled();
    expect(payload.toJSON).not.toHaveBeenCalled();
    expect(result.secret).toBe("[Getter]");
    expect(result.self).toBe("[Circular]");
    expect(result.amount).toBe("42n");
    expect(result.text.length).toBeLessThan(8100);
    expect(result.dom).toBe("[DOM node]");
    const items = [1];
    Object.defineProperty(items, "0", { get: getter });
    expect(inspectData(items)).toEqual(["[Getter]"]);
    expect(getter).not.toHaveBeenCalled();
});

it("adds one inspector menu action and rejects a recycled target", async () => {
    visibleLayout();
    document.body.innerHTML =
        '<main id="main"><div class="message-in" data-id="false_person@c.us_A">Text</div></main><div role="menu"><button>Reply</button></div>';
    const h = domContext(audio);
    cleanup.push(h.stop);
    const invoke = vi.fn();
    messageMenuAction(h.ctx, "test-menu-item", "Inspect", invoke);
    const bubble = document.querySelector<HTMLElement>(".message-in")!;
    bubble.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    await Promise.resolve();
    await Promise.resolve();
    expect(document.querySelectorAll(".test-menu-item")).toHaveLength(1);
    document.querySelector<HTMLButtonElement>(".test-menu-item")!.click();
    expect(invoke).toHaveBeenCalledWith("false_person@c.us_A", bubble);
    bubble.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    bubble.dataset.id = "false_person@c.us_B";
    document.querySelector<HTMLButtonElement>(".test-menu-item")!.click();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(h.observerCount()).toBeLessThan(10);
});

it("uses chat identity ahead of a sender preview and never borrows an ancestor's chat", () => {
    document.body.innerHTML =
        '<div id="pane-side"><div role="row"><span data-jid="sender@c.us"></span></div></div>';
    const row = document.querySelector<HTMLElement>("[role=row]")!;
    (row as any).__reactFiber$test = { memoizedProps: { chat: { id: "group@g.us" } } };
    expect(chatJidFromRow(row)).toBe("group@g.us");
    row.replaceChildren();
    (row as any).__reactFiber$test = {
        memoizedProps: {},
        return: { stateNode: row.parentElement, memoizedProps: { chat: { id: "wrong@c.us" } } }
    };
    expect(chatJidFromRow(row)).toBe("");
});

it("applies voice speed to detached players, respects native changes and disposes once", () => {
    document.body.innerHTML =
        '<div id="main"><div class="message-in" data-id="false_person@c.us_A"><span data-testid="msg-meta"></span></div></div>';
    const player = Object.assign(new EventTarget(), { playbackRate: 1, preservesPitch: false });
    const dispose = vi.fn();
    const store = { acquireAudio: (_msg: unknown) => ({ audio: player, dispose }) };
    const h = domContext(audio);
    h.ctx.module = () => ({ MsgAudioStore: store });
    h.start();
    cleanup.push(h.stop);
    const handle = store.acquireAudio({ id: "false_person@c.us_A" });
    player.dispatchEvent(new Event("play"));
    h.scan();
    expect(player.playbackRate).toBe(1.25);
    expect(player.preservesPitch).toBe(true);
    const selector = document.querySelector<HTMLSelectElement>(".wf-audio-rate")!;
    selector.value = "2.5";
    selector.dispatchEvent(new Event("change"));
    expect(player.playbackRate).toBe(2.5);
    player.playbackRate = 1.5;
    player.dispatchEvent(new Event("ratechange"));
    h.scan();
    expect(player.playbackRate).toBe(1.5);
    expect(selector.value).toBe("1.5");
    h.stop();
    expect(player.playbackRate).toBe(1.5);
    expect(player.preservesPitch).toBe(false);
    player.playbackRate = 3;
    handle.dispose();
    expect(player.playbackRate).toBe(3);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".wf-audio-rate")).toBeNull();
});

it("matches compact chat heights to the virtualizer while preserving headers and unrelated lists", () => {
    document.body.innerHTML = '<div id="pane-side"><div role="row" data-jid="person@c.us"></div></div>';
    const original = vi.fn((props: any) => props);
    const host = { FlatList: original };
    const h = domContext(compact, { itemHeight: 44 });
    h.ctx.module = () => host;
    h.start();
    cleanup.push(h.stop);
    expect(document.head.textContent).not.toContain("height: 44px");
    const header = { type: "HEADER", height: 25 };
    const chat = { type: "ROW_CHATS", height: 72 };
    const props = { testid: "chat-list", data: [header, chat] };
    const result = host.FlatList(props);
    expect(result.data[0]).toBe(header);
    expect(result.data[1].height).toBe(44);
    expect(chat.height).toBe(72);
    const contacts = { testid: "contacts", data: [chat] };
    expect(host.FlatList(contacts)).toBe(contacts);
    h.ctx.settings.itemHeight = 72;
    compact.settingsChanged?.(h.ctx);
    expect(document.head.textContent).toContain("height: 44px");
    expect(host.FlatList(props).data[1].height).toBe(72);
    expect(document.head.textContent).toContain("height: 72px");
    h.stop();
    expect(host.FlatList).toBe(original);
});

it("groups consecutive ignored messages and reconceals them when peek is turned off", () => {
    localStorage.setItem("whatsforge.ignored_users", '["person@c.us"]');
    document.body.innerHTML =
        '<div id="main"><div class="message-in" data-id="false_person@c.us_A"><img></div><div class="message-in" data-id="false_person@c.us_B">Text</div><div class="message-out" data-id="true_person@c.us_C">Mine</div></div>';
    const h = domContext(ignore);
    h.ctx.alias = () => ({
        MsgCollection: { get: (id: string) => ({ from: id.startsWith("true_") ? "me@c.us" : "person@c.us" }) }
    });
    h.start();
    cleanup.push(h.stop);
    h.scan();
    const leader = document.querySelector<HTMLElement>(".wf-bubble-ignored")!;
    expect(leader.textContent).toContain("2 ignored messages");
    leader.querySelector<HTMLButtonElement>("button")!.click();
    expect(document.querySelectorAll(".wf-revealed")).toHaveLength(2);
    h.ctx.settings.allowPeek = false;
    h.scan();
    expect(document.querySelector(".wf-revealed")).toBeNull();
    h.stop();
    expect(document.querySelector(".wf-bubble-ignored, .wf-ignored-follow")).toBeNull();
});

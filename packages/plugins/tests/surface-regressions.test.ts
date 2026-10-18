// @vitest-environment jsdom
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import anti from "../anti-revoke";
import ignore from "../ignore-them";
import media from "../media-vault";
import { appendNativeMenuItem, nativeActionMenu } from "../shared/native-menu";
import { targetJidFromInfoSurface } from "../shared/surfaces";
import sounds from "../sound-board";
import { domContext, visibleLayout } from "./dom-context";

const running: ReturnType<typeof domContext>[] = [];
function start(plugin: Parameters<typeof domContext>[0], options = {}) {
    const runtime = domContext(plugin, options);
    running.push(runtime);
    runtime.start();
    runtime.scan();
    return runtime;
}
beforeEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    visibleLayout();
});
afterEach(() => {
    for (const runtime of running.splice(0).reverse()) runtime.stop();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("surface and entity regressions", () => {
    it("places Ignore in the wrapped native action rail and toggles the represented contact", () => {
        document.body.innerHTML = `<div data-testid="chat-info-drawer" data-jid="member@c.us"><header><div><button>Close</button><button>Edit</button></div><h2>Contact info</h2></header><div role="tablist"><button role="tab">Profile</button><button role="tab">Chat</button></div><div id="action-rail"><div><button><svg><title>ic-call</title></svg>Voice</button></div><div><button><svg><title>ic-videocam</title></svg>Video</button></div><div><button><svg><title>ic-search</title></svg>Search</button></div></div></div>`;
        const runtime = start(ignore);
        const button = document.querySelector<HTMLButtonElement>("#action-rail .wf-rail-ignore-btn");
        expect(button?.tagName).toBe("BUTTON");
        expect(button?.dataset.wfJid).toBe("member@c.us");
        button!.click();
        expect(JSON.parse(localStorage.getItem("whatsforge.ignored_users")!)).toEqual(["member@c.us"]);
        expect(button?.getAttribute("aria-label")).toBe("Unignore user");
        runtime.stop();
        expect(document.querySelector(".wf-rail-ignore-btn")).toBeNull();
    });
    it("receives a message right-click before WhatsApp stops event propagation", async () => {
        document.body.innerHTML = `<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span class="selectable-text">Synthetic</span></div></main><div role="menu"><button>Reply</button></div>`;
        const bubble = document.querySelector<HTMLElement>(".message-in")!;
        bubble.addEventListener("contextmenu", event => event.stopPropagation());
        start(ignore);
        bubble.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
        await Promise.resolve();
        expect(document.querySelector(".wf-ignore-menu-item")?.textContent).toContain("Ignore user");
    });
    it("adds Ignore through the message dropdown as well as right-click", async () => {
        document.body.innerHTML = `<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span class="selectable-text">Synthetic</span><div data-testid="icon-down-context" data-js-context-icon="true" role="button"><svg><title>ic-expand-more</title></svg></div></div></main><div role="menu"><button>Reply</button></div>`;
        start(ignore);
        document
            .querySelector("[data-testid='icon-down-context']")!
            .dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
        expect(document.querySelectorAll(".wf-ignore-menu-item")).toHaveLength(1);
    });
    it("does not offer person-level Ignore for a group drawer", () => {
        document.body.innerHTML = `<div data-testid="chat-info-drawer" data-jid="group@g.us"><header>Group info</header><div><button>Call</button><button>Search</button></div></div>`;
        start(ignore);
        expect(document.querySelector(".wf-rail-ignore-btn")).toBeNull();
    });
    it("does not apply a stale Ignore menu item to a recycled message", async () => {
        document.body.innerHTML = `<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span class="selectable-text">Synthetic</span></div></main><div role="menu"><button>Reply</button></div>`;
        start(ignore);
        const bubble = document.querySelector<HTMLElement>(".message-in")!;
        bubble.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
        await Promise.resolve();
        const item = document.querySelector<HTMLElement>(".wf-ignore-menu-item")!;
        bubble.dataset.id = "false_other@c.us_B";
        item.click();
        expect(localStorage.getItem("whatsforge.ignored_users")).toBeNull();
    });
    it("never adds a detached Ignore popup when the host has no action menu", async () => {
        vi.useFakeTimers();
        try {
            document.body.innerHTML = `<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span class="selectable-text">Synthetic</span></div></main>`;
            start(ignore);
            document
                .querySelector(".message-in")!
                .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 400, clientY: 300 }));
            vi.advanceTimersByTime(300);
            await Promise.resolve();
            expect(document.querySelector(".wf-ignore-context-menu, .wf-ignore-menu-item")).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });
    it("adds one Ignore row inside the vertical menu body and leaves reactions clickable", async () => {
        document.body.innerHTML = `<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span class="selectable-text">Synthetic</span></div></main><div role="menu" id="action-menu"><div class="native-panel"><div id="native-items" style="display:flex;flex-direction:column"><button role="menuitem">Reply</button><button role="menuitem">Delete</button></div></div></div><div role="menu" id="reactions" style="display:flex;flex-direction:row"><button role="menuitem">Like</button><button role="menuitem">Heart</button></div>`;
        start(ignore);
        document
            .querySelector(".message-in")!
            .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(document.querySelector("#native-items > .wf-ignore-menu-item")).not.toBeNull();
        expect(document.querySelectorAll(".wf-ignore-menu-item")).toHaveLength(1);
        expect(document.querySelector("#reactions .wf-ignore-menu-item")).toBeNull();
        const lastAction = document.querySelector<HTMLButtonElement>("#native-items > button:nth-child(2)")!;
        lastAction.focus();
        lastAction.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        expect(document.activeElement).toBe(document.querySelector(".wf-ignore-menu-item"));
        const react = vi.fn();
        const reaction = document.querySelector("#reactions button")!;
        reaction.addEventListener("click", react);
        reaction.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        expect(document.querySelector("#native-items > .wf-ignore-menu-item")).not.toBeNull();
        reaction.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(document.querySelector(".wf-ignore-menu-item")).toBeNull();
        expect(react).toHaveBeenCalledTimes(1);
        expect(localStorage.getItem("whatsforge.ignored_users")).toBeNull();
    });
    it("never contributes Ignore to a reaction-only menu", async () => {
        document.body.innerHTML = `<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span class="selectable-text">Synthetic</span></div></main><div role="menu" style="display:flex;flex-direction:row"><button role="menuitem">Like</button><button role="menuitem">Heart</button></div>`;
        start(ignore);
        document
            .querySelector(".message-in")!
            .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(document.querySelector(".wf-ignore-menu-item, .wf-ignore-context-menu")).toBeNull();
    });
    it("shares the menu's original height across contributions and restores it after the last cleanup", () => {
        document.body.innerHTML = `<div role="menu"><div id="items" style="max-height:600px;overflow-y:scroll"><button role="menuitem">Reply</button><button role="menuitem">Delete</button></div></div>`;
        const menu = nativeActionMenu()!;
        // clientHeight is unscaled: the native popover may still be animating.
        Object.defineProperty(menu.list, "clientHeight", {
            get: () => 400 + 40 * (menu.list.children.length - 2)
        });
        const first = appendNativeMenuItem(menu, document.createElement("button"));
        const second = appendNativeMenuItem(menu, document.createElement("button"));
        expect(menu.list.style.maxHeight).toBe("400px");
        expect(menu.list.style.overflowY).toBe("auto");
        first();
        first();
        expect(menu.list.style.maxHeight).toBe("400px");
        second();
        expect(menu.list.children).toHaveLength(2);
        expect(menu.list.style.maxHeight).toBe("600px");
        expect(menu.list.style.overflowY).toBe("scroll");
    });
    it("preserves a host sizing change made while a contributed menu row was open", () => {
        document.body.innerHTML = `<div role="menu"><button role="menuitem">Reply</button><button role="menuitem">Delete</button></div>`;
        const menu = nativeActionMenu()!;
        Object.defineProperty(menu.list, "clientHeight", { value: 80 });
        const remove = appendNativeMenuItem(menu, document.createElement("button"));
        menu.list.style.maxHeight = "60px";
        remove();
        expect(menu.list.style.maxHeight).toBe("60px");
        expect(menu.list.style.overflowY).toBe("");
    });
    it("copies the native contact tile shape without copying its action or accessible identity", () => {
        document.body.innerHTML = `<div data-testid="chat-info-drawer" data-jid="member@c.us"><div id="rail"><div class="tile-slot"><button class="native-tile" aria-label="Voice" aria-describedby="native-tip"><div class="tile-content"><div class="native-icon-surface"><svg><title>ic-call</title></svg></div><div class="native-label"><span>Voice</span></div></div></button></div><div><button><svg><title>ic-videocam</title></svg>Video</button></div></div></div>`;
        const call = vi.fn();
        document.querySelector(".native-tile")!.addEventListener("click", call);
        start(ignore);
        const button = document.querySelector<HTMLButtonElement>(".wf-rail-ignore-btn")!;
        expect(button.classList.contains("native-tile")).toBe(true);
        expect(button.querySelector(".native-icon-surface")).not.toBeNull();
        expect(button.querySelector(".native-label")?.textContent).toBe("Ignore");
        expect(button.getAttribute("aria-describedby")).toBeNull();
        button.click();
        expect(button.querySelector(".native-label")?.textContent).toBe("Unignore");
        expect(call).not.toHaveBeenCalled();
    });
    it("collapses inside the native bubble while preserving its avatar and unread separator", () => {
        localStorage.setItem("whatsforge.ignored_users", '["person@c.us"]');
        const message = (id: string) =>
            `<div data-id="false_person@c.us_${id}"><div data-testid="msg-container"><div class="avatar-wrapper"><div data-testid="group-chat-profile-picture"></div></div><div class="native-body"><span class="selectable-text">Synthetic</span></div></div></div>`;
        document.body.innerHTML = `<main id="main">${message("A")}<div role="separator">1 unread message</div>${message("B")}</main>`;
        const runtime = start(ignore);
        expect(document.querySelectorAll("[data-testid='msg-container'] > .wf-ignored-bar")).toHaveLength(2);
        expect(document.querySelector(".wf-ignored-follow")).toBeNull();
        expect(getComputedStyle(document.querySelector(".native-body")!).display).toBe("none");
        expect(getComputedStyle(document.querySelector(".avatar-wrapper")!).display).not.toBe("none");
        expect(getComputedStyle(document.querySelector("[role=separator]")!).display).not.toBe("none");
        document.querySelector<HTMLButtonElement>(".wf-ignored-reveal-btn")!.click();
        expect(getComputedStyle(document.querySelector(".native-body")!).display).not.toBe("none");
        runtime.stop();
        expect(
            document.querySelector(".wf-ignored-content, .wf-ignored-avatar, [data-wf-ignore-collapsed]")
        ).toBeNull();
    });
    it("shows Rewind for a native revoked model without the old icon attribute and explains missing capture", async () => {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        const body = `<div class="native-body"><div><svg><title>ic-block</title></svg><span>Deleted message</span><div style="float:right"><span data-testid="msg-meta">11:13 pm</span></div></div></div>`;
        document.body.innerHTML = `<main id="main"><div data-id="DELETED"><div data-testid="msg-container"><div data-testid="group-chat-profile-picture"></div>${body}</div></div></main>`;
        const model = { id: "false_group@g.us_DELETED_person@lid", type: "revoked" };
        const runtime = domContext(anti);
        const alias = runtime.ctx.alias;
        runtime.ctx.alias = name =>
            name === "chats"
                ? { ChatCollection: { getActive: () => ({ msgs: { getModelsArray: () => [model] } }) } }
                : alias(name);
        running.push(runtime);
        runtime.start();
        await vi.waitFor(() => expect(runtime.scans.length).toBeGreaterThan(0));
        runtime.scan();
        const badge = document.querySelector<HTMLButtonElement>(".wf-rewind-badge--deleted");
        expect(badge).not.toBeNull();
        expect(badge!.textContent).toBe("Rewind");
        expect(badge!.parentElement?.parentElement?.className).toBe("native-body");
        expect(document.querySelector("[data-testid='msg-meta']")!.textContent).toBe("11:13 pm");
        badge!.click();
        await vi.waitFor(() =>
            expect(document.querySelector(".wf-rewind-empty")?.textContent).toContain("No local capture")
        );
        expect(badge!.getAttribute("aria-expanded")).toBe("true");
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        expect(badge!.getAttribute("aria-expanded")).toBe("false");
        // React can replace the body while retaining the virtualized row marker.
        document.querySelector(".native-body")!.outerHTML = body;
        runtime.scan();
        runtime.scan();
        expect(document.querySelectorAll(".native-body > .wf-rewind-action")).toHaveLength(1);
        runtime.stop();
        expect(document.querySelector(".wf-rewind-action, .wf-rewind-badge")).toBeNull();
    });
    it("keeps a single disclosure before the entire revealed Ignore run across rescans", () => {
        localStorage.setItem("whatsforge.ignored_users", '["person@c.us"]');
        const message = (id: string) =>
            `<div data-id="false_person@c.us_${id}"><div data-testid="msg-container"><div class="avatar-wrapper"><div data-testid="group-chat-profile-picture"></div></div><div class="native-body"><span class="selectable-text">Synthetic ${id}</span></div></div></div>`;
        document.body.innerHTML = `<main id="main">${message("A")}${message("B")}</main>`;
        const runtime = start(ignore);
        const contents = [...document.querySelectorAll<HTMLElement>("[data-testid='msg-container']")];
        const bar = contents[0]!.querySelector<HTMLElement>(".wf-ignored-bar")!;
        const button = bar.querySelector<HTMLButtonElement>("button")!;
        expect(bar.textContent).toContain("2 ignored messages");
        expect(contents[0]!.firstElementChild).toBe(bar);
        button.click();
        expect(button.textContent).toBe("Hide");
        for (const content of contents) {
            expect(content.hasAttribute("data-wf-ignore-collapsed")).toBe(false);
            expect(getComputedStyle(content.querySelector(".native-body")!).display).not.toBe("none");
        }
        expect(getComputedStyle(contents[1]!.querySelector(".wf-ignored-bar")!).display).toBe("none");
        // A native rerender can insert content ahead of our disclosure.
        contents[0]!.prepend(contents[0]!.querySelector(".native-body")!);
        runtime.scan();
        runtime.scan();
        expect(contents[0]!.firstElementChild).toBe(bar);
        expect(button.getAttribute("aria-expanded")).toBe("true");
        button.click();
        for (const content of contents) expect(content.hasAttribute("data-wf-ignore-collapsed")).toBe(true);
        expect(button.textContent).toBe("Show");
    });
    it.each(["DELETED", "false_synthetic@g.us_DELETED_member@lid"])(
        "finds existing Rewind text through the original key when the DOM uses %s",
        async domId => {
            vi.stubGlobal("indexedDB", new IDBFactory());
            vi.stubGlobal("IDBKeyRange", IDBKeyRange);
            const original = "false_synthetic@g.us_ORIGINAL_member@lid";
            const model = {
                id: "false_synthetic@g.us_DELETED_member@lid",
                protocolMessageKey: { toString: () => original },
                type: "revoked"
            };
            const db = await new Promise<IDBDatabase>(resolve => {
                const request = indexedDB.open("whatsforge_anti_revoke_v1", 1);
                request.onupgradeneeded = () => {
                    const store = request.result.createObjectStore("messages", { keyPath: "id" });
                    store.createIndex("chatId", "chatId");
                    store.createIndex("updatedAt", "updatedAt");
                };
                request.onsuccess = () => resolve(request.result);
            });
            await new Promise<void>(resolve => {
                const tx = db.transaction("messages", "readwrite");
                tx.objectStore("messages").put({
                    id: original,
                    chatId: "synthetic@g.us",
                    sender: "member@lid",
                    originalText: "Saved before deletion",
                    currentText: "Saved before deletion",
                    isDeleted: false,
                    isEdited: false,
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                    revisions: [{ text: "Saved before deletion", timestamp: Date.now() }]
                });
                tx.oncomplete = () => resolve();
            });
            db.close();
            document.body.innerHTML = `<main id="main"><div data-id="${domId}"><div data-testid="msg-container"><div class="native-body"><span class="selectable-text">Deleted message</span><span data-testid="msg-meta">12:00</span></div></div></div></main>`;
            const runtime = domContext(anti, { autoRevealDeleted: true });
            runtime.ctx.alias = name =>
                name === "chats"
                    ? { ChatCollection: { getActive: () => ({ msgs: { getModelsArray: () => [model] } }) } }
                    : name === "messages"
                      ? { MsgCollection: { get: () => model } }
                      : undefined;
            running.push(runtime);
            runtime.start();
            await vi.waitFor(() => expect(runtime.scans.length).toBeGreaterThan(0));
            runtime.scan();
            document.querySelector<HTMLButtonElement>(".wf-rewind-badge")!.click();
            await vi.waitFor(() => {
                expect(document.querySelector(".wf-rewind-text")?.textContent).toBe("Saved before deletion");
                expect(document.querySelector(".wf-revealed-text")?.textContent).toBe(
                    "Saved before deletion"
                );
            });
            expect(document.querySelector(".wf-rewind-empty")).toBeNull();
        }
    );
    it("requires rendered View Once media and a viewer header, then removes stale controls", () => {
        document.body.innerHTML =
            '<div role="dialog"><span data-icon="view-once"></span><img src="blob:avatar"></div>';
        const runtime = start(media, { viewOnce: true });
        expect(document.querySelector(".wf-dl-btn--once")).toBeNull();
        document.body.innerHTML =
            '<div role="dialog"><header><span data-icon="view-once"></span><div role="toolbar"><button>Close</button></div></header><video src="blob:synthetic-video"></video></div>';
        runtime.scan();
        expect(document.querySelectorAll(".wf-dl-btn--once")).toHaveLength(1);
        document.querySelector("header span")!.remove();
        runtime.scan();
        expect(document.querySelector(".wf-dl-btn--once")).toBeNull();
    });
    it.each([
        `<div role="dialog"><div role="toolbar"><button>Reaction filter</button></div><img src="blob:avatar"></div>`,
        `<main id="main" style="position:absolute;width:100vw;height:100vh"><div role="toolbar"><button>React</button></div><img src="blob:message"></main>`
    ])("never places Status downloads in an unrelated surface", html => {
        document.body.innerHTML = html;
        start(media);
        expect(document.querySelector(".wf-dl-btn--status")).toBeNull();
    });

    it("keeps one action in a genuine Status viewer and removes it when the viewer closes", () => {
        document.body.innerHTML = `<div data-testid="status-v3-modal"><header><div role="toolbar"><button>Pause</button></div></header><img src="blob:status"></div>`;
        const runtime = start(media);
        runtime.scan();
        expect(document.querySelectorAll(".wf-dl-btn--status")).toHaveLength(1);
        document.querySelector("[data-testid='status-v3-modal']")?.removeAttribute("data-testid");
        runtime.scan();
        expect(document.querySelector(".wf-dl-btn--status")).toBeNull();
    });

    it("settles its own IgnoreThem context-menu mutations", async () => {
        document.body.innerHTML = `<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span class="selectable-text">Synthetic</span></div><div role="menu"><button>Reply</button></div></main>`;
        const runtime = start(ignore);
        document
            .querySelector(".message-in")
            ?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(document.querySelectorAll(".wf-ignore-menu-item")).toHaveLength(1);
        expect(runtime.observerCount()).toBeLessThan(10);
    });

    it("conceals the complete media content and revokes peek immediately", () => {
        localStorage.setItem("whatsforge.ignored_users", '["person@c.us"]');
        document.body.innerHTML = `<main id="main"><div class="message-in" data-id="false_person@c.us_A"><div id="content"><img src="blob:message"><span class="selectable-text">Caption</span></div></div></main>`;
        const runtime = start(ignore);
        const content = document.querySelector<HTMLElement>("#content")!;
        expect(getComputedStyle(content).display).toBe("none");
        document.querySelector<HTMLButtonElement>(".wf-ignored-reveal-btn")?.click();
        expect(getComputedStyle(content).display).not.toBe("none");
        runtime.ctx.settings.allowPeek = false;
        runtime.scan();
        expect(getComputedStyle(content).display).toBe("none");
        runtime.stop();
        expect(getComputedStyle(content).display).not.toBe("none");
    });

    it("never inherits reveal state when a message node is reused", () => {
        localStorage.setItem("whatsforge.ignored_users", '["person@c.us"]');
        document.body.innerHTML = `<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span class="selectable-text">A</span></div></main>`;
        const runtime = start(ignore);
        document.querySelector<HTMLButtonElement>(".wf-ignored-reveal-btn")?.click();
        const bubble = document.querySelector<HTMLElement>(".message-in")!;
        bubble.dataset.id = "false_person@c.us_B";
        runtime.scan();
        expect(bubble.classList.contains("wf-revealed")).toBe(false);
    });

    it("does not derive a drawer identity from unrelated descendant participants", () => {
        document.body.innerHTML = `<div data-testid="contact-info-drawer"><header>Unknown</header><div role="list"><div data-jid="other@c.us">Participant</div></div></div>`;
        expect(targetJidFromInfoSurface(document.body.firstElementChild as HTMLElement)).toBe("");
    });

    it("binds Sound Board to the drawer's member instead of the active group", () => {
        document.body.innerHTML = `<div data-testid="contact-info-drawer" data-jid="member@c.us"><header>Member</header><div role="list"><div role="button">Message</div></div></div>`;
        start(sounds);
        const action = document.querySelector<HTMLElement>(".wf-contact-sound-row");
        expect(action?.dataset.wfJid).toBe("member@c.us");
        expect(action?.tagName).toBe("BUTTON");
    });

    it("rebinds history when a deleted-message DOM node is reused", async () => {
        vi.stubGlobal("indexedDB", new IDBFactory());
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        const db = await new Promise<IDBDatabase>(resolve => {
            const request = indexedDB.open("whatsforge_anti_revoke_v1", 1);
            request.onupgradeneeded = () => {
                const store = request.result.createObjectStore("messages", { keyPath: "id" });
                store.createIndex("chatId", "chatId");
                store.createIndex("updatedAt", "updatedAt");
            };
            request.onsuccess = () => resolve(request.result);
        });
        await new Promise<void>(resolve => {
            const tx = db.transaction("messages", "readwrite");
            for (const letter of ["A", "B"])
                tx.objectStore("messages").put({
                    id: `false_person@c.us_${letter}`,
                    chatId: "person@c.us",
                    sender: "person@c.us",
                    originalText: `Synthetic ${letter}`,
                    currentText: `Synthetic ${letter}`,
                    isDeleted: true,
                    isEdited: false,
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                    revisions: [{ text: `Synthetic ${letter}`, timestamp: Date.now() }]
                });
            tx.oncomplete = () => resolve();
        });
        db.close();
        document.body.innerHTML = `<main id="main"><div class="message-in" data-id="false_person@c.us_A"><span data-icon="recalled-msg"></span><span class="selectable-text">This message was deleted</span><div data-testid="msg-meta"></div></div></main>`;
        const runtime = start(anti, { autoRevealDeleted: false });
        await vi.waitFor(() => expect(runtime.scans.length).toBeGreaterThan(0));
        runtime.scan();
        const bubble = document.querySelector<HTMLElement>(".message-in")!;
        bubble.dataset.id = "false_person@c.us_B";
        runtime.scan();
        document.querySelector<HTMLButtonElement>(".wf-rewind-badge")?.click();
        await vi.waitFor(() =>
            expect(document.querySelector(".wf-rewind-text")?.textContent).toBe("Synthetic B")
        );
    });
});

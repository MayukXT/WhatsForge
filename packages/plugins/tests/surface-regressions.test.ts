// @vitest-environment jsdom
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import anti from "../anti-revoke";
import wallpapers from "../custom-wallpapers";
import ignore from "../ignore-them";
import media from "../media-vault";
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

    it.each([wallpapers, sounds])("binds $id to the drawer's member instead of the active group", plugin => {
        document.body.innerHTML = `<div data-testid="contact-info-drawer" data-jid="member@c.us"><header>Member</header><div role="list"><div role="button">Message</div></div></div>`;
        start(plugin);
        const action = document.querySelector<HTMLElement>(
            ".wf-contact-wallpaper-row, .wf-contact-sound-row"
        );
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

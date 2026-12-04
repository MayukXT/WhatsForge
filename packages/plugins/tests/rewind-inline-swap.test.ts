// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import antiRevoke from "../anti-revoke";
import type { StoredMessageHistory } from "../anti-revoke/history";
import { createRamStore } from "../anti-revoke/store";
import { clearAllBubbleSwaps, closeCard, closeDrawer, hookBubbleDecorations } from "../anti-revoke/ui";
import { domContext } from "./dom-context";

const cleanup: Array<() => void> = [];

beforeEach(() => {
    vi.stubGlobal("URL", {
        createObjectURL: vi.fn(() => "blob:rewind-preview"),
        revokeObjectURL: vi.fn()
    });
});

afterEach(() => {
    closeCard();
    closeDrawer();
    clearAllBubbleSwaps();
    for (const stop of cleanup.splice(0).reverse()) stop();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    document.body.innerHTML = "";
});

function buildRevokedBubble(
    id: string,
    chatId = "peer@c.us"
): {
    bubble: HTMLElement;
    model: Record<string, unknown>;
} {
    const bubble = document.createElement("div");
    bubble.setAttribute("data-id", id);
    bubble.innerHTML = `
        <div data-testid="msg-container">
            <div class="native-body">
                <div><span class="selectable-text">This message was deleted</span></div>
            </div>
            <div data-testid="msg-meta">9:44 pm</div>
        </div>`;
    return {
        bubble,
        model: {
            id: { _serialized: id, remote: chatId },
            from: chatId,
            type: "revoked"
        }
    };
}

it("places deleted text inside multiple concurrent bubbles for screenshots and restores on Un-rewind", async () => {
    const h = domContext(antiRevoke);
    const { bubble: b1, model: m1 } = buildRevokedBubble("false_peer@c.us_MSG1");
    const { bubble: b2, model: m2 } = buildRevokedBubble("false_peer@c.us_MSG2");
    const models = new Map<string, Record<string, unknown>>([
        ["false_peer@c.us_MSG1", m1],
        ["false_peer@c.us_MSG2", m2]
    ]);
    const main = document.createElement("div");
    main.id = "main";
    main.append(b1, b2);
    document.body.append(main);

    const alias = h.ctx.alias;
    h.ctx.messageId = m => {
        const raw = (m as { id?: string | { _serialized?: string } }).id;
        return typeof raw === "string" ? raw : (raw?._serialized ?? "");
    };
    h.ctx.alias = name =>
        name === "chats"
            ? { ChatCollection: { getActive: () => ({ id: "peer@c.us", isGroup: false }) } }
            : name === "messages"
              ? { MsgCollection: { get: (id: string) => models.get(id) } }
              : alias(name);

    const ram = createRamStore(
        h.ctx,
        () => false,
        Promise.resolve(null),
        id => id
    );
    cleanup.push(() => ram.dispose());

    const seed = (
        id: string,
        revisions: Array<{ text: string; timestamp: number }>,
        hasAttachment = false
    ) => {
        const rec: StoredMessageHistory = {
            id,
            chatId: "peer@c.us",
            sender: "peer@c.us",
            originalText: revisions[0]!.text,
            currentText: revisions.at(-1)!.text,
            isDeleted: true,
            isEdited: revisions.length > 1,
            createdAt: revisions[0]!.timestamp,
            updatedAt: revisions.at(-1)!.timestamp,
            deletedAt: revisions.at(-1)!.timestamp + 1000,
            revisions,
            ...(hasAttachment
                ? {
                      attachment: {
                          kind: "image",
                          name: "photo.png",
                          size: 12,
                          mime: "image/png",
                          blob: new Blob(["PNG"], { type: "image/png" })
                      }
                  }
                : {})
        };
        ram.upsert(id, () => rec, "live");
    };

    seed("false_peer@c.us_MSG1", [{ text: "First secret line", timestamp: 1_700_000_000_000 }]);
    seed(
        "false_peer@c.us_MSG2",
        [
            { text: "Earlier draft", timestamp: 1_700_000_001_000 },
            { text: "Final deleted text", timestamp: 1_700_000_002_000 }
        ],
        true
    );

    const media = {
        captureFromMessage: () => undefined,
        getProgress: () => undefined,
        subscribeProgress: () => () => undefined,
        retryFromDescriptor: () => undefined,
        hydrateMissingBlobs: () => undefined
    };

    cleanup.push(h.stop);
    hookBubbleDecorations(h.ctx, () => null, ram, media);

    // Swap first bubble via popover upward-left arrow button.
    const badge1 = b1.querySelector<HTMLButtonElement>(".wf-rewind-badge")!;
    expect(badge1.textContent).toContain("Rewind");
    badge1.click();
    await vi.waitFor(() =>
        expect(document.querySelector<HTMLButtonElement>(".wf-rewind-place-btn")?.hidden).toBe(false)
    );
    document.querySelector<HTMLButtonElement>(".wf-rewind-place-btn")!.click();

    expect(b1.querySelector(".wf-swapped-text")?.textContent).toBe("First secret line");
    expect(b1.querySelector("[data-wf-swap-hidden]")?.classList.contains("wf-swap-hidden")).toBe(true);
    expect(b1.querySelector(".wf-rewind-badge")?.textContent).toContain("Un-rewind");

    // Simultaneously open version history drawer on second bubble and place Version 1!
    const badge2 = b2.querySelector<HTMLButtonElement>(".wf-rewind-badge")!;
    badge2.click();
    await vi.waitFor(() =>
        expect(
            document.querySelector<HTMLButtonElement>(".wf-rewind-full-btn")?.closest("footer")?.hidden
        ).toBe(false)
    );
    document.querySelector<HTMLButtonElement>(".wf-rewind-full-btn")!.click();
    const versionBtns = document.querySelectorAll<HTMLButtonElement>(".wf-version-place-btn");
    expect(versionBtns.length).toBe(2);
    versionBtns[0]!.click();

    // Both bubbles are now concurrently swapped inline for a single screenshot.
    expect(b1.querySelector(".wf-swapped-text")?.textContent).toBe("First secret line");
    expect(b2.querySelector(".wf-swapped-text")?.textContent).toBe("Earlier draft");
    expect(b2.querySelector(".wf-rewind-file")).not.toBeNull();
    expect(b2.querySelector(".wf-rewind-badge")?.textContent).toContain("Un-rewind");

    // Click Un-rewind on second bubble -> restores original deleted bubble & revokes object URL.
    b2.querySelector<HTMLButtonElement>(".wf-rewind-badge")!.click();
    expect(b2.querySelector(".wf-swapped-content")).toBeNull();
    expect(b2.querySelector("[data-wf-swap-hidden]")).toBeNull();
    expect(b2.querySelector(".wf-rewind-badge")?.textContent).toContain("Rewind");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:rewind-preview");

    // First bubble remains swapped until its own Un-rewind button is clicked.
    expect(b1.querySelector(".wf-swapped-text")?.textContent).toBe("First secret line");
});

it("swaps reply body instead of quoted preview text on quoted-reply bubbles and leaves quote intact", async () => {
    const h = domContext(antiRevoke);
    const bubble = document.createElement("div");
    bubble.setAttribute("data-id", "false_group@g.us_REPLY1_peer@lid");
    bubble.innerHTML = `
        <div data-testid="msg-container">
            <div>
                <div data-testid="quoted-message">
                    <div role="button" aria-label="Quoted message">
                        <div><span class="selectable-text">Quoted original message</span></div>
                    </div>
                </div>
                <div>
                    <div><span class="selectable-text">Current edited reply body</span></div>
                    <div data-testid="msg-meta"><span data-testid="msg-edited">Edited</span> 8:06 pm</div>
                </div>
            </div>
        </div>`;

    const main = document.createElement("div");
    main.id = "main";
    main.append(bubble);
    document.body.append(main);

    const model = {
        id: { _serialized: "false_group@g.us_REPLY1_peer@lid", remote: "group@g.us" },
        from: "group@g.us",
        type: "chat",
        body: "Current edited reply body",
        latestEditMsgKey: "EDIT1"
    };
    const alias = h.ctx.alias;
    h.ctx.messageId = m => {
        const raw = (m as { id?: string | { _serialized?: string } }).id;
        return typeof raw === "string" ? raw : (raw?._serialized ?? "");
    };
    h.ctx.alias = name =>
        name === "chats"
            ? { ChatCollection: { getActive: () => ({ id: "group@g.us", isGroup: true }) } }
            : name === "messages"
              ? {
                    MsgCollection: {
                        get: (id: string) => (id === "false_group@g.us_REPLY1_peer@lid" ? model : undefined)
                    }
                }
              : alias(name);

    const ram = createRamStore(
        h.ctx,
        () => false,
        Promise.resolve(null),
        id => id
    );
    cleanup.push(() => ram.dispose());
    ram.upsert(
        "false_group@g.us_REPLY1_peer@lid",
        () => ({
            id: "false_group@g.us_REPLY1_peer@lid",
            chatId: "group@g.us",
            sender: "peer@lid",
            originalText: "Initial reply draft",
            currentText: "Current edited reply body",
            isDeleted: false,
            isEdited: true,
            createdAt: 1_700_000_000_000,
            updatedAt: 1_700_000_005_000,
            revisions: [
                { text: "Initial reply draft", timestamp: 1_700_000_000_000 },
                { text: "Current edited reply body", timestamp: 1_700_000_005_000 }
            ]
        }),
        "live"
    );

    const media = {
        captureFromMessage: () => undefined,
        getProgress: () => undefined,
        subscribeProgress: () => () => undefined,
        retryFromDescriptor: () => undefined,
        hydrateMissingBlobs: () => undefined
    };
    cleanup.push(h.stop);
    hookBubbleDecorations(h.ctx, () => null, ram, media);

    bubble.querySelector<HTMLButtonElement>(".wf-rewind-badge")!.click();
    await vi.waitFor(() =>
        expect(document.querySelector<HTMLButtonElement>(".wf-rewind-place-btn")?.hidden).toBe(false)
    );
    document.querySelector<HTMLButtonElement>(".wf-rewind-place-btn")!.click();

    const quote = bubble.querySelector<HTMLElement>("[data-testid='quoted-message']")!;
    expect(quote.textContent).toContain("Quoted original message");
    expect(quote.querySelector(".wf-swapped-content")).toBeNull();
    expect(quote.closest("[data-wf-swap-hidden]")).toBeNull();
    expect(bubble.querySelector(".wf-swapped-text")?.textContent).toBe("Initial reply draft");
    expect(bubble.querySelector(".wf-rewind-badge")?.textContent).toContain("Un-rewind");

    // Un-rewind restores the reply body cleanly and removes the swap container.
    bubble.querySelector<HTMLButtonElement>(".wf-rewind-badge")!.click();
    expect(bubble.querySelector(".wf-swapped-content")).toBeNull();
    expect(quote.textContent).toContain("Quoted original message");
    expect(bubble.textContent).toContain("Current edited reply body");
});

it("sets isNewsletter accurately for channel media descriptors and resets swapped DOM across recycled bubble keys", async () => {
    const { mediaDescriptorOf } = await import("../anti-revoke/history");
    const desc = mediaDescriptorOf({
        id: "false_12345@newsletter_3EB0CHAN1",
        type: "image",
        filehash: "chanhash",
        directPath: "/v/chan",
        mimetype: "image/jpeg"
    });
    expect(desc?.isNewsletter).toBe(true);

    // Verify swapped bubble DOM restores cleanly even when bubble is recycled to another swapped message
    const h = domContext(antiRevoke, { showDeletedInChat: true, showEditedInChat: true });
    h.start();
    cleanup.push(h.stop);

    const bubble = document.createElement("div");
    bubble.setAttribute("data-id", "false_a@c.us_EDIT_A");
    bubble.innerHTML = `<div class="native-body"><div><span class="selectable-text">msg A v2</span><div data-testid="msg-meta"><span data-testid="msg-edited">Edited</span></div></div></div>`;
    const main = document.createElement("div");
    main.id = "main";
    main.append(bubble);
    document.body.append(main);

    const ram = createRamStore(
        h.ctx,
        () => false,
        Promise.resolve(null),
        id => id
    );
    cleanup.push(() => ram.dispose());
    for (const [id, orig, cur] of [
        ["false_a@c.us_EDIT_A", "msg A v1", "msg A v2"],
        ["false_a@c.us_EDIT_B", "msg B v1", "msg B v2"]
    ] as const) {
        ram.upsert(
            id,
            () => ({
                id,
                chatId: "a@c.us",
                sender: "a@c.us",
                originalText: orig,
                currentText: cur,
                isDeleted: false,
                isEdited: true,
                createdAt: 1000,
                updatedAt: 2000,
                revisions: [
                    { text: orig, timestamp: 1000 },
                    { text: cur, timestamp: 2000 }
                ]
            }),
            "live"
        );
    }

    const media = {
        captureFromMessage: () => undefined,
        getProgress: () => undefined,
        subscribeProgress: () => () => undefined,
        retryFromDescriptor: () => undefined,
        hydrateMissingBlobs: () => undefined
    };
    const rescan = hookBubbleDecorations(h.ctx, () => null, ram, media);

    // Swap msg A inline
    bubble.querySelector<HTMLButtonElement>(".wf-rewind-badge")!.click();
    await vi.waitFor(() =>
        expect(document.querySelector<HTMLButtonElement>(".wf-rewind-place-btn")?.hidden).toBe(false)
    );
    document.querySelector<HTMLButtonElement>(".wf-rewind-place-btn")!.click();
    expect(bubble.querySelector(".wf-swapped-text")?.textContent).toBe("msg A v1");

    // Recycle same DOM element to msg B without prior un-rewind -> previous swap DOM for A must be replaced cleanly!
    bubble.setAttribute("data-id", "false_a@c.us_EDIT_B");
    bubble.querySelector(".selectable-text:not(.wf-swapped-text)")!.textContent = "msg B v2";
    rescan();
    expect(bubble.querySelector(".wf-swapped-content")).toBeNull();
    expect(bubble.querySelector(".wf-rewind-badge")?.textContent).toContain("Rewind");
});

it("hides Desktop recalled placeholder without selectable-text or data-icon, keeps msg-meta, and suppresses duplicate auto-reveal box during inline swap", async () => {
    const h = domContext(antiRevoke, {
        showDeletedInChat: true,
        autoRevealDeleted: true
    });
    cleanup.push(h.stop);
    h.ctx.messageId = m => {
        const raw = (m as { id?: string | { _serialized?: string } }).id;
        return typeof raw === "string" ? raw : (raw?._serialized ?? "");
    };

    const bubble = document.createElement("div");
    bubble.setAttribute("data-id", "true_peer@c.us_3EB0DELRECALLED");
    bubble.innerHTML = `
        <div data-testid="msg-container">
            <span data-testid="tail-out"></span>
            <div class="painted-body">
                <div>
                    <div class="msg-row-wrap">
                        <div class="recalled-placeholder"><svg><title>recalled</title></svg><span>You deleted this message</span></div>
                        <div class="meta-wrap"><div data-testid="msg-meta">4:08 am</div></div>
                    </div>
                </div>
            </div>
        </div>
    `;
    const main = document.createElement("div");
    main.id = "main";
    main.append(bubble);
    document.body.append(main);

    const ram = createRamStore(
        h.ctx,
        () => false,
        Promise.resolve(null),
        id => id
    );
    cleanup.push(() => ram.dispose());
    const now = Date.now();
    ram.upsert(
        "true_peer@c.us_3EB0DELRECALLED",
        () => ({
            id: "true_peer@c.us_3EB0DELRECALLED",
            chatId: "peer@c.us",
            sender: "me@c.us",
            originalText: "hi",
            currentText: "hi",
            isDeleted: true,
            isEdited: false,
            createdAt: now - 1000,
            updatedAt: now,
            revisions: [{ text: "hi", timestamp: now - 1000 }]
        }),
        "live"
    );

    const media = {
        captureFromMessage: () => undefined,
        getProgress: () => undefined,
        subscribeProgress: () => () => undefined,
        retryFromDescriptor: () => undefined,
        hydrateMissingBlobs: () => undefined
    };
    hookBubbleDecorations(h.ctx, () => null, ram, media);

    await vi.waitFor(() => {
        const rev = bubble.querySelector(".wf-revealed-text");
        expect(rev?.textContent).toBe("hi");
        // Revealed card must sit inside painted-body, never outside under msg-container!
        expect(rev?.parentElement?.className).toBe("painted-body");
    });

    // Click Rewind -> click inline place (↖)
    bubble.querySelector<HTMLButtonElement>(".wf-rewind-badge")!.click();
    await vi.waitFor(() =>
        expect(document.querySelector<HTMLButtonElement>(".wf-rewind-place-btn")?.hidden).toBe(false)
    );
    document.querySelector<HTMLButtonElement>(".wf-rewind-place-btn")!.click();

    await vi.waitFor(() => {
        expect(bubble.querySelector(".wf-swapped-text")?.textContent).toBe("hi");
    });
    expect(bubble.querySelector(".recalled-placeholder")?.getAttribute("data-wf-swap-hidden")).toBe("true");
    expect(bubble.querySelector("[data-testid='msg-meta']")?.getAttribute("data-wf-swap-hidden")).toBeNull();
    expect(bubble.querySelector(".wf-revealed-text")).toBeNull();

    // Un-rewind restores native placeholder cleanly and re-renders auto-reveal box
    bubble.querySelector<HTMLButtonElement>(".wf-rewind-badge")!.click();
    expect(bubble.querySelector(".wf-swapped-content")).toBeNull();
    expect(bubble.querySelector(".recalled-placeholder")?.getAttribute("data-wf-swap-hidden")).toBeNull();
    await vi.waitFor(() => {
        expect(bubble.querySelector(".wf-revealed-text")?.textContent).toBe("hi");
    });
});

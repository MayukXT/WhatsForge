import type { PluginContext } from "@whatsforge/core";
import { createChatMessageIndex, findMessage } from "../shared/message-model";
import { copyText, isMessageBubble, isSerializedMessageId } from "../shared/safety";
import type { StoredAttachment, StoredMessageHistory } from "./history";
import { revisionTime, revisionTimeline, UP_LEFT_ARROW_SVG } from "./history-view";
import { bubbleLookupId } from "./ingestion";
import { type MediaCaptureHandle, renderAttachment } from "./media";
import { type RamStore, retentionDays } from "./store";

const HISTORY_ICON_SVG = `<svg viewBox="0 0 24 24" width="11" height="11" fill="currentColor" aria-hidden="true"><path d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6a7 7 0 1 1 2.05 4.95l-1.42 1.42A9 9 0 1 0 13 3Zm-1 5v5l4.25 2.52.75-1.23-3.5-2.08V8H12Z"/></svg>`;
const COPY_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M16 1H6a2 2 0 0 0-2 2v12h2V3h10V1Zm3 4H10a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16h-9V7h9v14Z"/></svg>`;
const CHECK_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z"/></svg>`;
const CLOSE_ICON_SVG = `<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z"/></svg>`;

interface SwappedVersion {
    text: string;
    label?: string;
    attachment?: StoredAttachment;
}

const swappedBubbles = new Map<string, SwappedVersion>();
const swapAttachmentReleases = new WeakMap<HTMLElement, () => void>();
const activeSwappedElements = new Set<HTMLElement>();
let activeCard: { element: HTMLElement; badge: HTMLElement; release?: () => void } | null = null;
let releaseDrawer: (() => void) | undefined;
let activeDrawer: { element: HTMLElement; badge: HTMLElement } | null = null;

const QUOTED_ANCESTOR_SELECTOR =
    "[data-testid*='quoted'], [aria-label*='Quoted'], [aria-label*='quoted'], blockquote, .quoted-mention";

function isQuotedElement(el: Element): boolean {
    return el.matches(QUOTED_ANCESTOR_SELECTOR) || Boolean(el.closest(QUOTED_ANCESTOR_SELECTOR));
}

function messageSelectableText(bubble: HTMLElement): HTMLElement | null {
    for (const el of bubble.querySelectorAll<HTMLElement>("span.selectable-text")) {
        if (el.classList.contains("wf-swapped-text") || isQuotedElement(el)) continue;
        return el;
    }
    return null;
}

function restoreBubbleSwapDom(bubble: HTMLElement): void {
    swapAttachmentReleases.get(bubble)?.();
    swapAttachmentReleases.delete(bubble);
    activeSwappedElements.delete(bubble);
    for (const el of bubble.querySelectorAll<HTMLElement>(".wf-swapped-content")) el.remove();
    for (const el of bubble.querySelectorAll<HTMLElement>("[data-wf-swap-hidden]")) {
        delete el.dataset.wfSwapHidden;
        el.classList.remove("wf-swap-hidden");
    }
    delete bubble.dataset.wfRewindDecorated;
}

function isSwappedArtifact(el: Element): boolean {
    return (
        el.classList.contains("wf-rewind-action") ||
        el.classList.contains("wf-revealed-text") ||
        el.classList.contains("wf-swapped-content") ||
        isQuotedElement(el) ||
        Boolean(el.querySelector?.(QUOTED_ANCESTOR_SELECTOR))
    );
}

function findRecalledPlaceholderBlock(bubble: HTMLElement): HTMLElement | null {
    const metas = bubble.querySelectorAll<HTMLElement>(
        "[data-testid*='msg-meta'], [data-testid*='message-meta']"
    );
    for (const meta of metas) {
        if (isQuotedElement(meta)) continue;
        let cur: HTMLElement | null = meta;
        while (cur?.parentElement && cur.parentElement !== bubble) {
            const prev = cur.previousElementSibling;
            if (
                prev instanceof HTMLElement &&
                !isSwappedArtifact(prev) &&
                !prev.querySelector(
                    ".wf-rewind-action, [data-testid*='msg-meta'], [data-testid*='message-meta']"
                ) &&
                (Boolean(prev.querySelector("svg")) || (prev.textContent?.trim().length ?? 0) > 0)
            ) {
                return prev;
            }
            cur = cur.parentElement;
        }
    }
    const recalled = bubble.querySelector<HTMLElement>(
        "[data-icon='recalled-msg'], [data-icon='recalled'], [data-testid='recalled-msg']"
    );
    return recalled && !isQuotedElement(recalled) ? recalled.parentElement : null;
}

function applyBubbleSwapDom(bubble: HTMLElement, swap: SwappedVersion): void {
    restoreBubbleSwapDom(bubble);
    for (const el of bubble.querySelectorAll<HTMLElement>(".wf-revealed-text")) el.remove();
    const selectable = messageSelectableText(bubble);
    const recalledBlock = selectable ? null : findRecalledPlaceholderBlock(bubble);
    const nativeTarget =
        recalledBlock?.parentElement ??
        selectable?.closest<HTMLElement>(".native-body > div, div[role='row'] > div") ??
        selectable?.parentElement ??
        rewindActionHost(bubble);
    if (!nativeTarget) return;

    const toHide =
        recalledBlock ??
        (selectable && nativeTarget.contains(selectable)
            ? (selectable.parentElement ?? nativeTarget)
            : nativeTarget);
    if (
        toHide &&
        !toHide.querySelector(".wf-rewind-action") &&
        !toHide.querySelector("[data-testid*='msg-meta'], [data-testid*='message-meta']") &&
        !toHide.querySelector(QUOTED_ANCESTOR_SELECTOR) &&
        !isQuotedElement(toHide)
    ) {
        toHide.dataset.wfSwapHidden = "true";
        toHide.classList.add("wf-swap-hidden");
    } else if (nativeTarget) {
        for (const child of nativeTarget.children) {
            const el = child as HTMLElement;
            if (isSwappedArtifact(el)) {
                continue;
            }
            if (
                el.matches?.("[data-testid*='msg-meta']") ||
                (el.querySelector?.("[data-testid*='msg-meta']") && !el.querySelector?.(".selectable-text"))
            ) {
                continue;
            }
            el.dataset.wfSwapHidden = "true";
            el.classList.add("wf-swap-hidden");
        }
    }

    const box = document.createElement("div");
    box.className = "wf-swapped-content";
    if (swap.attachment) {
        const release = renderAttachment(box, swap.attachment);
        if (release) {
            swapAttachmentReleases.set(bubble, release);
            activeSwappedElements.add(bubble);
        }
    }
    if (swap.text) {
        const textEl = document.createElement("span");
        textEl.className = "wf-swapped-text selectable-text";
        textEl.dir = "auto";
        textEl.textContent = swap.text;
        box.append(textEl);
    }
    if (swap.label) {
        const tag = document.createElement("span");
        tag.className = "wf-swapped-tag";
        tag.textContent = swap.label;
        box.append(tag);
    }

    if (
        toHide?.dataset.wfSwapHidden === "true" &&
        toHide.parentElement &&
        !isQuotedElement(toHide) &&
        !toHide.querySelector(QUOTED_ANCESTOR_SELECTOR)
    ) {
        toHide.parentElement.insertBefore(box, toHide);
    } else {
        const action = nativeTarget.querySelector(".wf-rewind-action");
        if (action) nativeTarget.insertBefore(box, action);
        else nativeTarget.prepend(box);
    }
}

export function clearAllBubbleSwaps(): void {
    swappedBubbles.clear();
    for (const detached of [...activeSwappedElements]) {
        restoreBubbleSwapDom(detached);
    }
    if (typeof document === "undefined") return;
    for (const el of document.querySelectorAll<HTMLElement>(".wf-swapped-content")) {
        const bubble = el.closest<HTMLElement>("div[data-id]");
        if (bubble) {
            swapAttachmentReleases.get(bubble)?.();
            swapAttachmentReleases.delete(bubble);
        }
        el.remove();
    }
    for (const el of document.querySelectorAll<HTMLElement>("[data-wf-swap-hidden]")) {
        delete el.dataset.wfSwapHidden;
        el.classList.remove("wf-swap-hidden");
    }
}

export function closeCard(restoreFocus = false): void {
    if (!activeCard) return;
    activeCard.release?.();
    activeCard.element.remove();
    activeCard.badge.classList.remove("wf-badge-active");
    activeCard.badge.setAttribute("aria-expanded", "false");
    if (restoreFocus && activeCard.badge.isConnected) activeCard.badge.focus({ preventScroll: true });
    activeCard = null;
}

export function closeDrawer(restoreFocus = false): void {
    if (!activeDrawer) return;
    releaseDrawer?.();
    releaseDrawer = undefined;
    activeDrawer.element.remove();
    if (restoreFocus && activeDrawer.badge.isConnected) activeDrawer.badge.focus({ preventScroll: true });
    activeDrawer = null;
}

export function showRevokeToast(text: string): void {
    document.querySelector(".wf-revoke-toast")?.remove();
    const toast = document.createElement("div");
    toast.className = "wf-revoke-toast";
    toast.textContent = text;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3500);
}

export function rewindActionHost(bubble: HTMLElement): HTMLElement | undefined {
    const container = bubble.querySelector<HTMLElement>("[data-testid='msg-container']");
    const meta = (container ?? bubble).querySelector<HTMLElement>(
        "[data-testid*='msg-meta'], [data-testid*='message-meta']"
    );
    if (!container) return meta?.parentElement ?? bubble;
    if (!meta) return;

    // The metadata is often nested in a float. Follow its branch to the painted
    // message body, keeping the footer out of the avatar and timestamp slots.
    let body = meta;
    while (body.parentElement && body.parentElement !== container) body = body.parentElement;
    return body === meta ? container : body;
}

function positionPopover(badge: HTMLElement, pop: HTMLElement): void {
    const rect = badge.getBoundingClientRect();
    const inset = 12;
    const gap = 8;
    const below = window.innerHeight - rect.bottom - inset;
    const above = rect.top - inset;
    const placeBelow = below >= pop.offsetHeight + gap || below >= above;
    const alignEnd = (pop.dataset.outgoing === "true") !== (getComputedStyle(badge).direction === "rtl");
    const left = Math.max(
        inset,
        Math.min(
            alignEnd ? rect.right - pop.offsetWidth : rect.left,
            window.innerWidth - pop.offsetWidth - inset
        )
    );
    const top = Math.max(
        inset,
        Math.min(
            placeBelow ? rect.bottom + gap : rect.top - pop.offsetHeight - gap,
            window.innerHeight - pop.offsetHeight - inset
        )
    );
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.setProperty("--origin-x", `${rect.left - left + rect.width / 2}px`);
    pop.style.setProperty("--origin-y", placeBelow ? "0px" : "100%");
}

function openHistoryDrawer(
    record: StoredMessageHistory,
    isDeleted: boolean,
    badge: HTMLElement,
    onSwapVersion: (swap: SwappedVersion) => void
): void {
    closeDrawer();
    const drawer = document.createElement("aside");
    drawer.className = "wf-rewind-drawer";
    drawer.dataset.outgoing = String(Boolean(badge.closest(".message-out")));
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-labelledby", "wf-rewind-history-title");
    drawer.innerHTML = `
        <header class="wf-rewind-drawer-header">
            <button type="button" class="wf-rewind-icon-btn wf-rewind-drawer-close" aria-label="Close version history">${CLOSE_ICON_SVG}</button>
            <div class="wf-rewind-drawer-title">
                <h3 id="wf-rewind-history-title">Version history</h3>
                <p>${record.revisions.length} saved version${record.revisions.length === 1 ? "" : "s"} · Oldest first</p>
            </div>
        </header>
        <div class="wf-rewind-drawer-list" tabindex="0" role="region" aria-label="Message history"></div>`;
    const list = drawer.querySelector<HTMLElement>(".wf-rewind-drawer-list")!;
    list.append(
        revisionTimeline(record, isDeleted, (text, label) => {
            closeDrawer();
            onSwapVersion({
                text,
                label,
                ...(record.attachment ? { attachment: record.attachment } : {})
            });
        })
    );
    if (isDeleted) {
        const event = document.createElement("p");
        event.className = "wf-rewind-deleted-event";
        event.append("Deleted for everyone", revisionTime(record.deletedAt, true));
        list.append(event);
    }
    if (record.attachment) {
        const attachment = document.createElement("section");
        attachment.className = "wf-rewind-drawer-attachment";
        const title = document.createElement("h4");
        title.className = "wf-version-day";
        title.textContent = "Attachment";
        attachment.append(title);
        list.append(attachment);
        releaseDrawer = renderAttachment(attachment, record.attachment);
    }
    const closeButton = drawer.querySelector<HTMLButtonElement>(".wf-rewind-drawer-close")!;
    closeButton.addEventListener("click", () => closeDrawer(true));
    document.body.append(drawer);
    activeDrawer = { element: drawer, badge };
    closeButton.focus({ preventScroll: true });
}

function openPopover(
    ctx: PluginContext,
    badge: HTMLElement,
    messageId: string,
    isDeleted: boolean,
    getDb: () => IDBDatabase | null,
    ram: RamStore,
    media: MediaCaptureHandle,
    onSwap: (swap: SwappedVersion) => void
): void {
    const bubble = badge.closest<HTMLElement>("div[data-id]");
    if (!bubble || bubbleLookupId(ctx, bubble, ram) !== messageId) return;

    const pop = document.createElement("div");
    pop.className = "wf-rewind-popover";
    pop.dataset.outgoing = String(Boolean(bubble.closest(".message-out")));
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-labelledby", "wf-rewind-pop-title");
    pop.innerHTML = `
        <header class="wf-rewind-header">
            <h3 class="wf-rewind-title" id="wf-rewind-pop-title">${isDeleted ? "Deleted message" : "Edit history"}</h3>
            <button type="button" class="wf-rewind-icon-btn wf-rewind-place-btn" aria-label="Show inside chat bubble" title="Show in chat bubble" hidden>${UP_LEFT_ARROW_SVG}</button>
            <button type="button" class="wf-rewind-icon-btn wf-rewind-copy-btn" aria-label="Copy text" title="Copy text" hidden>${COPY_ICON_SVG}</button>
            <button type="button" class="wf-rewind-icon-btn wf-rewind-close" aria-label="Close message preview" title="Close">${CLOSE_ICON_SVG}</button>
        </header>
        <div class="wf-rewind-body" tabindex="0" role="region" aria-label="Message content"><p class="wf-rewind-empty" role="status">Loading message…</p></div>
        <footer class="wf-rewind-footer" hidden>
            <button type="button" class="wf-rewind-full-btn">
                ${HISTORY_ICON_SVG}<span>Version history</span><small class="wf-rewind-count"></small><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true"><path d="m9 5 7 7-7 7"/></svg>
            </button>
        </footer>`;
    document.body.append(pop);
    const bodyEl = pop.querySelector<HTMLElement>(".wf-rewind-body")!;
    const footer = pop.querySelector<HTMLElement>(".wf-rewind-footer")!;
    const fullBtn = footer.querySelector<HTMLButtonElement>("button")!;
    const placeBtn = pop.querySelector<HTMLButtonElement>(".wf-rewind-place-btn")!;
    const copyBtn = pop.querySelector<HTMLButtonElement>(".wf-rewind-copy-btn")!;
    const closeButton = pop.querySelector<HTMLButtonElement>(".wf-rewind-close")!;
    closeButton.addEventListener("click", () => closeCard(true));
    closeButton.focus({ preventScroll: true });
    let currentRecord: StoredMessageHistory | null = null;
    let primaryText = "";
    let copyTimer: ReturnType<typeof setTimeout> | undefined;
    function setCopyState(copied: boolean): void {
        copyBtn.innerHTML = copied ? CHECK_ICON_SVG : COPY_ICON_SVG;
        copyBtn.classList.toggle("copied", copied);
        copyBtn.title = copied ? "Copied" : "Copy text";
        copyBtn.setAttribute("aria-label", copyBtn.title);
    }
    placeBtn.addEventListener("click", () => {
        if (!primaryText && !currentRecord?.attachment) return;
        closeCard();
        onSwap({
            text: primaryText,
            ...(currentRecord?.attachment ? { attachment: currentRecord.attachment } : {})
        });
    });
    copyBtn.addEventListener("click", () => {
        void copyText(primaryText).then(ok => {
            if (activeCard?.element !== pop) return;
            clearTimeout(copyTimer);
            setCopyState(ok);
            copyTimer = setTimeout(() => setCopyState(false), 1500);
        });
    });
    fullBtn.addEventListener("click", () => {
        if (!currentRecord) return;
        closeCard();
        openHistoryDrawer(currentRecord, isDeleted, badge, onSwap);
    });

    badge.classList.add("wf-badge-active");
    badge.setAttribute("aria-expanded", "true");
    activeCard = { element: pop, badge };
    positionPopover(badge, pop);

    let releaseAttachment: (() => void) | undefined;
    let resizeObserver: ResizeObserver | undefined;
    let unsubRecord: (() => void) | undefined;
    let unsubProgress: (() => void) | undefined;

    let frame: number | undefined;
    const reposition = () => {
        if (frame !== undefined) return;
        frame = requestAnimationFrame(() => {
            frame = undefined;
            if (activeCard?.element !== pop) return;
            const rect = badge.getBoundingClientRect();
            if (!badge.isConnected || rect.bottom < 0 || rect.top > window.innerHeight) closeCard();
            else positionPopover(badge, pop);
        });
    };
    const onScroll = (event: Event) => {
        if (!(event.target instanceof Node) || !pop.contains(event.target)) reposition();
    };
    window.addEventListener("resize", reposition);
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    if (typeof ResizeObserver === "function") {
        resizeObserver = new ResizeObserver(reposition);
        resizeObserver.observe(pop);
    }
    const cleanupSubscriptions = () => {
        window.removeEventListener("resize", reposition);
        document.removeEventListener("scroll", onScroll, true);
        if (frame !== undefined) cancelAnimationFrame(frame);
        clearTimeout(copyTimer);
        resizeObserver?.disconnect();
        resizeObserver = undefined;
        unsubRecord?.();
        unsubRecord = undefined;
        unsubProgress?.();
        unsubProgress = undefined;
        releaseAttachment?.();
        releaseAttachment = undefined;
    };
    activeCard.release = cleanupSubscriptions;

    const mountAttachment = (att: StoredAttachment, progress = media.getProgress(messageId)) => {
        releaseAttachment?.();
        for (const oldCard of bodyEl.querySelectorAll(".wf-rewind-file")) oldCard.remove();
        releaseAttachment = renderAttachment(bodyEl, att, progress);
        positionPopover(badge, pop);
    };

    const renderRecord = (record: StoredMessageHistory | null) => {
        if (!activeCard || activeCard.element !== pop) return;
        if (!badge.isConnected || bubbleLookupId(ctx, bubble, ram) !== messageId) {
            closeCard();
            return;
        }

        releaseAttachment?.();
        releaseAttachment = undefined;

        if (
            !record ||
            (!record.attachment &&
                !record.originalText &&
                !record.currentText &&
                record.revisions.length === 0)
        ) {
            const empty = document.createElement("p");
            empty.className = "wf-rewind-empty";
            empty.textContent = "No local capture is available for this message.";
            bodyEl.replaceChildren(empty);
            placeBtn.hidden = true;
            copyBtn.hidden = true;
            footer.hidden = true;
            positionPopover(badge, pop);
            return;
        }

        const versionCount = record.revisions.length;
        const previewRevision = record.revisions.at(isDeleted ? -1 : -2);
        primaryText = isDeleted
            ? record.currentText || previewRevision?.text || record.originalText
            : previewRevision?.text ||
              (record.originalText !== record.currentText ? record.originalText : "");
        if (!isDeleted)
            pop.querySelector(".wf-rewind-title")!.textContent =
                versionCount > 2 ? "Previous version" : primaryText ? "Original version" : "Edit history";
        footer.hidden = versionCount < 2;
        fullBtn.querySelector(".wf-rewind-count")!.textContent =
            `${versionCount} version${versionCount === 1 ? "" : "s"}${isDeleted ? " · deleted" : ""}`;
        placeBtn.hidden = !primaryText && !record.attachment;
        copyBtn.hidden = !primaryText;
        bodyEl.replaceChildren();
        if (primaryText) {
            const box = document.createElement("div");
            box.className = "wf-rewind-text-box";
            const text = document.createElement("p");
            text.className = "wf-rewind-text";
            text.dir = "auto";
            text.textContent = primaryText;
            box.append(text, revisionTime(previewRevision?.timestamp ?? record.createdAt, true));
            bodyEl.append(box);
        } else if (!record.attachment) {
            const empty = document.createElement("p");
            empty.className = "wf-rewind-empty";
            empty.textContent = isDeleted
                ? "No text was saved for this version."
                : "Only the edited message was saved. Earlier text is unavailable.";
            bodyEl.append(empty);
        }
        if (record.attachment) {
            if (isDeleted && !record.attachment.blob && record.attachment.descriptor) {
                media.retryFromDescriptor(record.id || messageId, record.attachment);
            }
            mountAttachment(record.attachment);
        }

        positionPopover(badge, pop);
    };

    void ram.read(getDb(), messageId).then(record => {
        if (!activeCard || activeCard.element !== pop) return;
        const watchId = record?.id || messageId;
        currentRecord = record;
        renderRecord(record);

        unsubRecord = ram.subscribe(watchId, updated => {
            currentRecord = updated;
            renderRecord(updated);
        });
        unsubProgress = media.subscribeProgress(watchId, progress => {
            if (!activeCard || activeCard.element !== pop || !currentRecord?.attachment) return;
            mountAttachment(currentRecord.attachment, progress);
        });
    });
}

export function hookBubbleDecorations(
    ctx: PluginContext,
    getDb: () => IDBDatabase | null,
    ram: RamStore,
    media: MediaCaptureHandle
): () => void {
    if (typeof document.querySelector !== "function") return () => undefined;
    let stopped = false;
    const generations = new WeakMap<HTMLElement, number>();
    let observedMain: Element | null = null;
    let mainObserver: MutationObserver | undefined;
    let scanTimer: ReturnType<typeof setTimeout> | undefined;

    const scheduleScan = () => {
        if (stopped || scanTimer !== undefined) return;
        scanTimer = setTimeout(() => {
            scanTimer = undefined;
            if (!stopped) scan();
        }, 120);
    };

    const ensureMainObserver = (main: Element) => {
        if (observedMain === main || typeof MutationObserver === "undefined") return;
        mainObserver?.disconnect();
        observedMain = main;
        try {
            mainObserver = new MutationObserver(records => {
                const isOwnNode = (n: Node) =>
                    n instanceof Element &&
                    n.matches(".wf-rewind-action, .wf-rewind-badge, .wf-revealed-text, .wf-swapped-content");
                for (const rec of records) {
                    const target = rec.target as Element | null;
                    if (
                        target?.closest?.(
                            ".wf-rewind-action, .wf-rewind-badge, .wf-revealed-text, .wf-swapped-content"
                        )
                    ) {
                        continue;
                    }
                    const mutNodes = [...rec.addedNodes, ...rec.removedNodes];
                    if (mutNodes.length > 0 && mutNodes.every(isOwnNode)) continue;
                    scheduleScan();
                    return;
                }
            });
            mainObserver.observe(main, { childList: true, subtree: true });
        } catch {
            mainObserver = undefined;
        }
    };

    const revealDeletedText = (bubble: HTMLElement, messageId: string) => {
        if (swappedBubbles.has(messageId) || bubble.querySelector(".wf-swapped-content")) return;
        const token = `${messageId}:${generations.get(bubble) ?? 0}`;
        if (bubble.dataset.wfRevealPending === token || bubble.querySelector(".wf-revealed-text")) return;
        bubble.dataset.wfRevealPending = token;

        ram.read(getDb(), messageId).then(rec => {
            if (stopped || bubble.dataset.wfRevealPending !== token) return;
            delete bubble.dataset.wfRevealPending;
            const revealed = rec?.currentText || rec?.originalText;
            if (
                swappedBubbles.has(messageId) ||
                bubble.querySelector(".wf-swapped-content") ||
                bubbleLookupId(ctx, bubble, ram) !== messageId ||
                ctx.settings.autoRevealDeleted !== true ||
                !revealed ||
                !bubble.isConnected ||
                !isMessageBubble(bubble) ||
                bubble.querySelector(".wf-revealed-text")
            ) {
                return;
            }

            const host = rewindActionHost(bubble);
            const revEl = document.createElement("div");
            revEl.className = "wf-revealed-text";
            revEl.textContent = revealed;
            revEl.dataset.wfExpires = String(rec.updatedAt + retentionDays(ctx) * 86400_000);
            if (host) {
                const action = host.querySelector(".wf-rewind-action");
                if (action && action.parentElement === host) host.insertBefore(revEl, action);
                else host.appendChild(revEl);
                return;
            }
            const target =
                messageSelectableText(bubble) ??
                bubble.querySelector<HTMLElement>(
                    "[data-icon='recalled-msg'], [data-icon='recalled'], [data-testid='recalled-msg']"
                )?.parentElement ??
                bubble.querySelector<HTMLElement>("div[role='row'] > div");
            target?.parentElement?.appendChild(revEl);
        });
    };

    const scan = () => {
        for (const swappedEl of [...activeSwappedElements]) {
            if (!swappedEl.isConnected) restoreBubbleSwapDom(swappedEl);
        }
        const main = typeof document !== "undefined" ? document.querySelector("#main") : null;
        if (!main) return;
        ensureMainObserver(main);

        const bubbles = main.querySelectorAll<HTMLElement>("div[data-id]");
        if (ctx.settings.autoRevealDeleted === true || main.querySelector(".wf-revealed-text")) {
            const now = Date.now();
            for (const revealed of main.querySelectorAll<HTMLElement>(".wf-revealed-text")) {
                if (Number(revealed.dataset.wfExpires) <= now) revealed.remove();
            }
        }

        const activeChat = (
            ctx.alias("chats") as
                | { ChatCollection?: { getActive?: () => Record<string, unknown> } }
                | undefined
        )?.ChatCollection?.getActive?.();
        const msgIndex = createChatMessageIndex(activeChat);

        for (const bubble of bubbles) {
            if (!isMessageBubble(bubble)) continue;
            const domId = bubble.dataset.id || "";
            const model = findMessage(ctx, domId, activeChat, msgIndex);
            const messageId = bubbleLookupId(ctx, bubble, ram, model, activeChat, msgIndex);
            if (!messageId) continue;

            const ramRecord = ram.get(messageId);
            const isDeleted =
                model?.type === "revoked" ||
                ramRecord?.isDeleted === true ||
                bubble.querySelector("[data-icon='recalled-msg'], [data-icon='recalled']") !== null;
            const isEdited =
                !isDeleted &&
                (Boolean(model?.latestEditMsgKey) ||
                    Boolean(model?.latestEditSenderTimestampMs) ||
                    ramRecord?.isEdited === true ||
                    (ramRecord?.revisions.length ?? 0) > 1 ||
                    bubble.querySelector("[data-icon='pencil'], [data-testid='msg-edited']") !== null);
            const isSwapped = swappedBubbles.get(messageId);
            const decorationKey = `${messageId}:${isDeleted ? "deleted" : isEdited ? "edited" : "original"}:${isSwapped ? `${isSwapped.text}:${isSwapped.attachment?.kind ?? ""}` : ""}`;

            if (
                bubble.dataset.wfRewindDecorated &&
                (bubble.dataset.wfRewindDecorated !== decorationKey ||
                    !bubble.querySelector(".wf-rewind-badge"))
            ) {
                if (activeCard && bubble.contains(activeCard.badge)) closeCard();
                for (const stale of bubble.querySelectorAll(
                    ".wf-rewind-action, .wf-rewind-badge, .wf-revealed-text"
                )) {
                    stale.remove();
                }
                restoreBubbleSwapDom(bubble);
                delete bubble.dataset.wfRewindDecorated;
                delete bubble.dataset.wfRevealPending;
                generations.set(bubble, (generations.get(bubble) ?? 0) + 1);
            }

            if (bubble.dataset.wfRewindDecorated === decorationKey) {
                if (isSwapped) {
                    for (const staleRev of bubble.querySelectorAll(".wf-revealed-text")) staleRev.remove();
                } else if (isDeleted && ctx.settings.autoRevealDeleted === true) {
                    revealDeletedText(bubble, messageId);
                }
                continue;
            }

            if (!isDeleted && !isEdited) {
                // Record incoming visible text into RAM if model lookup missed.
                const selectable = messageSelectableText(bubble)?.textContent;
                if (selectable && !model && isSerializedMessageId(messageId)) {
                    ram.upsert(
                        messageId,
                        rec =>
                            rec ?? {
                                id: messageId,
                                chatId: messageId.split("_")[1] ?? "",
                                sender: "",
                                originalText: selectable,
                                currentText: selectable,
                                isDeleted: false,
                                isEdited: false,
                                createdAt: Date.now(),
                                updatedAt: Date.now(),
                                revisions: [{ text: selectable, timestamp: Date.now() }]
                            },
                        "live"
                    );
                }
                continue;
            }

            if (isDeleted && ctx.settings.showDeletedInChat !== true) continue;
            if (isEdited && ctx.settings.showEditedInChat !== true) continue;

            const host = rewindActionHost(bubble);
            if (!host) continue;

            if (isSwapped && !bubble.querySelector(".wf-swapped-content")) {
                applyBubbleSwapDom(bubble, isSwapped);
            }

            for (const staleAction of bubble.querySelectorAll(".wf-rewind-action, .wf-rewind-badge")) {
                staleAction.remove();
            }

            bubble.dataset.wfRewindDecorated = decorationKey;

            const action = document.createElement("div");
            action.className = "wf-rewind-action";
            const badge = document.createElement("button");
            badge.type = "button";
            badge.className = `wf-rewind-badge${isDeleted ? " wf-rewind-badge--deleted" : ""}${isSwapped ? " wf-rewind-badge--swapped" : ""}`;
            badge.setAttribute(
                "aria-label",
                isSwapped
                    ? "Un-rewind message bubble"
                    : isDeleted
                      ? "Rewind deleted message"
                      : "Rewind edit history"
            );
            badge.setAttribute("aria-haspopup", "dialog");
            badge.setAttribute("aria-expanded", "false");
            badge.innerHTML = `<span>${isSwapped ? "Un-rewind" : "Rewind"}</span>${HISTORY_ICON_SVG}`;

            const handleSwap = (swap: SwappedVersion) => {
                swappedBubbles.set(messageId, swap);
                applyBubbleSwapDom(bubble, swap);
                scan();
            };

            badge.addEventListener("click", async event => {
                event.preventDefault();
                event.stopPropagation();
                if (
                    !bubble.isConnected ||
                    bubbleLookupId(ctx, bubble, ram) !== messageId ||
                    bubble.dataset.wfRewindDecorated !== decorationKey
                ) {
                    return;
                }

                if (swappedBubbles.has(messageId)) {
                    swappedBubbles.delete(messageId);
                    restoreBubbleSwapDom(bubble);
                    scan();
                    return;
                }

                if (activeCard?.badge === badge) {
                    closeCard();
                    return;
                }
                closeCard();
                closeDrawer();
                openPopover(ctx, badge, messageId, isDeleted, getDb, ram, media, handleSwap);
            });

            action.append(badge);
            host.append(action);

            if (isDeleted && !isSwapped && ctx.settings.autoRevealDeleted === true) {
                revealDeletedText(bubble, messageId);
            }
        }
    };

    ctx.interval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        scan();
    }, 2500);
    scan();

    ctx.listen(document, "click", event => {
        if (activeCard && !activeCard.element.contains(event.target as Node)) {
            closeCard();
        }
    });

    ctx.listen(document, "keydown", event => {
        if ((event as KeyboardEvent).key === "Escape") {
            if (!activeDrawer && !activeCard) return;
            event.preventDefault();
            if (activeDrawer) closeDrawer(true);
            else closeCard(true);
        }
    });

    ctx.dispose(() => {
        stopped = true;
        if (scanTimer !== undefined) clearTimeout(scanTimer);
        scanTimer = undefined;
        mainObserver?.disconnect();
        mainObserver = undefined;
        observedMain = null;
        clearAllBubbleSwaps();
        closeCard();
        closeDrawer();
        for (const el of document.querySelectorAll(
            ".wf-rewind-action, .wf-rewind-badge, .wf-revealed-text"
        )) {
            const bubble = el.closest<HTMLElement>("div[data-id]");
            if (bubble) delete bubble.dataset.wfRewindDecorated;
            el.remove();
        }
    });

    return scan;
}

export function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-rewind-action {
    display: flex;
    justify-content: flex-end;
    clear: both;
    padding: 0 6px 6px;
    margin-block-start: 3px;
    box-sizing: border-box;
}
.wf-rewind-badge {
    --wf-rewind-base: var(--incoming-background, #242626);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    min-block-size: 24px;
    box-sizing: border-box;
    padding: 2px 8px;
    margin: 0;
    border-radius: 999px;
    border: 1px solid color-mix(in srgb, #25d366 40%, var(--wf-rewind-base));
    background: linear-gradient(110deg, color-mix(in srgb, #25d366 22%, var(--wf-rewind-base)), color-mix(in srgb, #84e9cf 12%, var(--wf-rewind-base)));
    color: var(--text-primary, #e9edef);
    box-shadow: 0 2px 6px color-mix(in srgb, #25d366 12%, transparent);
    font-family: inherit;
    font-size: 10.5px;
    font-weight: 600;
    line-height: 16px;
    white-space: nowrap;
    cursor: pointer;
    transition: box-shadow 180ms ease-out, border-color 180ms ease-out, transform 120ms ease-out;
}
.wf-rewind-badge--swapped {
    border-color: color-mix(in srgb, #f5a623 55%, var(--wf-rewind-base));
    background: linear-gradient(110deg, color-mix(in srgb, #f5a623 22%, var(--wf-rewind-base)), var(--wf-rewind-base));
}
.wf-rewind-badge svg { flex: none; width: 11px; height: 11px; }
.wf-swap-hidden { display: none !important; }
.wf-swapped-content {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin-bottom: 2px;
    color: var(--message-primary, var(--text-primary, #e9edef));
    font-size: 14.2px;
    line-height: 1.35;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}
.wf-swapped-tag {
    font-size: 11px;
    color: var(--text-muted, #8696a0);
}
.wf-rewind-badge:hover, .wf-rewind-badge:focus-visible, .wf-rewind-badge.wf-badge-active {
    border-color: #25d366;
    box-shadow: 0 2px 14px color-mix(in srgb, #25d366 28%, transparent);
}
.wf-rewind-badge:hover { transform: translateY(-1px); }
.wf-rewind-badge:focus-visible {
    outline: 2px solid var(--wf-green, var(--WDS-accent, #25d366));
    outline-offset: 2px;
}
.wf-rewind-badge:active { transform: scale(0.97); }
@media (prefers-reduced-motion: reduce) {
    .wf-rewind-badge { transition: none; }
    .wf-rewind-badge:hover, .wf-rewind-badge:active { transform: none; }
    .wf-rewind-popover { animation: none !important; }
}
.wf-revealed-text {
    margin: 4px 6px 2px;
    padding: 6px 10px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--wds-cool-gray-negative, #ea4335) 12%, transparent);
    border-left: 3px solid var(--wds-cool-gray-negative, #ea4335);
    color: var(--text-primary, #e9edef);
    font-size: 13.5px;
    line-height: 1.4;
}
.wf-rewind-popover, .wf-rewind-drawer {
    --rw-panel: var(--panel-background, var(--background-default, #202c33));
    --rw-ink: var(--WDS-content-default, var(--text-primary, #e9edef));
    --rw-muted: var(--WDS-content-secondary, var(--text-secondary, var(--secondary, #aebac1)));
    --rw-line: var(--border-subtle, color-mix(in srgb, var(--rw-ink) 13%, transparent));
    --rw-hover: color-mix(in srgb, var(--rw-ink) 8%, transparent);
    --rw-bubble: color-mix(in srgb, var(--incoming-background, var(--rw-panel)) 94%, var(--rw-ink));
    --rw-accent: var(--WDS-content-action-emphasized, var(--button-primary-background, #21c063));
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    position: fixed;
    overflow: hidden;
    color: var(--rw-ink);
    font-family: "WhatsApp Sans Var", "Segoe UI Variable", "Segoe UI", sans-serif;
    font-size: 14px;
    line-height: 1.45;
    text-align: start;
}
.wf-rewind-popover[data-outgoing="true"], .wf-rewind-drawer[data-outgoing="true"] {
    --rw-bubble: var(--outgoing-background, var(--incoming-background, var(--rw-panel)));
}
.wf-rewind-popover *, .wf-rewind-drawer * { box-sizing: border-box; }
.wf-rewind-popover [hidden], .wf-rewind-drawer [hidden] { display: none; }
.wf-rewind-popover :focus-visible, .wf-rewind-drawer :focus-visible {
    outline: 2px solid var(--rw-ink);
    outline-offset: -3px;
}
.wf-rewind-popover {
    z-index: 10000;
    width: min(282px, calc(100vw - 24px));
    max-height: min(400px, calc(100dvh - 24px));
    background: var(--dropdown-background, var(--WDS-background-elevated-wash-plain, var(--rw-panel)));
    border: 1px solid var(--rw-line);
    border-radius: 14px;
    box-shadow: 0 4px 16px rgb(0 0 0 / 16%);
    transform-origin: var(--origin-x, center) var(--origin-y, center);
    animation: wf-popover-in 140ms ease-out;
}
@keyframes wf-popover-in {
    from { opacity: 0; transform: scale(.98); }
    to { opacity: 1; transform: scale(1); }
}
.wf-rewind-header, .wf-rewind-drawer-header {
    display: flex;
    flex: none;
    align-items: center;
    gap: 3px;
}
.wf-rewind-header { padding: 6px 8px 4px 13px; }
.wf-rewind-title, .wf-rewind-drawer-title h3 {
    min-width: 0;
    margin: 0;
    color: var(--rw-ink);
    font-weight: 500;
    line-height: 1.25;
}
.wf-rewind-title { flex: 1; font-size: 13.5px; }
.wf-rewind-icon-btn {
    display: inline-grid;
    flex: none;
    place-items: center;
    width: 29px;
    height: 29px;
    padding: 0;
    color: var(--rw-muted);
    background: transparent;
    border: 0;
    border-radius: 50%;
    cursor: pointer;
}
.wf-rewind-icon-btn:hover, .wf-rewind-icon-btn:focus-visible { background: var(--rw-hover); color: var(--rw-ink); }
.wf-rewind-icon-btn.copied { color: var(--rw-accent); }
.wf-rewind-copy-btn svg, .wf-rewind-place-btn svg, .wf-version-place-btn svg { width: 14px; height: 14px; }
.wf-rewind-body { min-height: 0; padding: 2px 11px 11px; overflow: auto; overscroll-behavior: contain; }
.wf-rewind-text-box, .wf-version-body {
    padding: 8px 10px;
    color: var(--message-primary, var(--rw-ink));
    background: var(--rw-bubble);
    border-radius: 10px;
    border-start-start-radius: 4px;
}
.wf-rewind-popover[data-outgoing="true"] .wf-rewind-text-box,
.wf-rewind-drawer[data-outgoing="true"] .wf-version-body {
    border-start-start-radius: 10px;
    border-start-end-radius: 4px;
}
.wf-rewind-text, .wf-version-body {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    user-select: text;
    font-size: 12.5px;
    font-weight: 400;
    line-height: 1.4;
}
.wf-rewind-text-box time {
    display: block;
    margin-top: 4px;
    color: var(--rw-muted);
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
    text-align: end;
}
.wf-rewind-empty { margin: 0; padding: 3px 2px 6px; color: var(--rw-muted); font-size: 12.5px; }
.wf-rewind-footer { flex: none; border-top: 1px solid var(--rw-line); }
.wf-rewind-full-btn {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    min-height: 37px;
    padding: 8px 13px;
    color: var(--rw-ink);
    background: transparent;
    border: 0;
    font: inherit;
    font-size: 12.5px;
    text-align: start;
    cursor: pointer;
}
.wf-rewind-full-btn svg { flex: none; color: var(--rw-muted); }
.wf-rewind-count { margin-inline-start: auto; color: var(--rw-muted); font-size: 12px; }
.wf-rewind-full-btn:dir(rtl) svg:last-child { transform: rotate(180deg); }
.wf-rewind-full-btn:hover, .wf-rewind-full-btn:focus-visible { background: var(--rw-hover); }

.wf-rewind-drawer {
    z-index: 10001;
    inset-block: 0;
    inset-inline-end: 0;
    width: min(396px, 100%);
    background: var(--rw-panel);
    border-inline-start: 1px solid var(--rw-line);
    box-shadow: -3px 0 12px rgb(0 0 0 / 7%);
    animation: wf-drawer-in 170ms ease-out;
}
.wf-rewind-drawer:dir(rtl) { --rw-enter: -16px; }
@keyframes wf-drawer-in {
    from { opacity: 0; transform: translateX(var(--rw-enter, 16px)); }
    to { opacity: 1; transform: translateX(0); }
}
.wf-rewind-drawer-header {
    min-height: 76px;
    gap: 12px;
    padding: 12px 18px;
    border-bottom: 1px solid var(--rw-line);
}
.wf-rewind-drawer-close { width: 40px; height: 40px; }
.wf-rewind-drawer-title h3 { font-size: 20px; }
.wf-rewind-drawer-title p { margin: 3px 0 0; color: var(--rw-muted); font-size: 13px; }
.wf-rewind-drawer-list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    overscroll-behavior: contain;
    padding: 18px 24px 32px;
}
.wf-rewind-deleted-event {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px 12px;
    margin: 18px 0 0;
    padding: 14px 0 0;
    color: var(--rw-muted);
    border-top: 1px solid var(--rw-line);
    font-size: 13px;
}
.wf-rewind-deleted-event time, .wf-version-meta time { font-size: 12px; font-variant-numeric: tabular-nums; }
.wf-rewind-timeline { list-style: none; margin: 0; padding: 0; }
.wf-rewind-version-card + .wf-rewind-version-card { margin-top: 16px; }
.wf-version-day {
    margin: 0 0 12px;
    color: var(--rw-muted);
    font-size: 13px;
    font-weight: 500;
}
.wf-rewind-version-card + .wf-rewind-version-card .wf-version-day {
    margin-top: 22px;
    padding-top: 16px;
    border-top: 1px solid var(--rw-line);
}
.wf-version-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 4px 12px;
    margin: 0 0 6px;
    color: var(--rw-muted);
    font-size: 13px;
}
.wf-version-meta span { color: var(--rw-ink); font-weight: 500; }
.wf-rewind-drawer-attachment { padding-top: 18px; }
.wf-rewind-file { display: grid; min-width: 0; gap: 6px; overflow-wrap: anywhere; }
.wf-rewind-text-box + .wf-rewind-file { margin-top: 12px; }
.wf-rewind-file > strong { color: var(--rw-ink); font-size: 14px; font-weight: 500; }
.wf-rewind-file img, .wf-rewind-file video { width: 100%; max-height: 240px; object-fit: contain; border-radius: 10px; }
.wf-rewind-file--sticker img { width: auto; max-width: 100%; max-height: 168px; justify-self: center; }
.wf-rewind-file audio { width: 100%; min-width: 0; }
.wf-rewind-file > span, .wf-rewind-file p { margin: 0; font-size: 13px; color: var(--rw-muted); }
.wf-rewind-file > div { display: flex; flex-wrap: wrap; gap: 16px; }
.wf-rewind-file a { display: inline-flex; align-items: center; min-height: 32px; color: var(--rw-ink); text-decoration: underline; text-underline-offset: 3px; }
@media (prefers-reduced-motion: reduce) {
    .wf-rewind-popover, .wf-rewind-drawer { animation: none; }
}
.wf-revoke-toast {
    position: fixed;
    bottom: 24px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--incoming-background, #202020);
    color: var(--text-primary, #e9edef);
    padding: 10px 18px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle, #222e35);
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3);
    font-size: 13px;
    z-index: 10002;
    animation: wf-toast-in 200ms cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes wf-toast-in {
    from { opacity: 0; transform: translate(-50%, 10px); }
    to { opacity: 1; transform: translate(-50%, 0); }
}
`);
}

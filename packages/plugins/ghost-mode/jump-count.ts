import type { PluginContext } from "@whatsforge/core";
import { jidOf } from "../shared/safety";
import type { LocalReading } from "./local-reading";

type FiberLike = {
    memoizedProps?: Record<string, any>;
    pendingProps?: Record<string, any>;
    return?: FiberLike;
};

type JumpButtonProps = {
    chat?: Record<string, any>;
    chatId?: unknown;
    newUnread: number;
};

/** The thread counter means unseen below, unlike the sidebar's held receipts. */
export function jumpCount(reading: LocalReading, jid: string, total: number, native: number): number {
    const state = reading.counts(jid, total);
    return Math.max(0, Math.min(native, state.kind === "unseen" ? state.count : 0));
}

/**
 * Walks up from a badge inside `#main` to the `WAWebJumpToButtons` fiber,
 * excluding sibling counters rendered by the same container (the group `@`
 * mention catch-up button and the business cart button).
 *
 * WhatsApp 2.2645+ replaced `props.chat` on `WAWebJumpToButtons.react` with
 * `props.chatId`, so both shapes are accepted.
 */
function scrollToBottomProps(badge: HTMLElement): JumpButtonProps | undefined {
    try {
        const key = Object.getOwnPropertyNames(badge).find(name => name.startsWith("__reactFiber"));
        let fiber = key
            ? ((badge as unknown as Record<string, unknown>)[key] as FiberLike | undefined)
            : undefined;
        for (let depth = 0; fiber && depth < 48; depth++, fiber = fiber.return) {
            const props = fiber.memoizedProps ?? fiber.pendingProps;
            if (!props || typeof props !== "object") continue;
            // Stop before matching WAWebJumpToButtons when this badge belongs to the
            // group mention catch-up button or business cart button instead.
            if (
                (typeof props.handleJumpToMention === "function" &&
                    typeof props.handleJumpToBottom !== "function") ||
                typeof props.showGroupMention === "boolean"
            ) {
                return undefined;
            }
            if (
                typeof props.handleJumpToBottom === "function" &&
                typeof props.newUnread === "number" &&
                (props.chat != null || props.chatId != null)
            ) {
                return props as JumpButtonProps;
            }
        }
    } catch {
        /* A recycled native fiber is simply unavailable. */
    }
    return undefined;
}

function resolveChatModel(
    ctx: PluginContext,
    props: JumpButtonProps
): { chat: Record<string, any> | undefined; jid: string } {
    if (props.chat && typeof props.chat === "object") {
        return { chat: props.chat, jid: jidOf(props.chat.id) || jidOf(props.chatId) };
    }
    const jid = jidOf(props.chatId);
    if (!jid) return { chat: undefined, jid: "" };
    const collection = (ctx.alias("chats") as Record<string, any> | undefined)?.ChatCollection;
    let chat = collection?.get?.(jid) ?? collection?.get?.(props.chatId);
    if (!chat) {
        const active = collection?.getActive?.();
        if (active && jidOf(active.id) === jid) chat = active;
    }
    return { chat, jid };
}

export function hookJumpCount(ctx: PluginContext, ledger: () => LocalReading): () => void {
    const owned = new Map<
        HTMLElement,
        { text: Text; original: string; applied: string; label: string | null }
    >();
    let stopped = false;
    let observedMain: Element | null = null;
    let observer: MutationObserver | undefined;
    let queued = false;
    let applying = false;

    const restore = (badge: HTMLElement) => {
        const state = owned.get(badge);
        if (!state) return;
        if (state.text.data === state.applied) state.text.data = state.original;
        if (state.label === null) badge.removeAttribute("aria-label");
        else badge.setAttribute("aria-label", state.label);
        badge.classList.remove("wf-jump-count-empty");
        owned.delete(badge);
    };

    const sync = () => {
        if (stopped || applying) return;
        applying = true;
        try {
            const main = typeof document !== "undefined" ? document.querySelector("#main") : null;
            if (main && main !== observedMain && typeof MutationObserver !== "undefined") {
                observer?.disconnect();
                observedMain = main;
                try {
                    observer = new MutationObserver(() => {
                        if (stopped || applying || queued) return;
                        queued = true;
                        queueMicrotask(() => {
                            queued = false;
                            sync();
                        });
                    });
                    observer.observe(main, { childList: true, subtree: true, characterData: true });
                } catch {
                    observer = undefined;
                }
            } else if (!main && observer) {
                observer.disconnect();
                observer = undefined;
                observedMain = null;
            }

            const active = new Set<HTMLElement>();
            if (ctx.settings.manualReadReceipts === true && main) {
                for (const badge of main.querySelectorAll<HTMLElement>(
                    "button [data-testid='icon-unread-count']"
                )) {
                    const props = scrollToBottomProps(badge);
                    if (!props) continue;
                    const { chat, jid } = resolveChatModel(ctx, props);
                    if (!jid || !ctx.inScope(chat ?? jid)) continue;
                    const modelTotal = Number(chat?.unreadCount);
                    const total =
                        Number.isSafeInteger(modelTotal) && modelTotal >= 0 ? modelTotal : props.newUnread;
                    if (!Number.isSafeInteger(total) || total < 0) continue;
                    active.add(badge);
                    const walker = document.createTreeWalker(badge, NodeFilter.SHOW_TEXT);
                    let text: Text | undefined;
                    while (walker.nextNode()) {
                        if (walker.currentNode.textContent?.trim()) {
                            text = walker.currentNode as Text;
                            break;
                        }
                    }
                    if (!text) continue;
                    const count = jumpCount(ledger(), jid, total, props.newUnread);
                    const display = count > 999 ? "999+" : String(count);
                    let state = owned.get(badge);
                    if (!state || state.text !== text || text.data !== state.applied) {
                        state = {
                            text,
                            original: text.data,
                            applied: display,
                            label: badge.getAttribute("aria-label")
                        };
                        owned.set(badge, state);
                    }
                    state.original = props.newUnread > 999 ? "999+" : String(props.newUnread);
                    state.applied = display;
                    if (text.data !== state.applied) text.data = state.applied;
                    badge.classList.toggle("wf-jump-count-empty", count === 0);
                    const nextLabel = `${count} messages not read locally`;
                    if (badge.getAttribute("aria-label") !== nextLabel) {
                        badge.setAttribute("aria-label", nextLabel);
                    }
                }
            }
            for (const badge of owned.keys()) if (!active.has(badge)) restore(badge);
        } finally {
            applying = false;
        }
    };

    ctx.style(".wf-jump-count-empty { display: none !important; }");
    ctx.interval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        sync();
    }, 1000);
    sync();
    ctx.dispose(() => {
        stopped = true;
        observer?.disconnect();
        observer = undefined;
        observedMain = null;
        for (const badge of owned.keys()) restore(badge);
    });
    return sync;
}

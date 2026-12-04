import { definePlugin, h, type PluginContext } from "@whatsforge/core";
import { currentUserJids } from "../shared/identity";
import { createChatMessageIndex, findMessage } from "../shared/message-model";
import { isMessageBubble, jidOf } from "../shared/safety";

const HIGHLIGHT_INTENSITY = {
    subtle: "0.07",
    medium: "0.12",
    bold: "0.19"
} as const;

const ROW_INSET_PAD = 6;
const REACTION_INSET_PAD = 10;
const MIN_NEIGHBOR_GAP = 4;

const INTERACTIVE_TARGET_SELECTOR =
    "span.selectable-text, a, button, input, textarea, img, video, audio, [role='button'], [contenteditable='true'], .wf-rewind-action, .wf-otp-chip";

let rebuildCssHandle: (() => void) | undefined;

function safeCall<T>(fn: (() => T) | undefined): T | undefined {
    if (!fn) return undefined;
    try {
        return fn();
    } catch {
        return undefined;
    }
}

function resolveMessageOwnership(
    ctx: PluginContext,
    msg: Record<string, unknown>,
    domId = ""
): { unwrapped: Record<string, unknown>; isOwn: boolean } {
    const stateUtils = ctx.module("WAWebStateUtils") as { unproxy?: (m: unknown) => unknown } | undefined;
    const unwrapped = (safeCall(() => stateUtils?.unproxy?.(msg)) ?? msg) as Record<string, unknown>;
    const msgGetters = ctx.module("WAWebMsgGetters") as
        | { getIsSentByMe?: (m: unknown) => boolean }
        | undefined;
    const msgKey = (unwrapped.id ?? msg.id) as { fromMe?: unknown; _serialized?: unknown } | undefined;
    const isOwn =
        unwrapped.fromMe === true ||
        msg.fromMe === true ||
        msgKey?.fromMe === true ||
        (typeof msgKey?._serialized === "string" && msgKey._serialized.startsWith("true_")) ||
        safeCall(() => msgGetters?.getIsSentByMe?.(unwrapped)) === true ||
        safeCall(() => msgGetters?.getIsSentByMe?.(msg)) === true ||
        domId.startsWith("true_");
    return { unwrapped, isOwn };
}

function isMentionOrReplyToMe(msg: Record<string, unknown>, meIds: Set<string>): boolean {
    if (meIds.size === 0) return false;
    if (msg.quotedMsg) {
        const q = msg.quotedMsg as Record<string, unknown>;
        const qSender = jidOf(q.author) || jidOf(q.from);
        if (q.fromMe === true || (qSender && meIds.has(qSender))) return true;
    }
    const qParticipant = jidOf(msg.quotedParticipant);
    if (qParticipant && meIds.has(qParticipant)) return true;

    const mentions = msg.mentionedJidList;
    if (Array.isArray(mentions)) {
        for (const m of mentions) {
            const jid = jidOf(m);
            if (jid && meIds.has(jid)) return true;
        }
    }
    return false;
}

interface RowBounds {
    rowRect: DOMRect;
    top: number;
    bottom: number;
    hasExtensionBelow: boolean;
}

function measureRowBounds(row: Element): RowBounds {
    const rowRect = row.getBoundingClientRect();
    const bubble =
        row.querySelector<HTMLElement>("[data-testid='msg-container']") ??
        row.querySelector<HTMLElement>("div[data-id]") ??
        (row instanceof HTMLElement ? row : null);
    if (!bubble) {
        return { rowRect, top: rowRect.top, bottom: rowRect.bottom, hasExtensionBelow: false };
    }
    const bubbleRect = bubble.getBoundingClientRect();
    const hasBubbleBox = bubbleRect.height > 0;
    const baseBottom = hasBubbleBox ? bubbleRect.bottom : rowRect.bottom;
    let bottom = baseBottom;
    let hasExtensionBelow = false;

    const extras = row.querySelectorAll<HTMLElement>(
        "button, [role='button'], [data-testid*='reaction'], .wf-rewind-action"
    );
    for (const el of extras) {
        const b = el.getBoundingClientRect();
        if (b.height > 8 && b.height < 48 && b.bottom > baseBottom + 2 && b.top >= baseBottom - 16) {
            if (b.bottom > bottom) bottom = b.bottom;
            hasExtensionBelow = true;
        }
    }

    const top = hasBubbleBox ? bubbleRect.top : rowRect.top;
    return { rowRect, top, bottom, hasExtensionBelow };
}

function computeRowInsets(row: HTMLElement): { topCss: string; bottomCss: string } | undefined {
    const cur = measureRowBounds(row);
    if (cur.rowRect.height <= 0 && cur.bottom <= cur.top) return undefined;

    const prev = row.previousElementSibling;
    const next = row.nextElementSibling;
    const offsetTop = cur.top - cur.rowRect.top;
    const offsetBottom = Math.max(0, cur.rowRect.bottom - cur.bottom);

    let gapAbove = 0;
    if (prev) {
        const prevBounds = measureRowBounds(prev);
        if (prevBounds.rowRect.height > 0) {
            gapAbove = Math.max(0, cur.top - prevBounds.bottom);
        }
    } else if (row.parentElement) {
        const parentRect = row.parentElement.getBoundingClientRect();
        if (parentRect.height > 0) {
            gapAbove = Math.max(0, cur.top - parentRect.top);
        }
    }

    let padTop = 0;
    if (gapAbove > MIN_NEIGHBOR_GAP) {
        const prevIsBetter = Boolean(prev?.classList.contains("wf-better-row"));
        const maxAllowed = prevIsBetter
            ? Math.floor(gapAbove / 2)
            : Math.min(ROW_INSET_PAD, gapAbove - MIN_NEIGHBOR_GAP);
        padTop = Math.min(ROW_INSET_PAD, Math.max(0, maxAllowed));
    }

    let gapBelow = offsetBottom;
    if (next) {
        const nextBounds = measureRowBounds(next);
        if (nextBounds.rowRect.height > 0) {
            gapBelow = Math.max(0, nextBounds.top - cur.bottom);
        }
    }

    let padBelow = 0;
    if (gapBelow > MIN_NEIGHBOR_GAP) {
        const nextIsBetter = Boolean(next?.classList.contains("wf-better-row"));
        const reserve = nextIsBetter
            ? Math.min(ROW_INSET_PAD, Math.ceil(gapBelow / 2))
            : Math.min(ROW_INSET_PAD, gapBelow - MIN_NEIGHBOR_GAP);
        const targetPad = cur.hasExtensionBelow ? REACTION_INSET_PAD : ROW_INSET_PAD;
        padBelow = Math.min(targetPad, Math.max(0, gapBelow - reserve));
    }

    return {
        topCss: `${Math.round(offsetTop - padTop)}px`,
        bottomCss: `${Math.round(offsetBottom - padBelow)}px`
    };
}

function clearRowHighlight(el: Element): void {
    el.classList.remove("wf-better-row");
    if (el instanceof HTMLElement) {
        el.style.removeProperty("--wf-row-top");
        el.style.removeProperty("--wf-row-bottom");
    }
}

export default definePlugin({
    id: "better-chat",
    name: "Better Chat",
    description:
        "Discord-style full-row highlight when someone replies or mentions you, plus double-click empty space beside a message to reply or edit.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "productivity",
    tags: ["discord", "reply", "edit", "mentions", "highlight", "chat"],
    searchTerms: ["better chat", "double click reply", "mention highlight", "quick edit", "discord"],
    permissions: ["ui", "messages:read"],

    settings: {
        highlightMentions: {
            type: "boolean",
            label: "Highlight replies & mentions across the row",
            hint: "Adds a soft accent tint and left edge bar when someone mentions you or replies to your message.",
            default: true
        },
        highlightIntensity: {
            type: "select",
            label: "Highlight brightness",
            parent: "highlightMentions",
            when: v => v.highlightMentions !== false,
            default: "medium",
            choices: [
                { value: "subtle", label: "Subtle" },
                { value: "medium", label: "Medium" },
                { value: "bold", label: "Bold" }
            ]
        },
        doubleClickAction: {
            type: "boolean",
            label: "Double-click empty space to reply or edit",
            hint: "Double-click next to a bubble to reply to others or edit your own message. Clicking inside text still selects words normally.",
            default: true
        },
        expiredOwnMessageAction: {
            type: "select",
            label: "When double-clicking your older message",
            hint: "Choose what happens if the message is past WhatsApp’s edit time window.",
            parent: "doubleClickAction",
            when: v => v.doubleClickAction !== false,
            default: "reply",
            choices: [
                { value: "reply", label: "Reply to it instead" },
                { value: "none", label: "Do nothing" }
            ]
        }
    },

    start(ctx) {
        let stopped = false;
        let rewriteStyle: ((css: string) => void) | undefined;
        const buildCss = () => {
            const key = String(
                ctx.settings.highlightIntensity || "medium"
            ) as keyof typeof HIGHLIGHT_INTENSITY;
            const alpha = HIGHLIGHT_INTENSITY[key] ?? HIGHLIGHT_INTENSITY.medium;
            return `
.wf-better-row {
    position: relative;
    z-index: 0;
}
.wf-better-row::before {
    content: "";
    position: absolute;
    inset: var(--wf-row-top, 0px) 0 var(--wf-row-bottom, 6px) 0;
    pointer-events: none;
    z-index: -1;
    background: color-mix(in srgb, var(--wf-green, var(--WDS-accent, #25d366)) ${Math.round(Number(alpha) * 100)}%, transparent) !important;
    box-shadow: inset 3px 0 0 var(--wf-green, var(--WDS-accent, #25d366));
    transition: background-color 140ms ease;
}
.wf-better-row:hover::before {
    background: color-mix(in srgb, var(--wf-green, var(--WDS-accent, #25d366)) ${Math.round((Number(alpha) + 0.04) * 100)}%, transparent) !important;
}
`;
        };
        rewriteStyle = ctx.style(buildCss()) ?? undefined;

        const scanHighlights = () => {
            if (stopped || typeof document === "undefined") return;
            const main = document.querySelector("#main");
            if (!main) return;
            if (ctx.settings.highlightMentions === false) {
                for (const el of main.querySelectorAll(".wf-better-row")) {
                    clearRowHighlight(el);
                }
                return;
            }
            const activeChat = (
                ctx.alias("chats") as
                    | { ChatCollection?: { getActive?: () => Record<string, unknown> } }
                    | undefined
            )?.ChatCollection?.getActive?.();
            const msgIndex = createChatMessageIndex(activeChat);
            const meIds = currentUserJids(ctx);

            // Phase 1: class updates only so geometry reads below never interleave with writes.
            const highlightedRows: HTMLElement[] = [];
            for (const bubble of main.querySelectorAll<HTMLElement>("div[data-id]")) {
                if (!isMessageBubble(bubble)) continue;
                const row = bubble.closest<HTMLElement>("[role='row']") ?? bubble;
                const domId = bubble.dataset.id || "";
                const model = findMessage(ctx, domId, activeChat, msgIndex);
                const own = model ? resolveMessageOwnership(ctx, model, domId).isOwn : false;
                const hit = Boolean(model && !own && isMentionOrReplyToMe(model, meIds));
                if (hit) {
                    row.classList.add("wf-better-row");
                    highlightedRows.push(row);
                } else if (row.classList.contains("wf-better-row")) {
                    clearRowHighlight(row);
                }
            }

            // Phase 2: batched geometry reads across highlighted rows and adjacent siblings.
            const insetWrites: Array<{ row: HTMLElement; topCss: string; bottomCss: string }> = [];
            for (const row of highlightedRows) {
                const insets = computeRowInsets(row);
                if (insets) insetWrites.push({ row, ...insets });
            }

            // Phase 3: batched CSS custom-property writes.
            for (const { row, topCss, bottomCss } of insetWrites) {
                if (row.style.getPropertyValue("--wf-row-top") !== topCss) {
                    row.style.setProperty("--wf-row-top", topCss);
                }
                if (row.style.getPropertyValue("--wf-row-bottom") !== bottomCss) {
                    row.style.setProperty("--wf-row-bottom", bottomCss);
                }
            }
        };

        ctx.listen(
            document,
            "dblclick",
            event => {
                if (stopped || ctx.settings.doubleClickAction === false) return;
                const target = event.target as HTMLElement | null;
                if (!target?.closest("#main")) return;
                if (target.closest(INTERACTIVE_TARGET_SELECTOR)) return;

                const row = target.closest<HTMLElement>("[role='row'], div[data-id]");
                const bubble = row?.matches("div[data-id]")
                    ? row
                    : row?.querySelector<HTMLElement>("div[data-id]");
                const domId = bubble?.dataset.id || "";
                if (!domId) return;

                const activeChat = (
                    ctx.alias("chats") as
                        | { ChatCollection?: { getActive?: () => Record<string, unknown> } }
                        | undefined
                )?.ChatCollection?.getActive?.();
                const msgIndex = createChatMessageIndex(activeChat);
                const msg = findMessage(ctx, domId, activeChat, msgIndex);
                if (!msg || !activeChat) return;

                const { unwrapped, isOwn } = resolveMessageOwnership(ctx, msg, domId);

                if (isOwn) {
                    const cap = ctx.module("WAWebMsgActionCapability") as
                        | { canEnterEditingFlow?: (m: unknown) => boolean }
                        | undefined;
                    const editFlow = ctx.module("WAWebMessageEditFlow.react") as
                        | { MessageEditFlow?: unknown; default?: unknown }
                        | undefined;
                    const modalMgr = ctx.module("WAWebModalManager") as
                        | { ModalManager?: { open?: (el: unknown) => void } }
                        | undefined;
                    const canEdit = Boolean(
                        safeCall(() => cap?.canEnterEditingFlow?.(unwrapped)) ||
                            safeCall(() => cap?.canEnterEditingFlow?.(msg))
                    );
                    if (canEdit && editFlow && modalMgr?.ModalManager?.open) {
                        const frontendGetters = ctx.module("WAWebFrontendMsgGetters") as
                            | { getSafeMsg?: (m: unknown) => unknown }
                            | undefined;
                        const flowMsg =
                            safeCall(() => frontendGetters?.getSafeMsg?.(unwrapped)) ??
                            (typeof unwrapped.unsafe === "function" ? unwrapped : msg);
                        const comp = (editFlow.MessageEditFlow ?? editFlow.default ?? editFlow) as (props: {
                            msg: unknown;
                        }) => unknown;
                        if (typeof comp === "function") {
                            modalMgr.ModalManager.open(h(comp as never, { msg: flowMsg }));
                            return;
                        }
                    }
                    if (ctx.settings.expiredOwnMessageAction === "none") return;
                }

                const handlers = ctx.module("WAWebMessageHandlers") as
                    | {
                          handleMessageReply?: (
                              chat: unknown,
                              m: unknown,
                              ep: unknown,
                              opts?: unknown
                          ) => void;
                      }
                    | undefined;
                if (typeof handlers?.handleMessageReply === "function") {
                    const epMod = ctx.module("WAWebWamEnumQuotedMessageUserJourneyEntryPoint") as
                        | { QUOTED_MESSAGE_USER_JOURNEY_ENTRY_POINT?: Record<string, unknown> }
                        | undefined;
                    const ep = epMod?.QUOTED_MESSAGE_USER_JOURNEY_ENTRY_POINT?.CONTEXT_MENU_REPLY_BUTTON ?? 0;
                    handlers.handleMessageReply(activeChat, msg, ep, { replyInPlace: true });
                }
            },
            { capture: true }
        );

        let timer: ReturnType<typeof setTimeout> | undefined;
        const scheduleScan = () => {
            if (stopped || timer !== undefined) return;
            timer = setTimeout(() => {
                timer = undefined;
                scanHighlights();
            }, 120);
        };
        if (typeof document !== "undefined") {
            ctx.observe?.(document.body, { childList: true, subtree: true }, records => {
                for (const rec of records) {
                    const target = rec.target as Element | null;
                    if (target?.closest?.("#main")) {
                        scheduleScan();
                        return;
                    }
                    for (const node of rec.addedNodes) {
                        if (node instanceof Element && (node.id === "main" || node.querySelector("#main"))) {
                            scheduleScan();
                            return;
                        }
                    }
                }
            });
        }
        if (typeof window !== "undefined") {
            ctx.listen(window, "resize", scheduleScan);
        }
        ctx.interval(scanHighlights, 2000);
        scanHighlights();

        rebuildCssHandle = () => {
            rewriteStyle?.(buildCss());
            scanHighlights();
        };

        ctx.dispose(() => {
            stopped = true;
            rebuildCssHandle = undefined;
            if (timer !== undefined) clearTimeout(timer);
            if (typeof document !== "undefined") {
                for (const el of document.querySelectorAll(".wf-better-row")) {
                    clearRowHighlight(el);
                }
            }
        });
    },

    settingsChanged() {
        rebuildCssHandle?.();
    }
});

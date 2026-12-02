import { definePlugin, h } from "@whatsforge/core";
import { currentUserJids } from "../shared/identity";
import { createChatMessageIndex, findMessage } from "../shared/message-model";
import { isMessageBubble, jidOf } from "../shared/safety";

const HIGHLIGHT_INTENSITY = {
    subtle: "0.07",
    medium: "0.12",
    bold: "0.19"
} as const;

const INTERACTIVE_TARGET_SELECTOR =
    "span.selectable-text, a, button, input, textarea, img, video, audio, [role='button'], [contenteditable='true'], .wf-rewind-action, .wf-otp-chip";

let rebuildCssHandle: (() => void) | undefined;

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
    background: color-mix(in srgb, var(--wf-green, var(--WDS-accent, #25d366)) ${Math.round(Number(alpha) * 100)}%, transparent) !important;
    box-shadow: inset 3px 0 0 var(--wf-green, var(--WDS-accent, #25d366));
    transition: background-color 140ms ease;
}
.wf-better-row:hover {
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
                    el.classList.remove("wf-better-row");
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

            for (const bubble of main.querySelectorAll<HTMLElement>("div[data-id]")) {
                if (!isMessageBubble(bubble)) continue;
                const row = bubble.closest<HTMLElement>("[role='row']") ?? bubble;
                const model = findMessage(ctx, bubble.dataset.id || "", activeChat, msgIndex);
                const hit = Boolean(model && isMentionOrReplyToMe(model, meIds));
                row.classList.toggle("wf-better-row", hit);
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
                const selection = typeof window !== "undefined" ? window.getSelection?.()?.toString() : "";
                if (selection && selection.trim().length > 0) return;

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

                const isOwn = msg.fromMe === true || domId.startsWith("true_");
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
                    if (cap?.canEnterEditingFlow?.(msg) && editFlow && modalMgr?.ModalManager?.open) {
                        const stateUtils = ctx.module("WAWebStateUtils") as
                            | { unproxy?: (m: unknown) => unknown }
                            | undefined;
                        const unwrapped = stateUtils?.unproxy?.(msg) ?? msg;
                        const comp = (editFlow.MessageEditFlow ?? editFlow.default ?? editFlow) as (props: {
                            msg: unknown;
                        }) => unknown;
                        if (typeof comp === "function") {
                            modalMgr.ModalManager.open(h(comp as never, { msg: unwrapped }));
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
        ctx.interval(scanHighlights, 2000);
        scanHighlights();

        rebuildCssHandle = () => rewriteStyle?.(buildCss());

        ctx.dispose(() => {
            stopped = true;
            rebuildCssHandle = undefined;
            if (timer !== undefined) clearTimeout(timer);
            if (typeof document !== "undefined") {
                for (const el of document.querySelectorAll(".wf-better-row")) {
                    el.classList.remove("wf-better-row");
                }
            }
        });
    },

    settingsChanged() {
        rebuildCssHandle?.();
    }
});

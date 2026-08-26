import { definePlugin, type PluginContext, SCOPE_OPTIONS } from "@whatsforge/core";
import { jidOf } from "../shared/safety";

/**
 * Ghost Mode & Stealth.
 *
 * WhatsApp broadcasts presence (typing, recording audio, online state) and read
 * receipts (blue ticks) automatically over the wire. This plugin wraps the
 * internal chat action modules to suppress those outgoing signals, giving you
 * complete stealth control.
 *
 * It also provides a discrete "Mark as Read" action in the chat header and
 * chat list row when manual read receipts are enabled.
 */
export default definePlugin({
    id: "ghost-mode",
    name: "Ghost mode & stealth",
    description: "Hide when you are typing, recording audio, or reading messages.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "privacy",
    tags: ["stealth", "presence", "privacy", "typing", "read receipts"],
    searchTerms: [
        "ghost",
        "typing",
        "recording",
        "blue ticks",
        "read receipts",
        "stealth",
        "invisible",
        "mark as read"
    ],
    permissions: ["ui", "presence:write", "messages:read"],
    accountRisk: "critical",
    caveat: "CRITICAL ACCOUNT-SAFETY WARNING: This changes presence/read-receipt behavior and has a low but non-zero account-risk. WhatsApp can change or enforce it server-side; phone activity can still send ticks. Disable it if WhatsApp reports an issue.",
    compatibility: ctx => {
        const presence = ctx.alias("presenceActions");
        const hasPresence = ["markComposing", "markRecording"].some(
            method => typeof presence?.[method] === "function"
        );
        if (!hasPresence) return "presence actions are unavailable; no stealth hooks are installed";
        if (ctx.settings.manualReadReceipts === true) {
            const unread = ctx.alias("unreadActions");
            const hasUnread = ["sendSeen", "sendSeenDebounced", "markSeen"].some(
                method => typeof unread?.[method] === "function"
            );
            if (!hasUnread) return "manual read-receipt actions are unavailable";
        }
        return true;
    },

    settings: {
        suppressTyping: {
            type: "boolean",
            label: "Hide 'typing…'",
            hint: "Other people won't see when you are drafting a message.",
            default: true
        },
        suppressAudioRecording: {
            type: "boolean",
            label: "Hide 'recording audio…'",
            hint: "Other people won't see when you hold the microphone.",
            default: true
        },
        manualReadReceipts: {
            type: "boolean",
            label: "Manual read receipts (Blue tick controller)",
            hint: "Never send blue checkmarks when opening chats. Adds a manual 'Mark as Read' button.",
            default: false
        },
        showInChatHeader: {
            type: "boolean",
            label: "Show 'Mark as Read' in chat header",
            hint: "Adds a double-tick button in the active conversation header.",
            default: true,
            when: values => values.manualReadReceipts === true
        },
        showInChatListRow: {
            type: "boolean",
            label: "Show 'Mark as Read' on chat list hover",
            hint: "Displays a double-tick action when hovering a conversation in the list.",
            default: true,
            when: values => values.manualReadReceipts === true
        },
        markOnSend: {
            type: "boolean",
            label: "Mark read automatically on send",
            hint: "Sends the read receipt when you send a reply in that conversation.",
            default: true,
            when: values => values.manualReadReceipts === true
        },
        ...SCOPE_OPTIONS
    },

    start(ctx) {
        hookPresenceActions(ctx);
        hookReadReceipts(ctx);
        markReadWhenYouReply(ctx);
        injectHeaderMarkReadButton(ctx);
        injectChatListMarkReadButtons(ctx);
        injectStyles(ctx);
    }
});

let manualSendTrigger = false;

/**
 * "Mark read automatically on send", without a hook on the send path.
 *
 * The obvious implementation wraps `addAndSendMsgToChat` — and that is what this
 * used to do, which put a permanent hook on every outgoing message for a feature
 * that only needs to know one happened. Watching the collection for a message
 * that came from us is the same signal with none of the reach.
 */
function markReadWhenYouReply(ctx: PluginContext): void {
    ctx.onMessage("added", msg => {
        if (ctx.settings.manualReadReceipts !== true || ctx.settings.markOnSend !== true) return;

        const id = msg.id as Record<string, unknown> | undefined;
        if (id?.fromMe !== true) return;

        const chat = id.remote ?? msg.to;
        if (chat && ctx.inScope(chat)) sendManualReadReceipt(ctx, chat);
    });
}

function hookPresenceActions(ctx: PluginContext): void {
    const presenceModule = ctx.alias("presenceActions");
    if (!presenceModule) {
        ctx.log.warn("presenceActions module did not resolve; typing suppression inactive");
        return;
    }

    // Wrap markComposing (typing...)
    if (typeof presenceModule.markComposing === "function") {
        ctx.wrap(
            presenceModule,
            "markComposing",
            (original, ...args) => {
                const chat = args[0];
                if (ctx.settings.suppressTyping === true && ctx.inScope(chat)) {
                    ctx.log.debug("suppressed markComposing");
                    return Promise.resolve();
                }
                return original(...args);
            },
            "presenceActions.markComposing"
        );
    }

    // Wrap markRecording (recording audio...)
    if (typeof presenceModule.markRecording === "function") {
        ctx.wrap(
            presenceModule,
            "markRecording",
            (original, ...args) => {
                const chat = args[0];
                if (ctx.settings.suppressAudioRecording === true && ctx.inScope(chat)) {
                    ctx.log.debug("suppressed markRecording");
                    return Promise.resolve();
                }
                return original(...args);
            },
            "presenceActions.markRecording"
        );
    }
}

function hookReadReceipts(ctx: PluginContext): void {
    // Not on `sendMessage`, which is the obvious guess and where this used to
    // look: `WAWebSendMsgChatAction` exports only addAndSendMsgToChat,
    // resendMsgToChat and addVoipCallLogMsgToChat. sendSeen and friends live on
    // WAWebUpdateUnreadChatAction, so every wrap here silently matched nothing
    // and manual read receipts did nothing at all.
    const unread = ctx.alias("unreadActions");
    if (!unread) {
        ctx.log.warn("unreadActions module did not resolve; manual read receipts inactive");
        return;
    }

    // sendSeenDebounced is the one WhatsApp actually calls when you open a chat;
    // the others are here because any of them reaching the socket sends a tick.
    for (const method of ["sendSeen", "sendSeenDebounced", "markSeen"]) {
        if (typeof unread[method] !== "function") continue;
        ctx.wrap(
            unread,
            method,
            (original, ...args) => {
                if (manualSendTrigger) return original(...args);
                const chat = args[0];
                if (ctx.settings.manualReadReceipts === true && ctx.inScope(chat)) {
                    ctx.log.debug(`suppressed automatic ${method}`);
                    return Promise.resolve();
                }
                return original(...args);
            },
            `unreadActions.${method}`
        );
    }
}

/**
 * Sends the receipts for one chat, on purpose.
 *
 * `manualSendTrigger` is a plain flag rather than a parameter because the wrap
 * above sits between us and the real function. It is safe as a module-level
 * boolean only because the call it guards is synchronous — the promise it returns
 * settles later, but the wrapper has already run by then.
 */
export function sendManualReadReceipt(ctx: PluginContext, chatOrJid: unknown): void {
    const unread = ctx.alias("unreadActions");
    if (!unread) return;

    const send = ["sendSeen", "markSeen", "sendSeenDebounced"].find(m => typeof unread[m] === "function");
    if (!send) {
        ctx.log.warn("no send-seen function on unreadActions; cannot mark this chat read");
        return;
    }

    manualSendTrigger = true;
    try {
        (unread[send] as (c: unknown) => unknown)(chatOrJid);
        ctx.log.debug(`sent read receipts via ${send}`);
    } catch (err) {
        ctx.log.error("failed to send manual read receipt", err);
    } finally {
        manualSendTrigger = false;
    }
}

const DOUBLE_CHECK_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="m18 7-8.5 8.5-4-4L4 13l5.5 5.5L20 8.5 18 7Zm-4.5 0-1.4 1.4 4.4 4.4L18 11.4 13.5 7Z"/></svg>`;

function injectHeaderMarkReadButton(ctx: PluginContext): void {
    const scan = () => {
        if (ctx.settings.manualReadReceipts !== true || ctx.settings.showInChatHeader !== true) {
            document.querySelector(".wf-mark-read-header-btn")?.remove();
            return;
        }

        const mainHeader = document.querySelector("#main header");
        if (!mainHeader || mainHeader.querySelector(".wf-mark-read-header-btn")) return;

        const actionContainer = mainHeader.querySelector("div:last-child");
        if (!actionContainer) return;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "wf-mark-read-header-btn";
        btn.setAttribute("aria-label", "Mark chat as read");
        btn.setAttribute("title", "Mark chat as read (send blue ticks)");
        btn.innerHTML = DOUBLE_CHECK_SVG;

        btn.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();

            const chats = ctx.alias("chats");
            const activeChat = (chats as Record<string, unknown> | undefined)?.ChatCollection;
            const current = (activeChat as { getActive?: () => unknown } | undefined)?.getActive?.();
            if (current) {
                sendManualReadReceipt(ctx, current);
                btn.classList.add("sent");
                setTimeout(() => btn.classList.remove("sent"), 1200);
            }
        });

        actionContainer.prepend(btn);
    };

    ctx.interval(scan, 1000);
}

function injectChatListMarkReadButtons(ctx: PluginContext): void {
    const scan = () => {
        const rows = document.querySelectorAll<HTMLElement>("#pane-side [role='listitem']");
        if (ctx.settings.manualReadReceipts !== true || ctx.settings.showInChatListRow !== true) {
            document.querySelectorAll(".wf-mark-read-row-btn").forEach(button => {
                button.remove();
            });
            return;
        }

        const chats = ctx.alias("chats") as
            | { ChatCollection?: { get?: (id: string) => unknown } }
            | undefined;
        for (const row of rows) {
            if (row.querySelector(".wf-mark-read-row-btn")) continue;
            const rowId =
                row.getAttribute("data-id") || row.querySelector("[data-id]")?.getAttribute("data-id") || "";
            const jid = jidOf(rowId);
            if (!jid) continue;

            const button = document.createElement("button");
            button.type = "button";
            button.className = "wf-mark-read-row-btn";
            button.setAttribute("aria-label", "Mark chat as read");
            button.title = "Mark chat as read (send blue ticks)";
            button.innerHTML = DOUBLE_CHECK_SVG;
            button.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                const target = chats?.ChatCollection?.get?.(jid) ?? jid;
                sendManualReadReceipt(ctx, target);
                button.classList.add("sent");
                setTimeout(() => button.classList.remove("sent"), 1200);
            });

            const host = row.querySelector<HTMLElement>("[role='gridcell']:last-child") ?? row;
            host.append(button);
        }
    };

    ctx.interval(scan, 1000);
    ctx.dispose(() => {
        document.querySelectorAll(".wf-mark-read-row-btn").forEach(button => {
            button.remove();
        });
    });
}

function injectStyles(ctx: PluginContext): void {
    ctx.dispose(() => {
        manualSendTrigger = false;
        document.querySelectorAll(".wf-mark-read-header-btn").forEach(button => {
            button.remove();
        });
    });
    ctx.style(`
.wf-mark-read-header-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--text-secondary, #8696a0);
    cursor: pointer;
    transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1), color 120ms ease, background-color 120ms ease;
    margin-right: 4px;
}
.wf-mark-read-header-btn:hover {
    color: var(--primary, #00a884);
    background: var(--background-default-hover, rgba(255, 255, 255, 0.08));
}
.wf-mark-read-header-btn:active {
    transform: scale(0.95);
}
.wf-mark-read-header-btn.sent {
    color: var(--primary, #00a884);
    animation: wf-mark-read-pulse 400ms cubic-bezier(0.16, 1, 0.3, 1);
}
.wf-mark-read-row-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    margin-left: 4px;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--text-secondary, #8696a0);
    cursor: pointer;
    opacity: 0;
    transition: opacity 120ms ease, color 120ms ease, background-color 120ms ease;
}
[role="listitem"]:hover .wf-mark-read-row-btn,
.wf-mark-read-row-btn:focus-visible { opacity: 1; }
.wf-mark-read-row-btn:hover { color: var(--primary, #00a884); background: var(--background-default-hover, rgba(255,255,255,0.08)); }
.wf-mark-read-row-btn.sent { color: var(--primary, #00a884); }
@keyframes wf-mark-read-pulse {
    0% { transform: scale(0.95); }
    50% { transform: scale(1.15); }
    100% { transform: scale(1); }
}
`);
}

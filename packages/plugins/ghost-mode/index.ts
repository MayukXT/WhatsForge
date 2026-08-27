import { definePlugin, type PluginContext, SCOPE_OPTIONS } from "@whatsforge/core";
import { jidOf } from "../shared/safety";
import { chatJidFromRow, chatModelFromRow } from "../shared/surfaces";

/**
 * Ghost Mode & Stealth.
 *
 * WhatsApp broadcasts presence (typing, recording audio, online state) and read
 * receipts (blue ticks) automatically over the wire. This plugin wraps the
 * internal chat action modules to suppress those outgoing signals, giving you
 * complete stealth control.
 *
 * It also provides a discrete "Mark as Read" action in the unread slot of a
 * chat-list row when manual read receipts are enabled. Keeping the action in
 * the list avoids changing the active conversation header and makes the target
 * unambiguous.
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
    caveat: "CRITICAL ACCOUNT-SAFETY WARNING: This changes presence/read-receipt behavior and has a low but non-zero risk of account restriction or ban. WhatsApp can change or enforce it server-side; phone activity can still send ticks. Disable it if WhatsApp reports an issue.",
    compatibility: ctx => {
        const presence = ctx.alias("presenceActions");
        // WhatsApp lazy-loads presence modules. An unresolved alias is
        // transient; start safely and let the retrying installer bind it when
        // the user first opens a composer or recorder.
        if (presence) {
            const hasPresence = ["markComposing", "markRecording"].some(
                method => typeof presence[method] === "function"
            );
            if (!hasPresence) return "presence actions are unavailable; no stealth hooks are installed";
        }
        if (ctx.settings.manualReadReceipts === true) {
            const unread = ctx.alias("unreadActions");
            if (unread) {
                const hasUnread = ["sendSeen", "sendSeenDebounced", "markSeen"].some(
                    method => typeof unread[method] === "function"
                );
                if (!hasUnread) return "manual read-receipt actions are unavailable";
            }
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
        showInChatListRow: {
            type: "boolean",
            label: "Show 'Mark as Read' on chat list hover",
            hint: "Displays a double-tick action when hovering a conversation in the list.",
            default: true,
            parent: "manualReadReceipts",
            when: values => values.manualReadReceipts === true
        },
        keepUnreadAfterViewing: {
            type: "boolean",
            label: "Keep chats unread while receipts are held",
            hint: "Keeps the green unread count after you view a chat; it never sends a read receipt.",
            default: true,
            parent: "manualReadReceipts",
            when: values => values.manualReadReceipts === true
        },
        markOnSend: {
            type: "boolean",
            label: "Mark read automatically on send",
            hint: "Sends the read receipt when you send a reply in that conversation.",
            default: true,
            parent: "manualReadReceipts",
            when: values => values.manualReadReceipts === true
        },
        ...SCOPE_OPTIONS
    },

    start(ctx) {
        ghostModeActive = true;
        ctx.dispose(() => {
            ghostModeActive = false;
        });
        const bindings = new WeakMap<object, Set<string>>();
        const installHooks = () => {
            hookPresenceActions(ctx, bindings);
            hookReadReceipts(ctx, bindings);
        };
        installHooks();
        // Presence/read modules are often registered only after the first
        // relevant WhatsApp surface is opened. Retrying is cheap, idempotent,
        // and means startup order cannot permanently disable a plugin.
        ctx.interval(installHooks, 1000);
        markReadWhenYouReply(ctx);
        injectChatListMarkReadButtons(ctx);
        injectStyles(ctx);
    },

    stop() {
        // The core teardown removes hooks/listeners as well. This extra gate is
        // intentional: if WhatsApp swaps a private module object between start
        // and stop, an old dispatcher cannot keep suppressing receipts.
        ghostModeActive = false;
    }
});

let manualSendTrigger = false;
let ghostModeActive = false;
const locallyReadWhileHeld = new Set<string>();

function jidForChat(value: unknown): string {
    if (typeof value === "string") return jidOf(value);
    if (!value || typeof value !== "object") return "";
    const object = value as Record<string, unknown>;
    return jidOf(value) || jidOf(object.id) || jidOf(object.remote);
}

function chatActionTarget(ctx: PluginContext, value: unknown): unknown {
    const jid = jidForChat(value);
    if (!jid) return value;

    const chats = ctx.alias("chats") as { ChatCollection?: { get?: (id: string) => unknown } } | undefined;
    return chats?.ChatCollection?.get?.(jid) ?? value ?? jid;
}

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
        if (!ghostModeActive) return;
        if (ctx.settings.manualReadReceipts !== true || ctx.settings.markOnSend !== true) return;

        const id = msg.id as Record<string, unknown> | undefined;
        if (id?.fromMe !== true) return;

        const chat = id.remote ?? msg.to;
        if (chat && ctx.inScope(chat)) sendManualReadReceipt(ctx, chat);
    });
}

function hookPresenceActions(ctx: PluginContext, bindings: WeakMap<object, Set<string>>): void {
    const presenceModule = ctx.alias("presenceActions");
    if (!presenceModule) {
        ctx.log.debug("presenceActions module is not loaded yet; typing suppression will retry");
        return;
    }

    const bound = bindings.get(presenceModule) ?? new Set<string>();
    bindings.set(presenceModule, bound);

    // Wrap markComposing (typing...)
    if (typeof presenceModule.markComposing === "function" && !bound.has("markComposing")) {
        ctx.wrap(
            presenceModule,
            "markComposing",
            (original, ...args) => {
                if (!ghostModeActive) return original(...args);
                const chat = args[0];
                if (ctx.settings.suppressTyping === true && ctx.inScope(chat)) {
                    ctx.log.debug("suppressed markComposing");
                    return Promise.resolve();
                }
                return original(...args);
            },
            "presenceActions.markComposing"
        );
        bound.add("markComposing");
    }

    // Wrap markRecording (recording audio...)
    if (typeof presenceModule.markRecording === "function" && !bound.has("markRecording")) {
        ctx.wrap(
            presenceModule,
            "markRecording",
            (original, ...args) => {
                if (!ghostModeActive) return original(...args);
                const chat = args[0];
                if (ctx.settings.suppressAudioRecording === true && ctx.inScope(chat)) {
                    ctx.log.debug("suppressed markRecording");
                    return Promise.resolve();
                }
                return original(...args);
            },
            "presenceActions.markRecording"
        );
        bound.add("markRecording");
    }
}

function hookReadReceipts(ctx: PluginContext, bindings: WeakMap<object, Set<string>>): void {
    // Not on `sendMessage`, which is the obvious guess and where this used to
    // look: `WAWebSendMsgChatAction` exports only addAndSendMsgToChat,
    // resendMsgToChat and addVoipCallLogMsgToChat. sendSeen and friends live on
    // WAWebUpdateUnreadChatAction, so every wrap here silently matched nothing
    // and manual read receipts did nothing at all.
    const unread = ctx.alias("unreadActions");
    if (!unread) {
        ctx.log.debug("unreadActions module is not loaded yet; read-receipt suppression will retry");
        return;
    }

    const bound = bindings.get(unread) ?? new Set<string>();
    bindings.set(unread, bound);

    // sendSeenDebounced is the one WhatsApp actually calls when you open a chat;
    // the others are here because any of them reaching the socket sends a tick.
    for (const method of ["sendSeen", "sendSeenDebounced", "markSeen"]) {
        if (typeof unread[method] !== "function" || bound.has(method)) continue;
        ctx.wrap(
            unread,
            method,
            (original, ...args) => {
                if (!ghostModeActive) return original(...args);
                if (manualSendTrigger) return original(...args);
                const chat = args[0];
                if (ctx.settings.manualReadReceipts === true && ctx.inScope(chat)) {
                    const jid = jidForChat(chat);
                    if (jid && ctx.settings.keepUnreadAfterViewing === false) {
                        // WhatsApp's public action is all-or-nothing: the same
                        // call that clears its local unread state also sends the
                        // receipt. Keep the native call suppressed and hide only
                        // the local badge when the user explicitly asks for it.
                        // No model mutation or private socket call is attempted.
                        locallyReadWhileHeld.add(jid);
                    }
                    ctx.log.debug(`suppressed automatic ${method}`);
                    return Promise.resolve();
                }
                return original(...args);
            },
            `unreadActions.${method}`
        );
        bound.add(method);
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
export function sendManualReadReceipt(ctx: PluginContext, chatOrJid: unknown): boolean {
    if (!ghostModeActive) return false;
    const unread = ctx.alias("unreadActions");
    if (!unread) return false;

    const send = ["sendSeen", "markSeen", "sendSeenDebounced"].find(m => typeof unread[m] === "function");
    if (!send) {
        ctx.log.warn("no send-seen function on unreadActions; cannot mark this chat read");
        return false;
    }

    const target = chatActionTarget(ctx, chatOrJid);
    const jid = jidForChat(target) || jidForChat(chatOrJid);
    if (!target && !jid) return false;

    manualSendTrigger = true;
    try {
        (unread[send] as (this: unknown, c: unknown) => unknown).call(unread, target || jid);
        if (jid) locallyReadWhileHeld.delete(jid);
        ctx.log.debug(`sent read receipts via ${send}`);
        return true;
    } catch (err) {
        ctx.log.error("failed to send manual read receipt", err);
        return false;
    } finally {
        manualSendTrigger = false;
    }
}

const DOUBLE_CHECK_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="m18 7-8.5 8.5-4-4L4 13l5.5 5.5L20 8.5 18 7Zm-4.5 0-1.4 1.4 4.4 4.4L18 11.4 13.5 7Z"/></svg>`;

function injectChatListMarkReadButtons(ctx: PluginContext): void {
    const scan = () => {
        const rows = document.querySelectorAll<HTMLElement>("#pane-side [role='row']");
        if (ctx.settings.manualReadReceipts !== true || ctx.settings.showInChatListRow !== true) {
            document.querySelectorAll(".wf-mark-read-row-btn").forEach(button => {
                button.remove();
            });
            document.querySelectorAll(".wf-mark-read-slot-host, .wf-local-read").forEach(element => {
                element.classList.remove("wf-mark-read-slot-host", "wf-local-read");
            });
            document.querySelectorAll(".wf-mark-read-ready").forEach(element => {
                element.classList.remove("wf-mark-read-ready");
            });
            return;
        }

        for (const row of rows) {
            const unreadBadge = row.querySelector<HTMLElement>("[data-testid='icon-unread-count']");
            const jid = chatJidFromRow(row);
            row.classList.toggle("wf-local-read", Boolean(jid && locallyReadWhileHeld.has(jid)));
            row.classList.toggle("wf-mark-read-ready", Boolean(unreadBadge && jid));

            // The action deliberately lives beside an existing unread count.
            // This keeps the list quiet and makes it impossible to mark the
            // wrong row after WhatsApp virtualizes or reorders the list.
            if (!unreadBadge || !jid) {
                row.querySelector(".wf-mark-read-row-btn")?.remove();
                continue;
            }

            if (row.querySelector(".wf-mark-read-row-btn")) continue;

            const button = document.createElement("button");
            button.type = "button";
            button.className = "wf-mark-read-row-btn";
            button.setAttribute("aria-label", "Mark chat as read and send blue ticks");
            button.title = "Mark chat as read (send blue ticks)";
            button.innerHTML = DOUBLE_CHECK_SVG;
            button.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                const target = chatModelFromRow(row) ?? jid;
                const sent = sendManualReadReceipt(ctx, target);
                button.classList.toggle("sent", sent);
                button.classList.toggle("failed", !sent);
                button.title = sent
                    ? "Read receipt sent"
                    : "Could not mark this chat as read — WhatsApp action unavailable";
                setTimeout(() => {
                    button.classList.remove("sent", "failed");
                    button.title = "Mark chat as read (send blue ticks)";
                }, 1600);
            });

            const host = unreadBadge.parentElement ?? row;
            host.classList.add("wf-mark-read-slot-host");
            host.append(button);
        }
    };

    ctx.interval(scan, 1000);
    ctx.dispose(() => {
        locallyReadWhileHeld.clear();
        document.querySelectorAll(".wf-mark-read-row-btn").forEach(button => {
            button.remove();
        });
        document.querySelectorAll(".wf-mark-read-slot-host, .wf-local-read").forEach(element => {
            element.classList.remove("wf-mark-read-slot-host", "wf-local-read");
        });
        document.querySelectorAll(".wf-mark-read-ready").forEach(element => {
            element.classList.remove("wf-mark-read-ready");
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
.wf-mark-read-row-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    position: absolute;
    inset: 50% 0 auto auto;
    transform: translateY(-50%);
    border: none;
    border-radius: 50%;
    background: var(--background-default, #202c33);
    color: var(--text-secondary, #8696a0);
    cursor: pointer;
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease, color 120ms ease, background-color 120ms ease, transform 120ms ease;
    z-index: 1;
}
#pane-side [role="row"] [data-testid="icon-unread-count"] { transition: visibility 120ms ease; }
#pane-side [role="row"].wf-mark-read-ready:hover .wf-mark-read-row-btn,
#pane-side [role="row"].wf-mark-read-ready:focus-within .wf-mark-read-row-btn,
.wf-mark-read-row-btn:focus-visible {
    opacity: 1;
    pointer-events: auto;
}
#pane-side [role="row"].wf-mark-read-ready:hover [data-testid="icon-unread-count"],
#pane-side [role="row"].wf-mark-read-ready:focus-within [data-testid="icon-unread-count"],
#pane-side [role="row"].wf-local-read [data-testid="icon-unread-count"] { visibility: hidden; }
.wf-mark-read-slot-host {
    position: relative;
    min-width: 28px;
    min-height: 28px;
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
}
.wf-mark-read-row-btn:hover { color: var(--primary, #00a884); background: var(--background-default-hover, rgba(255,255,255,0.08)); }
.wf-mark-read-row-btn.sent { color: var(--primary, #00a884); animation: wf-mark-read-pulse 400ms cubic-bezier(0.16, 1, 0.3, 1); }
.wf-mark-read-row-btn.failed { color: var(--wds-cool-gray-negative, #ea4335); }
@keyframes wf-mark-read-pulse {
    0% { transform: scale(0.95); }
    50% { transform: scale(1.15); }
    100% { transform: scale(1); }
}
@media (prefers-reduced-motion: reduce) {
    .wf-mark-read-row-btn { transition: none; }
    .wf-mark-read-row-btn.sent { animation: none; }
}
`);
}

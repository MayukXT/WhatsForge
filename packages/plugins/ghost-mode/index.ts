import { definePlugin, isRecentIncoming, type PluginContext, SCOPE_OPTIONS } from "@whatsforge/core";
import { jidOf } from "../shared/safety";
import {
    chatJidFromRow,
    chatModelFromRow,
    chatRowIdentity,
    receiptChatRows,
    rectInHost
} from "../shared/surfaces";
import { hookJumpCount } from "./jump-count";
import { type LocalReading, pendingMentionIds, pendingMessageIds, startLocalReading } from "./local-reading";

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
            if (unread && typeof unread.sendSeen !== "function")
                return "manual read-receipt action is unavailable";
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
            label: "Show locally read messages in yellow",
            hint: "Reading through a message marks it and earlier messages locally. Green shows what remains; yellow shows receipts held. Your position is saved.",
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
        ctx.onModule?.("WAWebPresenceChatAction", () => installHooks());
        ctx.onModule?.("WAWebUpdateUnreadChatAction", () => installHooks());
        ctx.onModule?.("WAWebMarkPlayedMsgAction", () => installHooks());
        ctx.onModule?.("WAWebSendPlayedReceiptJob", () => installHooks());
        ctx.onModule?.("WAWebContactStatusBridge", () => installHooks());
        ctx.onModule?.("WAWebSendReadReceiptJob", () => installHooks());
        // Presence/read modules are often registered only after the first
        // relevant WhatsApp surface is opened. Retrying is cheap, idempotent,
        // and means startup order cannot permanently disable a plugin.
        ctx.interval(() => {
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            installHooks();
        }, 2000);
        markReadWhenYouReply(ctx);
        let syncSidebar: (() => void) | undefined;
        let syncJumpCount: (() => void) | undefined;
        const reading = startLocalReading(ctx, () => {
            syncJumpCount?.();
            syncSidebar?.();
        });
        localReading = reading.ledger;
        ctx.dispose(() => {
            localReading = undefined;
            syncSidebar = undefined;
            syncJumpCount = undefined;
        });
        syncSidebar = injectChatListMarkReadButtons(ctx, reading.ledger);
        syncJumpCount = hookJumpCount(ctx, reading.ledger);
        injectStyles(ctx);
    },

    stop() {
        // The core teardown removes hooks/listeners as well. This extra gate is
        // intentional: if WhatsApp swaps a private module object between start
        // and stop, an old dispatcher cannot keep suppressing receipts.
        ghostModeActive = false;
    }
});

const manualSendTargets = new Set<string>();
let ghostModeActive = false;
let localReading: (() => LocalReading) | undefined;

function jidForChat(value: unknown): string {
    if (typeof value === "string") return jidOf(value);
    if (!value || typeof value !== "object") return "";
    const object = value as Record<string, unknown>;
    return jidOf(value) || jidOf(object.id) || jidOf(object.remote) || jidOf(object.chat);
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
    const started = Date.now();
    ctx.onMessage("added", msg => {
        if (!ghostModeActive) return;
        if (ctx.settings.manualReadReceipts !== true || ctx.settings.markOnSend !== true) return;

        const id = msg.id as Record<string, unknown> | undefined;
        if (id?.fromMe !== true) return;
        if (msg.local !== true) return;
        if (!isRecentIncoming(msg, started)) return;

        const chat = id.remote ?? msg.to ?? msg.chat;
        const target = chat ? chatActionTarget(ctx, chat) : undefined;
        if (target && ctx.inScope(target)) void sendManualReadReceipt(ctx, target);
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

function wrapManualReceiptTarget(
    ctx: PluginContext,
    bindings: WeakMap<object, Set<string>>,
    mod: Record<string, unknown> | undefined,
    modLabel: string,
    methods: readonly string[],
    chatExtractor: (args: unknown[]) => unknown
): void {
    if (!mod) return;
    const bound = bindings.get(mod) ?? new Set<string>();
    bindings.set(mod, bound);
    for (const method of methods) {
        if (typeof mod[method] !== "function" || bound.has(method)) continue;
        ctx.wrap(
            mod,
            method,
            (original, ...args) => {
                if (!ghostModeActive) return original(...args);
                const subject = chatExtractor(args);
                const chat = subject ? chatActionTarget(ctx, subject) : undefined;
                const jid = jidForChat(chat ?? subject);
                if (jid && manualSendTargets.has(jid)) return original(...args);
                if (ctx.settings.manualReadReceipts === true && ctx.inScope(chat ?? subject)) {
                    ctx.log.debug(`suppressed automatic ${modLabel}.${method}`);
                    return Promise.resolve();
                }
                return original(...args);
            },
            `${modLabel}.${method}`
        );
        bound.add(method);
    }
}

function receiptSubjectFromValue(value: unknown): unknown {
    if (!value || typeof value !== "object") return value;
    const rec = value as Record<string, unknown>;
    if (rec.chat) return rec.chat;
    if (rec.msg) return receiptSubjectFromValue(rec.msg);
    const msgId = rec.id as Record<string, unknown> | undefined;
    return msgId?.remote ?? rec.remote ?? rec.chatWid ?? rec.wid ?? rec.jid ?? value;
}

function receiptSubjectFromArgs(args: unknown[]): unknown {
    return receiptSubjectFromValue(args[0]);
}

function hookReadReceipts(ctx: PluginContext, bindings: WeakMap<object, Set<string>>): void {
    // Not on `sendMessage`, which is the obvious guess and where this used to
    // look: `WAWebSendMsgChatAction` exports only addAndSendMsgToChat,
    // resendMsgToChat and addVoipCallLogMsgToChat. sendSeen and friends live on
    // WAWebUpdateUnreadChatAction, so every wrap here silently matched nothing
    // and manual read receipts did nothing at all.
    // markSeen applies incoming read-status sync; blocking it leaves this device
    // stale after the phone reads a chat. Only the send actions emit receipts.
    const unread = ctx.alias("unreadActions");
    if (!unread) {
        ctx.log.debug("unreadActions module is not loaded yet; read-receipt suppression will retry");
    } else {
        wrapManualReceiptTarget(
            ctx,
            bindings,
            unread,
            "unreadActions",
            ["sendSeen", "sendSeenDebounced"],
            args => readActionChat(args[0])
        );
    }

    const markPlayedMod = (ctx.alias("markPlayedAction") ?? ctx.module?.("WAWebMarkPlayedMsgAction")) as
        | Record<string, unknown>
        | undefined;
    wrapManualReceiptTarget(
        ctx,
        bindings,
        markPlayedMod,
        "markPlayedAction",
        ["markPlayed"],
        receiptSubjectFromArgs
    );

    const playedJobMod = (ctx.alias("playedReceiptJob") ?? ctx.module?.("WAWebSendPlayedReceiptJob")) as
        | Record<string, unknown>
        | undefined;
    if (playedJobMod) {
        const playedMethods = Object.keys(playedJobMod).filter(
            k => /^(?:sendPlayed|markPlayed)/.test(k) && typeof playedJobMod[k] === "function"
        );
        wrapManualReceiptTarget(
            ctx,
            bindings,
            playedJobMod,
            "playedReceiptJob",
            playedMethods,
            receiptSubjectFromArgs
        );
    }

    const statusBridgeMod = (ctx.alias("statusBridge") ?? ctx.module?.("WAWebContactStatusBridge")) as
        | Record<string, unknown>
        | undefined;
    wrapManualReceiptTarget(
        ctx,
        bindings,
        statusBridgeMod,
        "statusBridge",
        ["sendReadStatus"],
        receiptSubjectFromArgs
    );

    const readReceiptJobMod = (ctx.alias("readReceiptJob") ?? ctx.module?.("WAWebSendReadReceiptJob")) as
        | Record<string, unknown>
        | undefined;
    wrapManualReceiptTarget(
        ctx,
        bindings,
        readReceiptJobMod,
        "readReceiptJob",
        ["markStatusRead"],
        receiptSubjectFromArgs
    );
}

/**
 * Matches the argument envelope used by WhatsApp's own read action callers.
 *
 * On the current desktop build `sendSeen` and `sendSeenDebounced` do not take a
 * chat model directly. They receive `{ chat, threadId }`; passing the model
 * itself is accepted by JavaScript but silently leaves both the local unread
 * count and the outgoing receipt unchanged.
 */
export function readActionArgs(chat: unknown): { chat: unknown; threadId: null } | undefined {
    return chat ? { chat, threadId: null } : undefined;
}

function readActionChat(value: unknown): unknown {
    if (!value || typeof value !== "object") return value;
    return (value as Record<string, unknown>).chat ?? value;
}

/**
 * Sends the receipts for one chat, on purpose.
 *
 * The target JID stays allow-listed until WhatsApp's promise settles. That lets
 * any nested native read action for this chat finish while unrelated chats stay
 * protected from automatic receipts.
 */
export async function sendManualReadReceipt(ctx: PluginContext, chatOrJid: unknown): Promise<boolean> {
    if (!ghostModeActive) return false;
    const unread = ctx.alias("unreadActions");
    if (!unread) return false;

    if (typeof unread.sendSeen !== "function") {
        ctx.log.warn("sendSeen is unavailable on unreadActions; cannot mark this chat read");
        return false;
    }

    const target = chatActionTarget(ctx, chatOrJid);
    const jid = jidForChat(target) || jidForChat(chatOrJid);
    if (!target || !jid || manualSendTargets.has(jid)) return false;
    const args = readActionArgs(target);
    if (!args) return false;

    manualSendTargets.add(jid);
    const observed = [...(localReading?.().snapshot(jid) ?? []), ...(localReading?.().mentions(jid) ?? [])];
    const before = (target as Record<string, unknown>).unreadCount;
    try {
        const result = (unread.sendSeen as (this: unknown, c: unknown) => unknown).call(unread, args);
        await result;
        const remaining = (target as Record<string, unknown>).unreadCount;
        if (
            typeof before === "number" &&
            before > 0 &&
            typeof remaining === "number" &&
            remaining >= before
        ) {
            ctx.log.warn("read action completed without reducing unread messages; receipts may be pending");
            return false;
        }
        localReading?.().acknowledge(jid, observed);
        localReading?.().save();
        ctx.log.debug("sent read receipts via sendSeen");
        return true;
    } catch (err) {
        ctx.log.error("failed to send manual read receipt", err);
        return false;
    } finally {
        manualSendTargets.delete(jid);
    }
}

const DOUBLE_CHECK_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 12 4 4L17 6m-5 10L22 6"/></svg>`;

function injectChatListMarkReadButtons(ctx: PluginContext, ledger: () => LocalReading): () => void {
    let stopped = false;
    let scanning = false;
    let observedPane: Element | null = null;
    let paneObserver: MutationObserver | undefined;
    let queued = false;
    let hasRenderedDecorations = false;

    const cleanupAll = () => {
        if (!hasRenderedDecorations) return;
        hasRenderedDecorations = false;
        document.querySelectorAll(".wf-local-count, .wf-local-mention").forEach(badge => {
            badge.remove();
        });
        document.querySelectorAll(".wf-reading-count").forEach(row => {
            row.classList.remove("wf-reading-count");
            row.removeAttribute("data-wf-reading-kind");
            row.removeAttribute("data-wf-mention-kind");
        });
        document.querySelectorAll(".wf-mark-read-row-btn").forEach(button => {
            button.remove();
        });
        document.querySelectorAll<HTMLElement>(".wf-mark-read-slot-host, .wf-local-read").forEach(element => {
            releaseActionHost(element);
            element.classList.remove("wf-local-read");
        });
        document.querySelectorAll(".wf-mark-read-ready, .wf-mark-read-active").forEach(element => {
            element.classList.remove("wf-mark-read-ready", "wf-mark-read-active");
        });
    };

    const scheduleScan = () => {
        if (stopped || scanning || queued) return;
        queued = true;
        const run = () => {
            queued = false;
            if (!stopped) scan();
        };
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(run);
        } else {
            queueMicrotask(run);
        }
    };

    const ensurePaneObserver = () => {
        if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
        const pane = document.querySelector("#pane-side");
        if (pane === observedPane) return;
        paneObserver?.disconnect();
        paneObserver = undefined;
        observedPane = pane;
        if (!pane || stopped) return;
        try {
            paneObserver = new MutationObserver(records => {
                if (stopped || scanning) return;
                for (const rec of records) {
                    const target = rec.target instanceof Element ? rec.target : rec.target.parentElement;
                    if (target?.closest(".wf-local-count, .wf-local-mention, .wf-mark-read-row-btn")) {
                        continue;
                    }
                    scheduleScan();
                    return;
                }
            });
            paneObserver.observe(pane, { childList: true, subtree: true, characterData: true });
        } catch {
            paneObserver = undefined;
        }
    };

    const scan = () => {
        if (stopped || scanning) return;
        scanning = true;
        try {
            ensurePaneObserver();
            if (ctx.settings.manualReadReceipts !== true) {
                cleanupAll();
                return;
            }

            const rows = receiptChatRows();
            const activeJid = activeChatJid(ctx);
            const chatsCollection = (ctx.alias("chats") as any)?.ChatCollection;
            const getters = ctx.alias("msgGetters") as Record<string, any> | undefined;
            const hostsToPrepare = new Set<HTMLElement>();
            const pendingPositions: Array<{ element: HTMLElement; badge: HTMLElement; host: HTMLElement }> =
                [];
            let anyLedgerChanged = false;

            for (const row of rows) {
                const unreadBadge = row.querySelector<HTMLElement>("[data-testid='icon-unread-count']");
                const hadDecoration =
                    row.classList.contains("wf-mark-read-ready") ||
                    row.classList.contains("wf-reading-count") ||
                    row.classList.contains("wf-mark-read-active");
                // Most sidebar rows are already read and undecorated; skip React fiber walks on them.
                if (!unreadBadge && !hadDecoration) continue;

                const identity = chatRowIdentity(row);
                const jid = identity.jid;
                const model = identity.model ?? chatsCollection?.get?.(jid);
                const inScope = Boolean(jid && ctx.inScope(model ?? jid));
                row.classList.toggle("wf-mark-read-ready", Boolean(unreadBadge && jid));
                row.classList.toggle("wf-mark-read-active", Boolean(jid && activeJid && jid === activeJid));

                // The action deliberately lives beside an existing unread count.
                // This keeps the list quiet and makes it impossible to mark the
                // wrong row after WhatsApp virtualizes or reorders the list.
                if (!unreadBadge || !inScope) {
                    if (hadDecoration) {
                        row.querySelectorAll(".wf-local-count, .wf-local-mention").forEach(badge => {
                            badge.remove();
                        });
                        row.classList.remove("wf-reading-count");
                        delete row.dataset.wfReadingKind;
                        delete row.dataset.wfMentionKind;
                        row.querySelector(".wf-mark-read-row-btn")?.remove();
                        const slotHost = row.querySelector<HTMLElement>(".wf-mark-read-slot-host");
                        if (slotHost) releaseActionHost(slotHost);
                    }
                    continue;
                }

                const host = unreadBadge.parentElement;
                if (!host) continue;
                hasRenderedDecorations = true;
                hostsToPrepare.add(host);

                const nativeCount = Number(
                    model?.unreadCount ?? unreadBadge.textContent?.replace(/[^0-9]/g, "")
                );
                if (
                    Number.isInteger(nativeCount) &&
                    nativeCount > 0 &&
                    ctx.settings.keepUnreadAfterViewing !== false
                ) {
                    const pending = model ? pendingMessageIds(model, getters?.getIsUnreadType) : [];
                    const captured = model
                        ? ledger().rememberMentions(jid, pendingMentionIds(model, pending))
                        : false;
                    const reconciled = model ? ledger().reconcile(jid, nativeCount, pending) : false;
                    if (captured || reconciled) anyLedgerChanged = true;
                    const state = ledger().counts(jid, nativeCount);
                    let count = row.querySelector<HTMLElement>(".wf-local-count");
                    if (!count) {
                        count = document.createElement("span");
                        count.className = "wf-local-count";
                        host.append(count);
                    } else if (count.parentElement !== host) {
                        host.append(count);
                    }
                    const nextText = String(state.count);
                    if (count.textContent !== nextText) count.textContent = nextText;
                    if (count.dataset.kind !== state.kind) count.dataset.kind = state.kind;
                    const nextLabel = `${state.count} ${state.kind === "unseen" ? "messages not read locally" : "messages read locally; receipts not sent"}`;
                    if (count.getAttribute("aria-label") !== nextLabel) {
                        count.setAttribute("aria-label", nextLabel);
                        count.title = nextLabel;
                    }
                    if (!row.classList.contains("wf-reading-count")) row.classList.add("wf-reading-count");
                    if (row.dataset.wfReadingKind !== state.kind) row.dataset.wfReadingKind = state.kind;
                    const mentions = ledger().mentions(jid);
                    const heldMentions = new Set(ledger().snapshot(jid));
                    const mentionKind =
                        mentions.length && mentions.every(id => heldMentions.has(id)) ? "held" : "unseen";
                    if (row.dataset.wfMentionKind !== mentionKind) row.dataset.wfMentionKind = mentionKind;
                    const nativeMention = row.querySelector("[data-testid='icon-mentions']");
                    let mention = row.querySelector<HTMLElement>(".wf-local-mention");
                    if (mentions.length && !nativeMention) {
                        if (!mention) {
                            mention = document.createElement("span");
                            mention.className = "wf-local-mention";
                            mention.textContent = "@";
                        }
                        if (mention.parentElement !== host) host.insertBefore(mention, unreadBadge);
                        const isHeld = mentionKind === "held";
                        const nextMentionKind = isHeld ? "held" : "unseen";
                        if (mention.dataset.kind !== nextMentionKind) mention.dataset.kind = nextMentionKind;
                        const mentionLabel = isHeld
                            ? "Mention read locally; receipt not sent"
                            : "Unread mention";
                        if (mention.getAttribute("aria-label") !== mentionLabel) {
                            mention.setAttribute("aria-label", mentionLabel);
                            mention.title = mentionLabel;
                        }
                    } else mention?.remove();
                    pendingPositions.push({ element: count, badge: unreadBadge, host });
                } else {
                    if (nativeCount === 0 && ledger().reconcile(jid, 0)) anyLedgerChanged = true;
                    row.querySelectorAll(".wf-local-count, .wf-local-mention").forEach(badge => {
                        badge.remove();
                    });
                    row.classList.remove("wf-reading-count");
                    delete row.dataset.wfReadingKind;
                    delete row.dataset.wfMentionKind;
                }

                if (ctx.settings.showInChatListRow !== true) {
                    row.querySelector(".wf-mark-read-row-btn")?.remove();
                    row.classList.remove("wf-mark-read-ready");
                    continue;
                }

                const existing = row.querySelector<HTMLButtonElement>(".wf-mark-read-row-btn");
                if (existing) {
                    if (existing.dataset.jid !== jid) {
                        existing.dataset.jid = jid;
                        existing.disabled = false;
                        existing.removeAttribute("aria-busy");
                        existing.classList.remove("sent", "failed");
                        existing.title = "Mark chat as read (send blue ticks)";
                    }
                    if (existing.parentElement !== host) {
                        const previousHost = existing.parentElement;
                        host.append(existing);
                        if (previousHost instanceof HTMLElement) releaseActionHost(previousHost);
                    }
                    pendingPositions.push({ element: existing, badge: unreadBadge, host });
                    continue;
                }

                const button = document.createElement("button");
                button.type = "button";
                button.className = "wf-mark-read-row-btn";
                button.dataset.jid = jid;
                button.setAttribute("aria-label", "Mark chat as read and send blue ticks");
                button.title = "Mark chat as read (send blue ticks)";
                button.innerHTML = DOUBLE_CHECK_SVG;
                button.addEventListener("click", event => {
                    event.preventDefault();
                    event.stopPropagation();
                    event.stopImmediatePropagation();
                    if (button.disabled) return;
                    button.disabled = true;
                    button.setAttribute("aria-busy", "true");
                    const currentJid = chatJidFromRow(row);
                    const target = chatModelFromRow(row) ?? currentJid;
                    void sendManualReadReceipt(ctx, target).then(sent => {
                        if (
                            !button.isConnected ||
                            chatJidFromRow(row) !== currentJid ||
                            button.dataset.jid !== currentJid
                        )
                            return;
                        button.disabled = false;
                        button.removeAttribute("aria-busy");
                        button.classList.toggle("sent", sent);
                        button.classList.toggle("failed", !sent);
                        button.title = sent
                            ? "Read receipt sent"
                            : "Could not mark this chat as read — WhatsApp action unavailable";
                        ctx.timeout(() => {
                            if (chatJidFromRow(row) !== currentJid) return;
                            button.classList.remove("sent", "failed");
                            button.title = "Mark chat as read (send blue ticks)";
                        }, 1600);
                    });
                });

                host.append(button);
                pendingPositions.push({ element: button, badge: unreadBadge, host });
            }

            // Batch host style reads before any style writes to avoid forced synchronous reflows.
            const hostsNeedingPosition: HTMLElement[] = [];
            for (const host of hostsToPrepare) {
                if (!host.classList.contains("wf-mark-read-slot-host")) {
                    const pos = getComputedStyle(host).position;
                    if (!pos || pos === "static") hostsNeedingPosition.push(host);
                }
            }
            for (const host of hostsToPrepare) {
                if (!host.classList.contains("wf-mark-read-slot-host")) {
                    host.classList.add("wf-mark-read-slot-host");
                }
                if (host.getAttribute("aria-hidden") === "true") {
                    host.dataset.wfRestoreAriaHidden = "true";
                    host.removeAttribute("aria-hidden");
                }
            }
            for (const host of hostsNeedingPosition) {
                host.dataset.wfReceiptPosition = host.style.position;
                host.style.position = "relative";
            }

            // Batch all bounding-rect reads before applying inline coordinates.
            const slots = pendingPositions.map(item => ({
                element: item.element,
                slot: rectInHost(item.badge.getBoundingClientRect(), item.host)
            }));
            for (const { element, slot } of slots) {
                applySlotStyle(element, slot);
            }

            if (anyLedgerChanged) ledger().save();
        } finally {
            scanning = false;
        }
    };

    ctx.interval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        scan();
    }, 2000);
    scan();
    ctx.dispose(() => {
        stopped = true;
        paneObserver?.disconnect();
        paneObserver = undefined;
        observedPane = null;
        hasRenderedDecorations = true;
        cleanupAll();
    });
    return scan;
}

function activeChatJid(ctx: PluginContext): string {
    const chats = ctx.alias("chats");
    const collection = (chats as Record<string, unknown> | undefined)?.ChatCollection;
    const current = (collection as { getActive?: () => Record<string, unknown> } | undefined)?.getActive?.();
    return jidOf(current?.id) || jidOf(current);
}

function releaseActionHost(host: HTMLElement): void {
    if (host.dataset.wfReceiptPosition !== undefined) {
        if (host.style.position === "relative") host.style.position = host.dataset.wfReceiptPosition;
        delete host.dataset.wfReceiptPosition;
    }
    if (host.dataset.wfRestoreAriaHidden === "true") {
        host.setAttribute("aria-hidden", "true");
        delete host.dataset.wfRestoreAriaHidden;
    }
    host.classList.remove("wf-mark-read-slot-host");
}

function applySlotStyle(
    element: HTMLElement,
    slot: { left: number; top: number; width: number; height: number }
): void {
    const left = `${slot.left}px`;
    const top = `${slot.top}px`;
    const width = `${slot.width}px`;
    const height = `${slot.height}px`;
    if (element.style.left !== left) element.style.left = left;
    if (element.style.top !== top) element.style.top = top;
    if (element.style.width !== width) element.style.width = width;
    if (element.style.height !== height) element.style.height = height;
}

function injectStyles(ctx: PluginContext): void {
    ctx.dispose(() => {
        manualSendTargets.clear();
        document.querySelectorAll(".wf-mark-read-header-btn").forEach(button => {
            button.remove();
        });
    });
    ctx.style(`
.wf-mark-read-row-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    position: absolute;
    right: auto;
    bottom: auto;
    border: none;
    appearance: none;
    box-sizing: border-box;
    min-width: 0;
    min-height: 0;
    line-height: 0;
    border-radius: 50%;
    background: var(--background-default, #202c33);
    color: var(--text-secondary, #8696a0);
    cursor: pointer;
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms ease, color 120ms ease, background-color 120ms ease;
    z-index: 1;
}
.wf-mark-read-ready [data-testid="icon-unread-count"] { transition: visibility 120ms ease; }
.wf-mark-read-ready:focus-within .wf-mark-read-row-btn,
.wf-mark-read-row-btn:focus-visible {
    opacity: 1;
    pointer-events: auto;
}
.wf-mark-read-ready:focus-within [data-testid="icon-unread-count"],
.wf-local-read [data-testid="icon-unread-count"] { visibility: hidden; }
.wf-reading-count [data-testid="icon-unread-count"] { visibility: hidden; }
.wf-reading-count[data-wf-reading-kind="held"] [data-testid="cell-frame-primary-detail"],
.wf-reading-count[data-wf-reading-kind="held"] [data-testid="chat-list-timestamp"],
.wf-reading-count[data-wf-reading-kind="held"] [data-testid="chat-list-timestamp"] * { color:var(--wf-local-held,#f4c34e) !important; }
.wf-reading-count[data-wf-reading-kind="unseen"] [data-testid="cell-frame-primary-detail"],
.wf-reading-count[data-wf-reading-kind="unseen"] [data-testid="chat-list-timestamp"],
.wf-reading-count[data-wf-reading-kind="unseen"] [data-testid="chat-list-timestamp"] * { color:var(--wf-local-unseen,#25d366) !important; }
.wf-reading-count[data-wf-mention-kind="held"] [data-testid="icon-mentions"] { color:var(--wf-local-held,#f4c34e) !important; }
.wf-local-count { position:absolute; box-sizing:border-box; display:inline-flex; align-items:center; justify-content:center; border-radius:999px; font-family:inherit; font-size:12px; font-weight:600; line-height:1; color:var(--wf-local-unseen-fg,#092416); background:var(--wf-local-unseen,#25d366); pointer-events:none; }
.wf-local-count[data-kind="held"] { background:var(--wf-local-held,#f4c34e); color:var(--wf-local-held-fg,#302400); }
.wf-local-mention { display:inline-flex; align-items:center; justify-content:center; width:20px; height:20px; margin-inline-end:4px; font:600 20px/1 system-ui,sans-serif; color:var(--unread-marker-background,#25d366); }
.wf-local-mention[data-kind="held"] { color:var(--wf-local-held,#f4c34e); }
.wf-mark-read-ready:focus-within .wf-local-count { visibility:hidden; }
.wf-mark-read-row-btn svg { display:block; flex:none; width:18px; height:18px; pointer-events:none; }
.wf-mark-read-row-btn:focus-visible { outline:2px solid var(--wf-green, var(--WDS-accent, #25d366)); outline-offset:2px; }
.wf-mark-read-row-btn[aria-busy="true"] { color: var(--text-secondary, #8696a0); cursor: progress; }
.wf-mark-read-row-btn.sent { color: var(--wf-green, var(--WDS-accent, #00a884)); }
.wf-mark-read-row-btn.failed { color: var(--wds-cool-gray-negative, #ea4335); }
@media (hover: hover) and (pointer: fine) {
    .wf-mark-read-ready:hover .wf-mark-read-row-btn {
        opacity: 1;
        pointer-events: auto;
    }
    .wf-mark-read-ready:hover [data-testid="icon-unread-count"] {
        visibility: hidden;
    }
    .wf-mark-read-ready:hover .wf-local-count { visibility:hidden; }
    .wf-mark-read-row-btn:hover { color: var(--wf-green, var(--WDS-accent, #00a884)); background: var(--background-default-hover, rgba(255,255,255,0.08)); }
}
@media (prefers-reduced-motion: reduce) {
    .wf-mark-read-row-btn { transition: none; }
}
`);
}

import { definePlugin, type PluginContext } from "@whatsforge/core";
import { copyText, isMessageBubble } from "../shared/safety";

/**
 * Anti-Revoke & Message Edit History.
 *
 * Captures message events in real-time, persists previous revisions in local
 * storage (IndexedDB), and injects an in-chat rewind badge on edited or deleted
 * message bubbles.
 *
 * Clicking the badge displays an origin-aware, diff-first popover and drawer,
 * styled to WhatsApp's native design system with Emil Kowalski design engineering
 * physics (no jarring pop-ins, scale(0.97) active states, spring micro-interactions).
 */

interface StoredMessageRevision {
    text: string;
    timestamp: number;
    formattedTime?: string;
    isDeleted?: boolean;
}

interface StoredMessageHistory {
    id: string;
    chatId: string;
    sender: string;
    originalText: string;
    currentText: string;
    isDeleted: boolean;
    isEdited: boolean;
    createdAt: number;
    updatedAt: number;
    revisions: StoredMessageRevision[];
}

const DB_NAME = "whatsforge_anti_revoke_v1";
const STORE_NAME = "messages";

export default definePlugin({
    id: "anti-revoke",
    name: "Anti-revoke & edit history",
    description: "Recover deleted messages and inspect edit history with in-chat rewind badges.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "utility",
    tags: ["deleted", "edited", "rewind", "history", "anti-revoke", "recovery"],
    searchTerms: ["deleted messages", "unsent", "edit history", "anti-revoke", "recover", "revoked"],
    permissions: ["ui", "messages:read", "messages:store"],
    caveat: "Only text WhatsApp exposes while this plugin is active can be captured. It cannot recover media, content never delivered to this device, or history from before activation.",
    compatibility: ctx =>
        ctx.alias("messages")?.MsgCollection ? true : "WhatsApp's message collection is unavailable",

    settings: {
        showDeletedInChat: {
            type: "boolean",
            label: "Show rewind badge on deleted messages",
            hint: "Renders a small rewind icon on 'This message was deleted' bubbles.",
            default: true
        },
        showEditedInChat: {
            type: "boolean",
            label: "Show rewind badge on edited messages",
            hint: "Renders a small history icon on edited message bubbles.",
            default: true
        },
        autoRevealDeleted: {
            type: "boolean",
            label: "Auto-reveal deleted message text",
            hint: "Displays the original recovered text directly inside the bubble with a deleted marker.",
            default: false
        },
        notifyOnRevoke: {
            type: "boolean",
            label: "Notify when a message is deleted",
            hint: "Displays a subtle quiet toast if a message is deleted while in chat.",
            default: true
        },
        retentionDays: {
            type: "slider",
            label: "Keep history for",
            hint: "Expired and oldest history is pruned to keep local storage within approximately 32 MB.",
            default: 30,
            min: 1,
            max: 365,
            step: 1,
            unit: "days"
        }
    },

    start(ctx) {
        // Capture attaches *before* the database is open, and buffers.
        //
        // It used to live inside `initDb(...).then(...)`, so nothing was listening
        // for the first few hundred milliseconds of a launch — which is precisely
        // when WhatsApp replays everything that happened while the app was closed.
        // A message deleted in that window was the one message this plugin exists
        // to keep, and it was the one message it always missed.
        const pending: Array<(db: IDBDatabase) => void> = [];
        let store: IDBDatabase | null = null;
        let stopped = false;

        const withDb = (job: (db: IDBDatabase) => void) => {
            if (stopped) return;
            if (store) job(store);
            else if (pending.length < PENDING_LIMIT) pending.push(job);
        };

        captureMessages(ctx, withDb);
        hookOwnRevokes(ctx, withDb);
        injectStyles(ctx);

        ctx.dispose(() => {
            stopped = true;
            pending.length = 0;
            store?.close();
            store = null;
            closeCard();
            closeDrawer();
        });

        initDb(ctx)
            .then(opened => {
                if (stopped) {
                    opened?.close();
                    return;
                }
                if (!opened) {
                    ctx.log.warn(`history is not being saved; ${pending.length} captured messages dropped`);
                    pending.length = 0;
                    return;
                }
                store = opened;
                historyPolicies.set(opened, ctx);
                const prune = () => pruneExpiredHistory(opened, retentionDays(ctx));
                refreshHistoryPolicy = prune;
                ctx.interval(prune, 5 * 60_000);
                ctx.dispose(() => {
                    historyPolicies.delete(opened);
                    if (refreshHistoryPolicy === prune) refreshHistoryPolicy = undefined;
                });
                const replayed = pending.length;
                for (const job of pending.splice(0)) job(opened);
                if (replayed > 0)
                    ctx.log.debug(`flushed ${replayed} messages captured before the store opened`);

                hookBubbleDecorations(ctx, opened);
                pruneExpiredHistory(opened, retentionDays(ctx));
            })
            .catch(err => {
                if (!stopped)
                    ctx.log.warn("history storage initialization failed; capture remains inactive", err);
            });
    },

    settingsChanged(ctx) {
        refreshHistoryPolicy?.();
        closeCard();
        closeDrawer();
        document.querySelectorAll(".wf-revealed-text").forEach(element => {
            element.remove();
        });
        const showDeleted = ctx.settings.showDeletedInChat === true;
        const showEdited = ctx.settings.showEditedInChat === true;

        for (const badge of document.querySelectorAll<HTMLElement>(".wf-rewind-badge")) {
            const deleted = badge.classList.contains("wf-rewind-badge--deleted");
            if ((deleted && showDeleted) || (!deleted && showEdited)) continue;
            const bubble = badge.closest<HTMLElement>("div[data-id]");
            if (bubble) delete bubble.dataset.wfRewindDecorated;
            badge.remove();
        }

        if (ctx.settings.autoRevealDeleted !== true) {
            document.querySelectorAll(".wf-revealed-text").forEach(element => {
                element.remove();
            });
        } else {
            refreshBubbleDecorations?.();
        }
    }
});

/**
 * How many messages to hold while IndexedDB opens.
 *
 * Opening takes a few hundred milliseconds at worst, so this is generous. It is
 * bounded at all because the alternative — if the database never opens — is a
 * buffer that grows for as long as WhatsApp is running.
 */
const PENDING_LIMIT = 2000;
const MAX_CAPTURED_TEXT = 250_000;
const MAX_REVISIONS = 100;
const historyPolicies = new WeakMap<IDBDatabase, PluginContext>();
let refreshHistoryPolicy: (() => void) | undefined;
const HISTORY_BYTES = 32 * 1024 * 1024;

function retentionDays(ctx: PluginContext | undefined): number {
    const value = Number(ctx?.settings.retentionDays);
    return Number.isFinite(value) ? Math.min(365, Math.max(7, value)) : 30;
}

function storageFailed(db: IDBDatabase): void {
    historyPolicies
        .get(db)
        ?.reportFeature?.(
            "History storage",
            "degraded",
            "A local history write failed, possibly because storage is full. Message delivery is unaffected."
        );
}

/* =========================================================================
   Storage Layer (IndexedDB)
   ========================================================================= */

function initDb(ctx: PluginContext): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") {
        ctx.log.warn("IndexedDB not available in current environment");
        return Promise.resolve(null);
    }

    return new Promise(resolve => {
        let req: IDBOpenDBRequest;
        try {
            req = indexedDB.open(DB_NAME, 1);
        } catch (err) {
            ctx.log.warn("IndexedDB could not be opened in this environment", err);
            resolve(null);
            return;
        }
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
                store.createIndex("chatId", "chatId", { unique: false });
                store.createIndex("updatedAt", "updatedAt", { unique: false });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
            ctx.log.error("Failed to open Anti-Revoke IndexedDB", req.error);
            resolve(null);
        };
    });
}

function mutateRecord(
    db: IDBDatabase,
    id: string,
    update: (existing: StoredMessageHistory | null) => StoredMessageHistory | undefined
): void {
    try {
        // IndexedDB serializes read/write transactions on this store. Separate
        // reads and writes lose rapid edits and can overwrite a deletion flag.
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.onabort = () => storageFailed(db);
        tx.onerror = () => storageFailed(db);
        const store = tx.objectStore(STORE_NAME);
        const request = store.get(id);
        request.onsuccess = () => {
            try {
                const next = update(request.result ?? null);
                if (next) {
                    // Bound unusually large revision chains while retaining the original.
                    let characters = next.revisions.reduce((sum, revision) => sum + revision.text.length, 0);
                    while (next.revisions.length > 2 && characters > 500_000) {
                        characters -= next.revisions.splice(1, 1)[0]!.text.length;
                    }
                    store.put(next);
                }
            } catch {
                tx.abort();
            }
        };
    } catch {
        // Closing the plugin can race an already queued collection event.
    }
}

function getRecord(db: IDBDatabase, id: string): Promise<StoredMessageHistory | null> {
    return new Promise(resolve => {
        try {
            const tx = db.transaction(STORE_NAME, "readonly");
            const store = tx.objectStore(STORE_NAME);
            const req = store.get(id);
            req.onsuccess = () => {
                const record = req.result as StoredMessageHistory | undefined;
                const days = retentionDays(historyPolicies.get(db));
                resolve(record && record.updatedAt >= Date.now() - days * 86400_000 ? record : null);
            };
            req.onerror = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

function pruneExpiredHistory(db: IDBDatabase, retentionDays: number): void {
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const index = store.index("updatedAt");
        let bytes = 0;
        const req = index.openCursor(null, "prev");
        tx.onabort = () => storageFailed(db);
        tx.onerror = () => storageFailed(db);
        req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
                const record = cursor.value as StoredMessageHistory;
                bytes += JSON.stringify(record).length * 2;
                if (record.updatedAt < cutoff || bytes > HISTORY_BYTES) cursor.delete();
                cursor.continue();
            }
        };
    } catch {
        storageFailed(db);
    }
}

function trimRevisions(revisions: StoredMessageRevision[]): void {
    if (revisions.length <= MAX_REVISIONS) return;
    // Keep the original plus the newest revisions, so the UI never presents a
    // moving list of histories with no stable starting point.
    revisions.splice(1, revisions.length - MAX_REVISIONS);
}

/* =========================================================================
   Event Hooks & ID Serialization
   ========================================================================= */

function serializeId(value: unknown): string {
    if (!value) return "";
    if (typeof value === "string") return value;
    if (typeof value === "object") {
        const obj = value as Record<string, unknown>;

        // The key's own string form first, for the same reason core's messageId
        // prefers it: that is the spelling MsgCollection and the DOM both use, and
        // it keeps the addressing-mode suffix that rebuilding from parts loses. A
        // record filed under a rebuilt id cannot be found from a bubble again.
        try {
            const own = String(value);
            if (!own.startsWith("[object ") && own.split("_").length >= 3) return own;
        } catch {
            // A key with a throwing toString still has its pieces below.
        }

        if (typeof obj._serialized === "string") return obj._serialized;
        if (typeof obj.serialized === "string") return obj.serialized;
        // Minification fallback (e.g. $1 in WA-JS minified objects)
        for (const key of Object.keys(obj)) {
            const candidate = obj[key];
            if (typeof candidate === "string" && /^(true|false)_.+_.+/.test(candidate)) {
                return candidate;
            }
        }
        const fromMe = obj.fromMe ? "true" : "false";
        const remote = typeof obj.remote === "string" ? obj.remote : "";
        const id = typeof obj.id === "string" ? obj.id : "";
        const participant = typeof obj.participant === "string" ? obj.participant : "";
        const base = remote || id ? `${fromMe}_${remote}_${id}` : "";
        return participant && base ? `${base}_${participant}` : base;
    }
    return String(value);
}

/**
 * Capture, off WhatsApp's own message collection.
 *
 * This used to listen on `window.WPP` — WA-JS's global. WhatsForge does not load
 * WA-JS and never will (see the project notes: it rewrites WhatsApp's webpack
 * registry and broke outgoing sends in the predecessor), so `WPP` was always
 * undefined, every handler below was dead, and the plugin recorded nothing at all.
 * `ctx.onMessage` is the same three signals off `MsgCollection`.
 */
function captureMessages(ctx: PluginContext, withDb: (job: (db: IDBDatabase) => void) => void): void {
    const idOf = (msg: Record<string, unknown>) => ctx.messageId(msg) ?? serializeId(msg.id);

    // Text only. The body is what a deletion takes away and what a diff needs;
    // keeping media would mean a second copy of every photo on the account.
    const textOf = (msg: Record<string, unknown>) =>
        String(msg.body ?? msg.caption ?? "").slice(0, MAX_CAPTURED_TEXT);

    const chatOf = (msg: Record<string, unknown>) => {
        const id = msg.id as Record<string, unknown> | undefined;
        const remote = id?.remote;
        return serializeId(remote) || serializeId(id?.fromMe ? msg.to : msg.from);
    };

    ctx.onMessage("added", msg => {
        const id = idOf(msg);
        const text = textOf(msg);
        if (!id || !text) return;

        withDb(db => {
            mutateRecord(db, id, existing => {
                // Already known: WhatsApp re-adds models on reconnect, and treating
                // that as a new message would reset the revision list.
                if (existing) return;
                const now = Date.now();
                return {
                    id,
                    chatId: chatOf(msg),
                    sender: serializeId(msg.author ?? msg.from),
                    originalText: text,
                    currentText: text,
                    isDeleted: false,
                    isEdited: false,
                    createdAt: typeof msg.t === "number" ? msg.t * 1000 : now,
                    updatedAt: now,
                    revisions: [{ text, timestamp: now }]
                };
            });
        });
    });

    ctx.onMessage("edited", msg => {
        const id = idOf(msg);
        const text = textOf(msg);
        if (!id || !text) return;

        withDb(db => {
            mutateRecord(db, id, existing => {
                const now = Date.now();
                if (!existing) {
                    // Edited before we ever saw it — record what it says now so the
                    // badge can be honest that the earlier text is not available.
                    return {
                        id,
                        chatId: chatOf(msg),
                        sender: serializeId(msg.author ?? msg.from),
                        originalText: text,
                        currentText: text,
                        isDeleted: false,
                        isEdited: true,
                        createdAt: now,
                        updatedAt: now,
                        revisions: [{ text, timestamp: now }]
                    };
                }

                // `change:body` fires on WhatsApp's own re-hydration too, so an
                // unchanged body must not add a revision or the drawer fills with
                // identical entries.
                if (existing.currentText === text) return;

                existing.isEdited = true;
                existing.currentText = text;
                existing.updatedAt = now;
                existing.revisions.push({ text, timestamp: now });
                trimRevisions(existing.revisions);
                return existing;
            });
        });
    });

    ctx.onMessage("revoked", msg => {
        const id = idOf(msg);
        if (!id) return;
        const notify = ctx.settings.notifyOnRevoke === true;

        withDb(db => {
            mutateRecord(db, id, existing => {
                const now = Date.now();
                if (!existing) {
                    if (notify) showRevokeToast("A message was deleted, before WhatsForge saw it");
                    return;
                }
                if (existing.isDeleted) return;

                existing.isDeleted = true;
                existing.updatedAt = now;
                existing.revisions.push({ text: existing.currentText, timestamp: now, isDeleted: true });
                trimRevisions(existing.revisions);
                if (notify) showRevokeToast("Message was deleted in this chat");
                return existing;
            });
        });
    });
}

/**
 * Your own deletions.
 *
 * The collection event covers messages deleted by anyone, including you, so this
 * is belt and braces — but it fires before the model changes, which is the only
 * way to be sure of the text when you delete something yourself.
 *
 * The export is `sendRevoke` / `revoke`, not `sendRevokeMsgs`: that name is on
 * `Cmd`, and looking for it here meant this hook never installed either.
 */
function hookOwnRevokes(ctx: PluginContext, withDb: (job: (db: IDBDatabase) => void) => void): void {
    const revokeAction = ctx.alias("revokeMessage");
    if (!revokeAction) {
        ctx.log.debug("revokeMessage did not resolve; relying on collection events alone");
        return;
    }

    const method = ["sendRevoke", "revoke"].find(m => typeof revokeAction[m] === "function");
    if (!method) {
        ctx.log.debug("no revoke function on revokeMessage; relying on collection events alone");
        return;
    }

    ctx.wrap(
        revokeAction,
        method,
        (original, ...args) => {
            const msg = args[0] as Record<string, unknown> | undefined;
            const id = msg ? (ctx.messageId(msg) ?? serializeId(msg.id)) : "";
            if (id) {
                withDb(db => {
                    mutateRecord(db, id, existing => {
                        if (!existing || existing.isDeleted) return;
                        existing.isDeleted = true;
                        existing.updatedAt = Date.now();
                        return existing;
                    });
                });
            }
            return original(...args);
        },
        `revokeMessage.${method}`
    );
}

/* =========================================================================
   UI Decoration & In-Chat Popover
   ========================================================================= */

const HISTORY_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6a7 7 0 1 1 2.05 4.95l-1.42 1.42A9 9 0 1 0 13 3Zm-1 5v5l4.25 2.52.75-1.23-3.5-2.08V8H12Z"/></svg>`;
const COPY_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M16 1H6a2 2 0 0 0-2 2v12h2V3h10V1Zm3 4H10a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16h-9V7h9v14Z"/></svg>`;
const CHECK_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z"/></svg>`;
const CLOSE_ICON_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z"/></svg>`;

let activeCard: { element: HTMLElement; badge: HTMLElement } | null = null;
let activeDrawer: HTMLElement | null = null;
let refreshBubbleDecorations: (() => void) | undefined;

function closeCard(): void {
    if (!activeCard) return;
    activeCard.element.remove();
    activeCard.badge.classList.remove("wf-badge-active");
    activeCard = null;
}

function closeDrawer(): void {
    if (!activeDrawer) return;
    activeDrawer.remove();
    activeDrawer = null;
}

function hookBubbleDecorations(ctx: PluginContext, db: IDBDatabase): void {
    let stopped = false;
    const generations = new WeakMap<HTMLElement, number>();
    const revealDeletedText = (bubble: HTMLElement, messageId: string) => {
        const token = `${messageId}:${generations.get(bubble) ?? 0}`;
        if (bubble.dataset.wfRevealPending === token || bubble.querySelector(".wf-revealed-text")) return;
        bubble.dataset.wfRevealPending = token;
        getRecord(db, messageId).then(rec => {
            if (stopped || bubble.dataset.wfRevealPending !== token) return;
            delete bubble.dataset.wfRevealPending;
            if (
                serializeId(bubble.getAttribute("data-id")) !== messageId ||
                ctx.settings.autoRevealDeleted !== true ||
                !rec?.originalText ||
                !bubble.isConnected ||
                !isMessageBubble(bubble) ||
                bubble.querySelector(".wf-revealed-text")
            )
                return;
            const target = bubble.querySelector("span.selectable-text, div[role='row'] > div");
            if (!target) return;
            const revEl = document.createElement("div");
            revEl.className = "wf-revealed-text";
            revEl.textContent = rec.originalText;
            revEl.dataset.wfExpires = String(rec.updatedAt + retentionDays(ctx) * 86400_000);
            target.parentElement?.appendChild(revEl);
        });
    };

    const scan = () => {
        const main = document.querySelector("#main");
        if (!main) return;

        const bubbles = main.querySelectorAll<HTMLElement>("div[data-id]");
        for (const revealed of main.querySelectorAll<HTMLElement>(".wf-revealed-text")) {
            if (Number(revealed.dataset.wfExpires) <= Date.now()) revealed.remove();
        }
        for (const bubble of bubbles) {
            if (!isMessageBubble(bubble)) continue;
            const messageId = serializeId(bubble.getAttribute("data-id"));
            if (!messageId) continue;

            const isDeleted = bubble.querySelector("[data-icon='recalled-msg']") !== null;
            const isEdited =
                !isDeleted &&
                bubble.querySelector("[data-icon='pencil'], [data-testid='msg-edited']") !== null;

            const decorationKey = `${messageId}:${isDeleted ? "deleted" : isEdited ? "edited" : "original"}`;
            if (bubble.dataset.wfRewindDecorated && bubble.dataset.wfRewindDecorated !== decorationKey) {
                if (activeCard && bubble.contains(activeCard.badge)) closeCard();
                for (const stale of bubble.querySelectorAll(".wf-rewind-badge, .wf-revealed-text"))
                    stale.remove();
                delete bubble.dataset.wfRewindDecorated;
                delete bubble.dataset.wfRevealPending;
                generations.set(bubble, (generations.get(bubble) ?? 0) + 1);
            }
            if (bubble.dataset.wfRewindDecorated === decorationKey) {
                if (isDeleted && ctx.settings.autoRevealDeleted === true) {
                    revealDeletedText(bubble, messageId);
                }
                continue;
            }

            if (!isDeleted && !isEdited) {
                // Record incoming text from DOM if not stored
                const selectable = bubble.querySelector("span.selectable-text")?.textContent;
                if (selectable) {
                    mutateRecord(db, messageId, rec => {
                        if (!rec) {
                            return {
                                id: messageId,
                                chatId: "",
                                sender: "",
                                originalText: selectable,
                                currentText: selectable,
                                isDeleted: false,
                                isEdited: false,
                                createdAt: Date.now(),
                                updatedAt: Date.now(),
                                revisions: [{ text: selectable, timestamp: Date.now() }]
                            };
                        }
                    });
                }
                continue;
            }

            if (isDeleted && ctx.settings.showDeletedInChat !== true) continue;
            if (isEdited && ctx.settings.showEditedInChat !== true) continue;

            // Mount Badge
            bubble.dataset.wfRewindDecorated = decorationKey;
            const badge = document.createElement("button");
            badge.type = "button";
            badge.className = `wf-rewind-badge${isDeleted ? " wf-rewind-badge--deleted" : ""}`;
            badge.setAttribute("aria-label", isDeleted ? "View deleted message" : "View edit history");
            badge.setAttribute("title", isDeleted ? "View deleted message" : "View edit history");
            badge.innerHTML = HISTORY_ICON_SVG;

            badge.addEventListener("click", async event => {
                event.preventDefault();
                event.stopPropagation();
                if (
                    !bubble.isConnected ||
                    serializeId(bubble.getAttribute("data-id")) !== messageId ||
                    bubble.dataset.wfRewindDecorated !== decorationKey
                )
                    return;
                if (activeCard?.badge === badge) {
                    closeCard();
                    return;
                }
                closeCard();
                openPopover(badge, messageId, isDeleted, db);
            });

            // Find optimal position inside bubble
            const meta = bubble.querySelector(
                "[data-testid*='msg-meta'], [data-testid*='message-meta'], div[class*='meta']"
            );
            if (meta) {
                meta.prepend(badge);
            } else {
                bubble.appendChild(badge);
            }

            // Auto-reveal text if enabled
            if (isDeleted && ctx.settings.autoRevealDeleted === true) {
                revealDeletedText(bubble, messageId);
            }
        }
    };

    refreshBubbleDecorations = scan;
    ctx.interval(scan, 800);

    ctx.listen(document, "click", event => {
        if (activeCard && !activeCard.element.contains(event.target as Node)) {
            closeCard();
        }
    });

    ctx.listen(document, "keydown", event => {
        if ((event as KeyboardEvent).key === "Escape") {
            if (activeDrawer) closeDrawer();
            else if (activeCard) closeCard();
        }
    });

    ctx.dispose(() => {
        stopped = true;
        closeCard();
        closeDrawer();
        for (const el of document.querySelectorAll(".wf-rewind-badge, .wf-revealed-text")) {
            const bubble = el.closest<HTMLElement>("div[data-id]");
            if (bubble) delete bubble.dataset.wfRewindDecorated;
            el.remove();
        }
        if (refreshBubbleDecorations === scan) refreshBubbleDecorations = undefined;
    });
}

function openPopover(badge: HTMLElement, messageId: string, isDeleted: boolean, db: IDBDatabase): void {
    const bubble = badge.closest<HTMLElement>("div[data-id]");
    if (!bubble || bubble.getAttribute("data-id") !== messageId) return;
    const pop = document.createElement("div");
    pop.className = "wf-rewind-popover";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", isDeleted ? "Deleted message history" : "Edit history");

    pop.innerHTML = `<div class="wf-rewind-loading">Loading message record…</div>`;
    document.body.appendChild(pop);
    badge.classList.add("wf-badge-active");
    activeCard = { element: pop, badge };

    positionPopover(badge, pop);

    getRecord(db, messageId).then(record => {
        if (!activeCard || activeCard.element !== pop) return;
        if (!badge.isConnected || bubble.getAttribute("data-id") !== messageId) {
            closeCard();
            return;
        }

        if (!record || (!record.originalText && record.revisions.length === 0)) {
            pop.innerHTML = `
                <div class="wf-rewind-header">
                    <strong>${isDeleted ? "Deleted Message" : "Edit History"}</strong>
                </div>
                <div class="wf-rewind-body">
                    <p class="wf-rewind-empty">No local capture found before this message was modified.</p>
                </div>
            `;
            positionPopover(badge, pop);
            return;
        }

        const primaryText = isDeleted
            ? record.originalText || record.currentText
            : record.revisions[0]?.text || record.originalText;
        const versionCount = record.revisions.length;

        pop.innerHTML = `
            <div class="wf-rewind-header">
                <span class="wf-rewind-title">${isDeleted ? "Recovered Message" : "Previous Version"}</span>
                <span class="wf-rewind-count">${versionCount} revision${versionCount === 1 ? "" : "s"}</span>
            </div>
            <div class="wf-rewind-body">
                <div class="wf-rewind-text-box">
                    <span class="wf-rewind-text"></span>
                    <button type="button" class="wf-rewind-copy-btn" aria-label="Copy text" title="Copy text">
                        ${COPY_ICON_SVG}
                    </button>
                </div>
            </div>
            ${
                versionCount > 1
                    ? `
                <div class="wf-rewind-footer">
                    <button type="button" class="wf-rewind-full-btn">
                        <span>View all ${versionCount} versions</span>
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M8.59 16.59 13.17 12 8.59 7.41 10 6l6 6-6 6-1.41-1.41Z"/></svg>
                    </button>
                </div>
            `
                    : ""
            }
        `;

        pop.querySelector(".wf-rewind-text")!.textContent = primaryText || "(empty)";

        const copyBtn = pop.querySelector<HTMLButtonElement>(".wf-rewind-copy-btn");
        copyBtn?.addEventListener("click", () => {
            void copyText(primaryText).then(ok => {
                copyBtn.innerHTML = ok ? CHECK_ICON_SVG : COPY_ICON_SVG;
                copyBtn.classList.toggle("copied", ok);
                setTimeout(() => {
                    copyBtn.innerHTML = COPY_ICON_SVG;
                    copyBtn.classList.remove("copied");
                }, 1500);
            });
        });

        const fullBtn = pop.querySelector(".wf-rewind-full-btn");
        fullBtn?.addEventListener("click", () => {
            closeCard();
            openHistoryDrawer(record, isDeleted);
        });

        positionPopover(badge, pop);
    });
}

function positionPopover(badge: HTMLElement, pop: HTMLElement): void {
    const rect = badge.getBoundingClientRect();
    const margin = 8;
    const popWidth = Math.min(320, window.innerWidth - 32);
    pop.style.width = `${popWidth}px`;

    const spaceBelow = window.innerHeight - rect.bottom;
    const placeBelow = spaceBelow > 180;

    let left = rect.left;
    if (left + popWidth > window.innerWidth - 16) {
        left = window.innerWidth - popWidth - 16;
    }
    left = Math.max(16, left);

    let top = placeBelow ? rect.bottom + margin : rect.top - pop.offsetHeight - margin;
    top = Math.max(16, Math.min(top, window.innerHeight - pop.offsetHeight - 16));

    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.setProperty("--origin-x", `${rect.left - left + rect.width / 2}px`);
    pop.style.setProperty("--origin-y", placeBelow ? "0px" : "100%");
}

function openHistoryDrawer(record: StoredMessageHistory, isDeleted: boolean): void {
    closeDrawer();
    const drawer = document.createElement("div");
    drawer.className = "wf-rewind-drawer";
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-label", "Full revision history");

    drawer.innerHTML = `
        <div class="wf-rewind-drawer-header">
            <div class="wf-rewind-drawer-title">
                <h3>Message Revision History</h3>
                <span>${record.revisions.length} captured versions${isDeleted ? " &middot; deleted for everyone" : ""}</span>
            </div>
            <button type="button" class="wf-rewind-drawer-close" aria-label="Close">
                ${CLOSE_ICON_SVG}
            </button>
        </div>
        <div class="wf-rewind-drawer-list">
            ${record.revisions
                .map(
                    (rev, i) => `
                <div class="wf-rewind-version-card ${rev.isDeleted ? "wf-version-deleted" : ""}">
                    <div class="wf-version-meta">
                        <strong>Version ${i + 1}${rev.isDeleted ? " (Deleted)" : i === 0 ? " (Original)" : ""}</strong>
                        <span>${new Date(rev.timestamp).toLocaleTimeString()}</span>
                    </div>
                    <div class="wf-version-body">${escapeHtml(rev.text)}</div>
                </div>
            `
                )
                .join("")}
        </div>
    `;

    drawer.querySelector(".wf-rewind-drawer-close")?.addEventListener("click", closeDrawer);
    document.body.appendChild(drawer);
    activeDrawer = drawer;
}

function showRevokeToast(text: string): void {
    const existing = document.querySelector(".wf-revoke-toast");
    existing?.remove();

    const toast = document.createElement("div");
    toast.className = "wf-revoke-toast";
    toast.textContent = text;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 3500);
}

function escapeHtml(str: string): string {
    return str.replace(
        /[&<>"']/g,
        c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c
    );
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-rewind-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    margin: 0 4px;
    border-radius: 4px;
    border: none;
    background: color-mix(in srgb, var(--primary, #00a884) 14%, transparent);
    color: var(--primary, #00a884);
    cursor: pointer;
    vertical-align: middle;
    transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1), opacity 160ms ease, background-color 120ms ease;
    transform: scale(0.95);
    opacity: 0.85;
}
.wf-rewind-badge:hover {
    transform: scale(1);
    opacity: 1;
    background: color-mix(in srgb, var(--primary, #00a884) 25%, transparent);
}
.wf-rewind-badge:active, .wf-badge-active {
    transform: scale(0.95);
}
.wf-rewind-badge--deleted {
    background: color-mix(in srgb, var(--wds-cool-gray-negative, #ea4335) 14%, transparent);
    color: var(--wds-cool-gray-negative, #ea4335);
}
.wf-rewind-badge--deleted:hover {
    background: color-mix(in srgb, var(--wds-cool-gray-negative, #ea4335) 25%, transparent);
}

.wf-revealed-text {
    margin-top: 4px;
    padding: 6px 10px;
    border-radius: 6px;
    background: color-mix(in srgb, var(--wds-cool-gray-negative, #ea4335) 12%, transparent);
    border-left: 3px solid var(--wds-cool-gray-negative, #ea4335);
    color: var(--text-primary, #e9edef);
    font-size: 13.5px;
    line-height: 1.4;
}

/* Emil Kowalski origin-aware popover */
.wf-rewind-popover {
    position: fixed;
    z-index: 10000;
    background: var(--dropdown-background, #233138);
    border: 1px solid var(--border-subtle, #222e35);
    border-radius: 10px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
    color: var(--text-primary, #e9edef);
    font-family: inherit;
    font-size: 13px;
    overflow: hidden;
    transform-origin: var(--origin-x, center) var(--origin-y, center);
    animation: wf-popover-in 160ms cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes wf-popover-in {
    from { opacity: 0; transform: scale(0.95); }
    to { opacity: 1; transform: scale(1); }
}

.wf-rewind-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border-subtle, #222e35);
    background: var(--panel-header-background, #202c33);
}
.wf-rewind-title { font-weight: 600; color: var(--text-primary, #e9edef); font-size: 12.5px; }
.wf-rewind-count { font-size: 11px; color: var(--text-muted, #667781); }

.wf-rewind-body { padding: 10px 12px; }
.wf-rewind-text-box {
    position: relative;
    padding: 8px 32px 8px 10px;
    background: var(--input-background, #2a3942);
    border-radius: 6px;
    word-break: break-word;
    max-height: 140px;
    overflow-y: auto;
}
.wf-rewind-copy-btn {
    position: absolute;
    top: 6px;
    right: 6px;
    width: 24px;
    height: 24px;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--text-secondary, #8696a0);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: transform 120ms ease-out, color 120ms ease;
}
.wf-rewind-copy-btn:hover { color: var(--primary, #00a884); }
.wf-rewind-copy-btn:active { transform: scale(0.95); }
.wf-rewind-copy-btn.copied { color: var(--primary, #00a884); }

.wf-rewind-footer {
    padding: 6px 12px;
    background: var(--panel-header-background, #202c33);
    border-top: 1px solid var(--border-subtle, #222e35);
}
.wf-rewind-full-btn {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: transparent;
    border: none;
    color: var(--primary, #00a884);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    padding: 4px 0;
}
.wf-rewind-full-btn:active { transform: scale(0.98); }

/* Drawer */
.wf-rewind-drawer {
    position: fixed;
    top: 0;
    right: 0;
    bottom: 0;
    width: 360px;
    max-width: 90vw;
    background: var(--background-default, #111b21);
    border-left: 1px solid var(--border-subtle, #222e35);
    z-index: 10001;
    display: flex;
    flex-direction: column;
    box-shadow: -8px 0 24px rgba(0,0,0,0.35);
    animation: wf-drawer-in 220ms cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes wf-drawer-in {
    from { transform: translateX(100%); }
    to { transform: translateX(0); }
}
.wf-rewind-drawer-header {
    height: 59px;
    padding: 0 16px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--panel-header-background, #202c33);
    border-bottom: 1px solid var(--border-subtle, #222e35);
}
.wf-rewind-drawer-title h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--text-primary, #e9edef); }
.wf-rewind-drawer-title span { font-size: 11.5px; color: var(--text-muted, #667781); }
.wf-rewind-drawer-close {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--text-secondary, #8696a0);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
}
.wf-rewind-drawer-close:hover { background: var(--background-default-hover, rgba(255,255,255,0.06)); color: var(--text-primary, #e9edef); }
.wf-rewind-drawer-list {
    flex: 1;
    overflow-y: auto;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
}
.wf-rewind-version-card {
    padding: 12px;
    border-radius: 8px;
    background: var(--input-background, #2a3942);
    border: 1px solid var(--border-subtle, #222e35);
}
.wf-rewind-version-card.wf-version-deleted {
    border-left: 3px solid var(--wds-cool-gray-negative, #ea4335);
}
.wf-version-meta {
    display: flex;
    justify-content: space-between;
    font-size: 11.5px;
    color: var(--text-muted, #667781);
    margin-bottom: 6px;
}
.wf-version-body { font-size: 13px; color: var(--text-primary, #e9edef); line-height: 1.4; word-break: break-word; }

/* Toast */
.wf-revoke-toast {
    position: fixed;
    bottom: 24px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--panel-header-background, #202c33);
    color: var(--text-primary, #e9edef);
    padding: 10px 18px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle, #222e35);
    box-shadow: 0 4px 16px rgba(0,0,0,0.3);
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

import { notifyHostStateChanged, type PluginContext } from "@whatsforge/core";
import { chatMessages, createChatMessageIndex, lookupChatMessage } from "../shared/message-model";
import { isMessageBubble, isSerializedMessageId, jidOf, serializeKey } from "../shared/safety";
import { isVisibleElement, messageScroller } from "../shared/surfaces";

type Model = Record<string, any>;
type ReadThrough = { id: string; held: number; total: number };
type Reading = {
    seen: string[];
    mentions: string[];
    anchor?: string | undefined;
    offset?: number | undefined;
    through?: ReadThrough | undefined;
    updated: number;
};
const MAX_SEEN = 5000;
const MAX_CHATS = 200;
const TTL = 90 * 86400_000;
const PASSIVE_DWELL_MS = 550;
const SCROLL_DWELL_MS = 180;
const USER_SCROLL_WINDOW_MS = 1500;
const RESTORE_WAIT_MS = 2500;
const RESTORE_SETTLE_MS = 150;
const BOTTOM_SNAP_PX = 16;
const LOCAL_READING_COMPACT_KEY = "whatsforge.local_reading_compact";
const LOCAL_READING_IDB_NAME = "whatsforge_local_reading_v1";
const LOCAL_READING_IDB_STORE = "ledgers";

function compactReadingEntry(value: Reading): Reading {
    return {
        seen: value.seen.slice(-2),
        mentions: value.mentions.slice(-25),
        anchor: value.anchor,
        offset: value.offset,
        through: value.through,
        updated: value.updated
    };
}

function openReadingDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    return new Promise(resolve => {
        try {
            const req = indexedDB.open(LOCAL_READING_IDB_NAME, 1);
            req.onupgradeneeded = () => {
                if (!req.result.objectStoreNames.contains(LOCAL_READING_IDB_STORE)) {
                    req.result.createObjectStore(LOCAL_READING_IDB_STORE, { keyPath: "id" });
                }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = req.onblocked = () => resolve(null);
        } catch {
            resolve(null);
        }
    });
}

/** Device-local observations only. Never changes native models or sends receipts. */
export class LocalReading {
    private chats = new Map<string, Reading>();
    dirty = false;
    constructor(
        private storage?: Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>,
        private key = ""
    ) {
        if (!storage || !key) return;
        this.loadPayload(storage.getItem(key));
        if (this.chats.size === 0) {
            try {
                const compact = JSON.parse(storage.getItem(LOCAL_READING_COMPACT_KEY) || "null");
                if (compact?.version === 1 && compact.key === key && Array.isArray(compact.chats)) {
                    this.loadPayload(JSON.stringify({ version: 1, chats: compact.chats }));
                }
            } catch {
                // Ignore corrupt compact snapshot.
            }
        }
    }
    private loadPayload(raw: string | null): void {
        if (!raw) return;
        try {
            const data = JSON.parse(raw);
            if (data?.version !== 1 || !Array.isArray(data.chats)) return;
            for (const entry of data.chats.slice(-MAX_CHATS)) {
                if (!Array.isArray(entry)) continue;
                const [jid, value] = entry;
                if (
                    !jidOf(jid) ||
                    !value ||
                    !Array.isArray(value.seen) ||
                    !Number.isFinite(value.updated) ||
                    value.updated < Date.now() - TTL
                )
                    continue;
                this.chats.set(jid, {
                    seen: [
                        ...new Set<string>(
                            value.seen.filter(
                                (id: unknown) => typeof id === "string" && isSerializedMessageId(id)
                            )
                        )
                    ].slice(-MAX_SEEN),
                    mentions: Array.isArray(value.mentions)
                        ? [
                              ...new Set<string>(
                                  value.mentions.filter(
                                      (id: unknown) => typeof id === "string" && isSerializedMessageId(id)
                                  )
                              )
                          ].slice(-MAX_SEEN)
                        : [],
                    anchor: isSerializedMessageId(value.anchor) ? value.anchor : undefined,
                    offset: Number.isFinite(value.offset) ? value.offset : undefined,
                    through:
                        isSerializedMessageId(value.through?.id) &&
                        Number.isSafeInteger(value.through?.held) &&
                        value.through.held > 0 &&
                        Number.isSafeInteger(value.through?.total) &&
                        value.through.total >= value.through.held
                            ? { id: value.through.id, held: value.through.held, total: value.through.total }
                            : undefined,
                    updated: value.updated
                });
            }
        } catch {
            /* Corrupt/unavailable storage starts an empty local ledger. */
        }
    }
    mergeHydrated(chats: unknown): void {
        if (!Array.isArray(chats)) return;
        for (const entry of chats.slice(-MAX_CHATS)) {
            if (!Array.isArray(entry)) continue;
            const [jid, value] = entry;
            if (
                !jidOf(jid) ||
                !value ||
                !Array.isArray(value.seen) ||
                !Number.isFinite(value.updated) ||
                value.updated < Date.now() - TTL
            ) {
                continue;
            }
            const cur = this.chats.get(jid);
            const hydratedSeen = value.seen.filter(
                (id: unknown): id is string => typeof id === "string" && isSerializedMessageId(id)
            );
            const hydratedMentions = Array.isArray(value.mentions)
                ? value.mentions.filter(
                      (id: unknown): id is string => typeof id === "string" && isSerializedMessageId(id)
                  )
                : [];
            if (!cur) {
                this.chats.set(jid, {
                    seen: [...new Set<string>(hydratedSeen)].slice(-MAX_SEEN),
                    mentions: [...new Set<string>(hydratedMentions)].slice(-MAX_SEEN),
                    anchor: isSerializedMessageId(value.anchor) ? value.anchor : undefined,
                    offset: Number.isFinite(value.offset) ? value.offset : undefined,
                    through:
                        isSerializedMessageId(value.through?.id) &&
                        Number.isSafeInteger(value.through?.held) &&
                        value.through.held > 0 &&
                        Number.isSafeInteger(value.through?.total) &&
                        value.through.total >= value.through.held
                            ? { id: value.through.id, held: value.through.held, total: value.through.total }
                            : undefined,
                    updated: value.updated
                });
            } else {
                cur.seen = [...new Set<string>([...hydratedSeen, ...cur.seen])].slice(-MAX_SEEN);
                cur.mentions = [...new Set<string>([...hydratedMentions, ...cur.mentions])].slice(-MAX_SEEN);
            }
        }
    }
    ledgerSnapshot(): { version: number; chats: Array<[string, Reading]> } {
        return { version: 1, chats: [...this.chats] };
    }
    compactSnapshot(): { version: number; key: string; chats: Array<[string, Reading]> } {
        return {
            version: 1,
            key: this.key,
            chats: [...this.chats].map(([jid, value]) => [jid, compactReadingEntry(value)])
        };
    }
    anchor(jid: string): string | undefined {
        return this.chats.get(jid)?.anchor;
    }
    snapshot(jid: string): string[] {
        return [...(this.chats.get(jid)?.seen ?? [])];
    }
    mentions(jid: string): string[] {
        return [...(this.chats.get(jid)?.mentions ?? [])];
    }
    rememberMentions(jid: string, ids: string[]): boolean {
        const previous = this.chats.get(jid);
        const mentions = new Set(previous?.mentions);
        for (const id of ids) if (isSerializedMessageId(id)) mentions.add(id);
        if (mentions.size === (previous?.mentions.length ?? 0)) return false;
        this.store(jid, {
            seen: [],
            ...previous,
            mentions: [...mentions].slice(-MAX_SEEN),
            updated: Date.now()
        });
        return true;
    }
    private store(jid: string, value: Reading): void {
        this.dirty = true;
        this.chats.delete(jid);
        this.chats.set(jid, value);
        while (this.chats.size > MAX_CHATS) this.chats.delete(this.chats.keys().next().value!);
    }
    offset(jid: string): number {
        return this.chats.get(jid)?.offset ?? 0;
    }
    observe(jid: string, ids: string[], anchor?: string, offset?: number): boolean {
        const previous = this.chats.get(jid);
        const seen = new Set(previous?.seen);
        for (const id of ids) if (isSerializedMessageId(id)) seen.add(id);
        const nextAnchor = anchor || previous?.anchor;
        const nextOffset = Number.isFinite(offset) ? Math.round(offset!) : previous?.offset;
        if (
            seen.size === (previous?.seen.length ?? 0) &&
            nextAnchor === previous?.anchor &&
            nextOffset === previous?.offset
        )
            return false;
        this.store(jid, {
            seen: [...seen].slice(-MAX_SEEN),
            mentions: previous?.mentions ?? [],
            anchor: nextAnchor,
            offset: nextOffset,
            through: previous?.through,
            updated: Date.now()
        });
        return true;
    }
    /** The user reads through a position; older, unloaded messages count too. */
    readThrough(
        jid: string,
        total: number,
        before: string[],
        after: string[],
        anchor: string,
        offset?: number
    ): boolean {
        const id = before.at(-1);
        if (!id || total <= 0) return false;
        const later = new Set(after);
        const observed = this.observe(
            jid,
            [...before, ...this.mentions(jid).filter(key => !later.has(key))],
            anchor,
            offset
        );
        const value = this.chats.get(jid)!;
        const held = Math.max(0, total - after.length);
        const current = this.held(jid, total);
        if (held < current) return observed; // Browsing older history moves the viewport, not the read frontier.
        if (value.through?.id === id && value.through.held === held && value.through.total === total)
            return observed;
        this.store(jid, { ...value, through: { id, held, total }, updated: Date.now() });
        return true;
    }
    private held(jid: string, total: number): number {
        const value = this.chats.get(jid);
        // Read receipts retire the oldest prefix. New arrivals never inherit a held count.
        const held = value?.through
            ? value.through.held - Math.max(0, value.through.total - total)
            : (value?.seen.length ?? 0);
        return Math.min(Math.max(0, total), Math.max(0, held));
    }
    reconcile(jid: string, total: number, pending?: string[]): boolean {
        const value = this.chats.get(jid);
        if (!value) return false;
        const before = value.seen.length;
        const beforeMentions = value.mentions.length;
        const beforeThrough = value.through;
        if (total === 0) {
            value.seen = [];
            value.mentions = [];
            value.through = undefined;
        }
        // A full native unread window safely retires receipts sent on another device.
        else if (pending && pending.length >= total) {
            const current = new Set(pending.slice(-total));
            value.seen = value.seen.filter(id => current.has(id));
            value.mentions = value.mentions.filter(id => current.has(id));
        } else {
            if (value.seen.length > total) value.seen = value.seen.slice(-total);
            if (value.mentions.length > total) value.mentions = value.mentions.slice(-total);
        }
        if (value.through && total > 0) {
            const index = pending?.indexOf(value.through.id) ?? -1;
            if (index >= 0) {
                // Reconciliation may retire reading, never invent it: a new native
                // count can arrive before those messages join the loaded tail.
                const held = Math.min(this.held(jid, total), total - (pending!.length - index - 1));
                if (held !== value.through.held || total !== value.through.total)
                    value.through = { ...value.through, held, total };
                value.seen = [...new Set([...value.seen, ...pending!.slice(0, index + 1)])].slice(-MAX_SEEN);
            } else if (pending && pending.length >= total) {
                // A complete unread window no longer containing the frontier means it was acknowledged.
                value.through = undefined;
            } else if (value.through.total !== total) {
                value.through = { ...value.through, held: this.held(jid, total), total };
            }
        }
        const changed =
            value.seen.length !== before ||
            value.mentions.length !== beforeMentions ||
            value.through !== beforeThrough;
        this.dirty ||= changed;
        return changed;
    }
    counts(jid: string, total: number): { count: number; kind: "unseen" | "held" } {
        const held = this.held(jid, total);
        const unseen = Math.max(0, total - held);
        return { count: unseen || held, kind: unseen ? "unseen" : "held" };
    }
    acknowledge(jid: string, ids: string[]): void {
        const value = this.chats.get(jid);
        if (value) {
            const sent = new Set(ids);
            if (value.seen.some(id => sent.has(id)) || value.mentions.some(id => sent.has(id)))
                this.dirty = true;
            value.seen = value.seen.filter(id => !sent.has(id));
            value.mentions = value.mentions.filter(id => !sent.has(id));
            if (value.through && sent.has(value.through.id)) {
                value.through = undefined;
                this.dirty = true;
            }
        }
    }
    save(compactOnly = false): boolean {
        if (!this.storage || !this.key) return false;
        try {
            const compact = this.compactSnapshot();
            this.storage.setItem(LOCAL_READING_COMPACT_KEY, JSON.stringify(compact));
            if (compactOnly) {
                this.storage.removeItem?.(this.key);
            } else {
                this.storage.setItem(this.key, JSON.stringify({ version: 1, chats: [...this.chats] }));
            }
            this.dirty = false;
            notifyHostStateChanged();
            return true;
        } catch {
            return false;
        }
    }
}

export function pendingMessageIds(chat: Model, isUnreadType?: (message: Model) => boolean): string[] {
    const total = Number(chat.unreadCount);
    if (!Number.isInteger(total) || total <= 0) return [];
    const models = chatMessages(chat);
    if (isUnreadType) {
        // Match the host's unread window with one reverse pass. Calling
        // chat.isUnreadMsg for every model repeats that same walk quadratically.
        const pending: string[] = [];
        for (let index = models.length - 1; index >= 0 && pending.length < total; index--) {
            const message = models[index]!;
            if (isUnreadType(message)) pending.push(serializeKey(message.id));
        }
        return pending.reverse();
    }
    if (typeof chat.isUnreadMsg === "function") {
        return models.filter(msg => chat.isUnreadMsg(msg)).map(msg => serializeKey(msg.id));
    }
    return models
        .filter((msg: Model) => {
            const id = serializeKey(msg.id);
            return (
                id.startsWith("false_") &&
                msg.isNotification !== true &&
                !["notification", "gp2", "protocol", "reaction", "ciphertext"].includes(msg.type)
            );
        })
        .map((msg: Model) => serializeKey(msg.id))
        .slice(-total);
}

export function pendingMentionIds(chat: Model, pendingIds = pendingMessageIds(chat)): string[] {
    const total = Number(chat.unreadCount);
    if (!Number.isInteger(total) || total <= 0) return [];
    const pending = new Set(pendingIds);
    const live = chat.unreadMentionMetadata?.unreadMentionCollection?.getModelsArray?.() ?? [];
    const persisted = Array.isArray(chat.unreadMentionsOfMe) ? chat.unreadMentionsOfMe : [];
    // Persisted mentions can include old records. Only a live mention or a known
    // unread message is evidence; a nonzero chat counter alone is insufficient.
    return [
        ...new Set<string>([
            ...live.map((mention: Model) => serializeKey(mention.id)),
            ...persisted
                .map((mention: Model) => serializeKey(mention.id))
                .filter((id: string) => pending.has(id))
        ])
    ].filter(isSerializedMessageId);
}

function isViewportCoveredByModal(viewport: DOMRect): boolean {
    const dialogs = document.querySelectorAll(
        "[role='dialog'], .wf-dialog-backdrop, #whatsforge-panel-mount"
    );
    for (const element of dialogs) {
        if (!isVisibleElement(element)) continue;
        const rect = element.getBoundingClientRect();
        // Adjacent native rectangles can overlap by fractional-pixel rounding
        // under zoom. A shared edge is not a dialog covering the messages.
        if (
            Math.min(rect.right, viewport.right) - Math.max(rect.left, viewport.left) > 1 &&
            Math.min(rect.bottom, viewport.bottom) - Math.max(rect.top, viewport.top) > 1
        ) {
            return true;
        }
    }
    return false;
}

function measureVisibleReadThrough(
    rows: readonly HTMLElement[],
    rowIds: ReadonlyMap<HTMLElement, string>,
    scroller: HTMLElement | undefined,
    viewport: DOMRect,
    pendingSet: ReadonlySet<string>,
    dwell: Map<string, number>,
    dwellMs: number,
    now: number
): {
    seen: string[];
    anchor: string | undefined;
    offset: number | undefined;
    minRemaining: number;
} {
    const bottom = Math.min(viewport.bottom, window.innerHeight);
    const top = Math.max(viewport.top, 0);
    const atBottom = Boolean(
        scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= BOTTOM_SNAP_PX
    );
    const scale = scroller?.offsetHeight ? viewport.height / scroller.offsetHeight : 1;

    const visible = new Set<string>();
    const seen: string[] = [];
    let anchor: string | undefined;
    let offset: number | undefined;
    let minRemaining = Number.POSITIVE_INFINITY;

    for (const row of rows) {
        const id = rowIds.get(row);
        // React can reuse #main before its rows are replaced on a chat switch.
        if (!id) continue;
        const rect = row.getBoundingClientRect();
        if (rect.height <= 0 || rect.width <= 0 || rect.right <= 0 || rect.left >= window.innerWidth) {
            continue;
        }
        const visibleTop = Math.max(rect.top, top);
        const visibleBottom = Math.min(rect.bottom, bottom);
        const visibleHeight = visibleBottom - visibleTop;
        const minVisible = Math.min(rect.height, 24);
        const bottomInView = rect.bottom <= bottom + 4;
        const reachedBottomEdge = bottomInView || (atBottom && rect.top < bottom - 8);
        if (visibleHeight < minVisible || !reachedBottomEdge) continue;

        visible.add(id);
        let startedAt = dwell.get(id);
        if (startedAt === undefined) {
            startedAt = now;
            dwell.set(id, startedAt);
        }
        const elapsed = now - startedAt;
        if (elapsed < dwellMs) {
            const remaining = dwellMs - elapsed;
            if (remaining < minRemaining) minRemaining = remaining;
            continue;
        }
        if (pendingSet.has(id)) seen.push(id);
        anchor = id;
        offset = (rect.top - viewport.top) / scale;
    }

    for (const id of dwell.keys()) {
        if (!visible.has(id)) dwell.delete(id);
    }

    return { seen, anchor, offset, minRemaining };
}

export function startLocalReading(
    ctx: PluginContext,
    onChange?: () => void
): { ledger: () => LocalReading; refresh: () => void } {
    let account = "";
    let reading = new LocalReading();
    let activeJid = "";
    const dwell = new Map<string, number>();
    let restoring = false;
    let aligningScroll = false;
    let restoreTarget:
        | { jid: string; anchor: string; until: number; ready: boolean; explicit: boolean }
        | undefined;
    let explicitJid = "";
    let openingResume = false;
    let generation = 0;
    let stopped = false;
    let lastUserScrollAt = 0;
    let dwellTimer: ReturnType<typeof setTimeout> | undefined;
    let rafHandle: number | undefined;
    let scheduledTimer: ReturnType<typeof setTimeout> | undefined;
    let observerTimer: ReturnType<typeof setTimeout> | undefined;
    let attachedMain: Element | null = null;
    let attachedScroller: HTMLElement | null = null;
    let mainObserver: MutationObserver | undefined;
    let detachDomListeners: (() => void) | undefined;
    const bound = new WeakSet<object>();
    const enabled = () => ctx.settings.manualReadReceipts === true;

    const clearObserverTimer = () => {
        if (observerTimer !== undefined) {
            clearTimeout(observerTimer);
            observerTimer = undefined;
        }
    };

    const clearDwellTimer = () => {
        if (dwellTimer !== undefined) {
            clearTimeout(dwellTimer);
            dwellTimer = undefined;
        }
    };

    const clearDwell = () => {
        dwell.clear();
        clearDwellTimer();
    };

    let readingDb: IDBDatabase | null = null;
    let readingDbAccount = "";

    const ensureReadingDb = async (acct: string): Promise<void> => {
        if (!acct || readingDbAccount === acct) return;
        readingDbAccount = acct;
        const db = await openReadingDb();
        if (!db || stopped) {
            db?.close();
            return;
        }
        readingDb?.close();
        readingDb = db;
        const key = `whatsforge.local_reading.v1:${acct}`;
        try {
            const rec = await new Promise<{ id: string; chats?: unknown } | undefined>(resolve => {
                const req = db
                    .transaction(LOCAL_READING_IDB_STORE)
                    .objectStore(LOCAL_READING_IDB_STORE)
                    .get(key);
                req.onsuccess = () => resolve(req.result as { id: string; chats?: unknown } | undefined);
                req.onerror = () => resolve(undefined);
            });
            if (!stopped && readingDbAccount === acct && rec?.chats) {
                reading.mergeHydrated(rec.chats);
            }
        } catch {
            // Best-effort IndexedDB hydration.
        }
    };

    const persist = () => {
        if (!reading.dirty) return;
        const useCompactOnly = readingDb !== null;
        const saved = reading.save(useCompactOnly);
        if (readingDb && account) {
            try {
                const tx = readingDb.transaction(LOCAL_READING_IDB_STORE, "readwrite");
                tx.objectStore(LOCAL_READING_IDB_STORE).put({
                    id: `whatsforge.local_reading.v1:${account}`,
                    chats: reading.ledgerSnapshot().chats
                });
            } catch {
                // Compact summary remains preserved in localStorage.
            }
        }
        ctx.reportFeature?.(
            "Local reading storage",
            saved ? "ready" : "degraded",
            saved
                ? "Reading progress is saved on this device."
                : "Progress is in memory; account identity or local storage is unavailable."
        );
    };

    const scheduleRefresh = () => {
        clearObserverTimer();
        if (stopped || rafHandle !== undefined || scheduledTimer !== undefined) return;
        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
            rafHandle = window.requestAnimationFrame(() => {
                rafHandle = undefined;
                if (!stopped) refresh();
            });
            return;
        }
        scheduledTimer = setTimeout(() => {
            scheduledTimer = undefined;
            if (!stopped) refresh();
        }, 16);
    };

    const scheduleObserverRefresh = () => {
        if (
            stopped ||
            rafHandle !== undefined ||
            scheduledTimer !== undefined ||
            observerTimer !== undefined
        ) {
            return;
        }
        observerTimer = setTimeout(() => {
            observerTimer = undefined;
            if (!stopped) scheduleRefresh();
        }, 80);
    };

    const markUserInteraction = () => {
        lastUserScrollAt = Date.now();
        if (restoreTarget && !restoreTarget.explicit) restoreTarget = undefined;
        else if (restoreTarget?.ready) restoreTarget = undefined;
        restoring = false;
        scheduleRefresh();
    };

    const ensureDomBindings = (main: Element | null, scroller: HTMLElement | undefined) => {
        const nextScroller = scroller ?? null;
        if (main === attachedMain && nextScroller === attachedScroller) return;
        detachDomListeners?.();
        detachDomListeners = undefined;
        mainObserver?.disconnect();
        mainObserver = undefined;
        attachedMain = main;
        attachedScroller = nextScroller;
        if (!main || stopped) return;

        const onScroll = (event: Event) => {
            if (aligningScroll) return;
            if (nextScroller && event.target !== nextScroller) return;
            markUserInteraction();
        };
        const onUserMove = () => {
            markUserInteraction();
        };
        const cleanups: Array<() => void> = [];
        const add = (target: EventTarget, event: string, handler: EventListener, capture = false) => {
            target.addEventListener(event, handler, { passive: true, capture });
            cleanups.push(() => target.removeEventListener(event, handler, { capture }));
        };
        // Scroll does not bubble, so capturing on #main catches scrolls even before
        // WhatsApp mounts the inner message bubbles or swaps the scroller element.
        add(main, "scroll", onScroll, true);
        add(main, "wheel", onUserMove);
        add(main, "pointerdown", onUserMove);
        add(main, "touchstart", onUserMove);
        detachDomListeners = () => {
            for (const fn of cleanups) fn();
        };

        if (typeof MutationObserver !== "undefined") {
            try {
                mainObserver = new MutationObserver(() => {
                    if (!stopped) scheduleObserverRefresh();
                });
                mainObserver.observe(nextScroller ?? main, { childList: true, subtree: true });
            } catch {
                mainObserver = undefined;
            }
        }
    };

    const refresh = () => {
        if (stopped) return;
        const me = ctx.alias("meUser") as Model | undefined;
        const nextAccount = jidOf(me?.getMaybeMePnUser?.()) || jidOf(me?.getMaybeMeLidUser?.());
        if (nextAccount && nextAccount !== account) {
            persist();
            account = nextAccount;
            reading = new LocalReading(localStorage, `whatsforge.local_reading.v1:${account}`);
            void ensureReadingDb(account);
            activeJid = "";
            clearDwell();
            generation++;
            restoreTarget = undefined;
            explicitJid = "";
        }
        const cmd = (ctx.alias("cmd") as Model | undefined)?.Cmd;
        if (
            cmd &&
            !bound.has(cmd) &&
            typeof cmd.openChatFromUnread === "function" &&
            typeof cmd.openChatAt === "function"
        ) {
            bound.add(cmd);
            ctx.wrap(
                cmd,
                "openChatAt",
                (original, ...args) => {
                    if (!openingResume) {
                        generation++;
                        explicitJid = jidOf((args[0] as Model | undefined)?.chat?.id);
                        restoreTarget = undefined;
                        restoring = false;
                    }
                    return original(...args);
                },
                "preserve explicit message navigation"
            );
            ctx.wrap(
                cmd,
                "openChatFromUnread",
                (original, ...args) => {
                    const options = args[0] as Model | undefined;
                    const chat = options?.chat;
                    const jid = jidOf(chat?.id);
                    const anchor = reading.anchor(jid);
                    generation++;
                    restoreTarget = undefined;
                    restoring = false;
                    explicitJid = options?.msgContext ? jid : "";
                    clearDwell();
                    if (
                        !enabled() ||
                        options?.threadId != null ||
                        !ctx.inScope(chat) ||
                        !anchor ||
                        options?.msgContext
                    )
                        return original(...args);
                    const msg = (ctx.alias("messages") as Model | undefined)?.MsgCollection?.get?.(anchor);
                    const search = ctx.alias("chatSearch") as Model | undefined;
                    const keys = ctx.alias("msgKey") as Model | undefined;
                    const fromString = keys?.default?.fromString ?? keys?.MsgKey?.fromString;
                    let context: Model | undefined;
                    try {
                        if (
                            typeof search?.getSearchContext === "function" &&
                            (msg?.id || typeof fromString === "function")
                        ) {
                            context = search.getSearchContext({
                                chat,
                                msgKey: msg?.id ?? fromString(anchor)
                            });
                        } else if (typeof msg?.getMsgChunk === "function") {
                            context = { collection: msg.getMsgChunk(), promise: Promise.resolve(), msg };
                        }
                        if (!context?.collection) return original(...args);
                        const target = {
                            jid,
                            anchor,
                            until: Date.now() + 10_000,
                            ready: false,
                            explicit: true
                        };
                        restoreTarget = target;
                        openingResume = true;
                        const result = cmd.openChatAt({
                            ...options,
                            msgContext: { ...context, highlightMsg: false, enableAnimation: false }
                        });
                        const complete = (value: unknown) => {
                            if (!stopped && restoreTarget === target) {
                                if (value === false) restoreTarget = undefined;
                                else target.ready = true;
                                scheduleRefresh();
                            }
                            return value;
                        };
                        if (!result || typeof result.then !== "function") return complete(result);
                        return Promise.resolve(result).then(complete, () => {
                            // A later chat/mention navigation always wins over a failed resume.
                            if (stopped || restoreTarget !== target) return false;
                            restoreTarget = undefined;
                            ctx.reportFeature?.(
                                "Local reading resume",
                                "degraded",
                                "The saved message could not be opened. Using the normal chat position."
                            );
                            return original(...args);
                        });
                    } catch {
                        restoreTarget = undefined;
                        ctx.reportFeature?.(
                            "Local reading resume",
                            "degraded",
                            "Saved history is unavailable. Using the normal chat position."
                        );
                        return original(...args);
                    } finally {
                        openingResume = false;
                    }
                },
                "local reading resume"
            );
        }
        if (!enabled()) {
            activeJid = "";
            clearDwell();
            ensureDomBindings(null, undefined);
            return;
        }
        const chat = (ctx.alias("chats") as Model | undefined)?.ChatCollection?.getActive?.();
        const jid = jidOf(chat?.id);
        const main = document.querySelector("#main");
        if (!chat || !jid || !main || !ctx.inScope(chat)) {
            activeJid = "";
            clearDwell();
            ensureDomBindings(null, undefined);
            return;
        }

        // Fast exit when the window is hidden/unfocused and no resume alignment is pending.
        const inactiveWindow = document.visibilityState === "hidden" || !document.hasFocus();
        if (inactiveWindow && restoreTarget?.jid !== jid) {
            if (jid !== activeJid) {
                activeJid = jid;
                generation++;
                restoreTarget = undefined;
                restoring = false;
            }
            clearDwell();
            return;
        }

        const scroller = messageScroller(main);
        ensureDomBindings(main, scroller);

        const rows = [...main.querySelectorAll<HTMLElement>("div[data-id]")].filter(isMessageBubble);
        const msgIndex = createChatMessageIndex(chat);
        const models = msgIndex.models;
        const rowIds = new Map<HTMLElement, string>();
        for (const row of rows) {
            const matched = lookupChatMessage(msgIndex, row.dataset.id!);
            if (matched) rowIds.set(row, serializeKey(matched.id));
        }

        if (jid !== activeJid) {
            activeJid = jid;
            clearDwell();
            generation++;
            if (restoreTarget?.jid !== jid) restoreTarget = undefined;
            const savedAnchor = reading.anchor(jid);
            if (savedAnchor && explicitJid !== jid && !restoreTarget) {
                const anchorPresent = rows.some(row => rowIds.get(row) === savedAnchor);
                // Only wait for scroll restoration when the saved anchor is already mounted
                // or the chat rows have not rendered yet. Never stall for 3s when WhatsApp
                // has already opened the chat at the bottom with newer messages.
                if (anchorPresent || rowIds.size === 0) {
                    restoreTarget = {
                        jid,
                        anchor: savedAnchor,
                        until: Date.now() + RESTORE_WAIT_MS,
                        ready: true,
                        explicit: false
                    };
                }
            }
            restoring = false;
        }

        if (restoreTarget?.jid === jid) {
            const row = rows.find(candidate => rowIds.get(candidate) === restoreTarget!.anchor);
            if (restoreTarget.ready && row && scroller) {
                restoring = true;
                const scale = scroller.offsetHeight
                    ? scroller.getBoundingClientRect().height / scroller.offsetHeight
                    : 1;
                aligningScroll = true;
                try {
                    scroller.scrollTop +=
                        (row.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / scale -
                        reading.offset(jid);
                } finally {
                    aligningScroll = false;
                }
                restoreTarget = undefined;
                const current = generation;
                ctx.timeout(() => {
                    if (!stopped && current === generation) {
                        restoring = false;
                        scheduleRefresh();
                    }
                }, RESTORE_SETTLE_MS);
            } else if (!restoreTarget.explicit && rowIds.size > 0) {
                // Real chat rows finished rendering without the older saved anchor; stop waiting immediately.
                restoreTarget = undefined;
            } else if (Date.now() >= restoreTarget.until) {
                restoreTarget = undefined;
                ctx.reportFeature?.(
                    "Local reading resume",
                    "degraded",
                    "The saved message is not available in loaded history."
                );
            } else {
                clearDwell();
                return;
            }
        }

        if (restoring || inactiveWindow || !isVisibleElement(main)) {
            clearDwell();
            return;
        }

        const viewport = (scroller ?? main).getBoundingClientRect();
        if (isViewportCoveredByModal(viewport)) {
            clearDwell();
            return;
        }

        const getters = ctx.alias("msgGetters") as Model | undefined;
        const pending = pendingMessageIds(chat, getters?.getIsUnreadType);
        const total = Number(chat.unreadCount);
        let changed = reading.rememberMentions(jid, pendingMentionIds(chat, pending));
        if (Number.isInteger(total) && total >= 0) {
            if (reading.reconcile(jid, total, pending)) changed = true;
        }

        const pendingSet = new Set(pending);
        const now = Date.now();
        const dwellMs = now - lastUserScrollAt <= USER_SCROLL_WINDOW_MS ? SCROLL_DWELL_MS : PASSIVE_DWELL_MS;
        const { seen, anchor, offset, minRemaining } = measureVisibleReadThrough(
            rows,
            rowIds,
            scroller,
            viewport,
            pendingSet,
            dwell,
            dwellMs,
            now
        );

        clearDwellTimer();
        if (Number.isFinite(minRemaining) && !stopped) {
            dwellTimer = setTimeout(
                () => {
                    dwellTimer = undefined;
                    if (!stopped) refresh();
                },
                Math.max(16, Math.ceil(minRemaining) + 5)
            );
        }

        if (anchor && Number.isInteger(total) && total > 0) {
            const position = msgIndex.positionByFull.get(anchor) ?? -1;
            const before: string[] = [];
            for (let i = 0; i <= position; i++) {
                const key = serializeKey(models[i]!.id);
                if (pendingSet.has(key)) before.push(key);
            }
            const reached = new Set(before);
            const after = pending.filter(id => !reached.has(id));
            const lastReceived = serializeKey(chat.lastReceivedKey);
            const hasLatestTail =
                pending.length >= total || Boolean(lastReceived && msgIndex.byFull.has(lastReceived));
            if (hasLatestTail && before.length) {
                if (reading.readThrough(jid, total, before, after, anchor, offset)) changed = true;
            } else if (reading.observe(jid, [...before, ...seen], anchor, offset)) {
                changed = true;
            }
        } else if (reading.observe(jid, seen, anchor, offset)) {
            changed = true;
        }

        if (changed) onChange?.();
        ctx.reportFeature?.(
            "Local reading",
            "ready",
            "Green counts unseen messages; yellow counts locally read messages with receipts held."
        );
    };

    ctx.onMessage("added", msg => {
        if (!activeJid || !enabled()) return;
        const remote = jidOf((msg.id as Record<string, unknown> | undefined)?.remote) || jidOf(msg.from);
        if (remote === activeJid) scheduleRefresh();
    });
    if (typeof window !== "undefined") {
        ctx.listen(window, "focus", scheduleRefresh);
        ctx.listen(window, "blur", clearDwell);
    }
    if (typeof document !== "undefined") {
        ctx.listen(document, "visibilitychange", () => {
            if (document.visibilityState === "hidden") clearDwell();
            else scheduleRefresh();
        });
        ctx.listen(
            document,
            "keydown",
            event => {
                const key = (event as KeyboardEvent).key;
                if (
                    key === "PageDown" ||
                    key === "PageUp" ||
                    key === "End" ||
                    key === "Home" ||
                    key === "ArrowDown" ||
                    key === "ArrowUp"
                ) {
                    if (attachedMain?.contains(event.target as Node | null)) markUserInteraction();
                }
            },
            { passive: true }
        );
    }

    ctx.interval(refresh, 2000);
    ctx.interval(persist, 2000);
    ctx.listen(window, "pagehide", persist);
    ctx.dispose(() => {
        stopped = true;
        generation++;
        clearDwellTimer();
        clearObserverTimer();
        if (rafHandle !== undefined && typeof window !== "undefined") {
            window.cancelAnimationFrame(rafHandle);
            rafHandle = undefined;
        }
        if (scheduledTimer !== undefined) {
            clearTimeout(scheduledTimer);
            scheduledTimer = undefined;
        }
        ensureDomBindings(null, undefined);
        persist();
        readingDb?.close();
        readingDb = null;
    });
    return { ledger: () => reading, refresh };
}

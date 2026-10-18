import type { PluginContext } from "@whatsforge/core";
import { chatMessages, messageMatchesId } from "../shared/message-model";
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

/** Device-local observations only. Never changes native models or sends receipts. */
export class LocalReading {
    private chats = new Map<string, Reading>();
    dirty = false;
    constructor(
        private storage?: Pick<Storage, "getItem" | "setItem">,
        private key = ""
    ) {
        if (!storage || !key) return;
        try {
            const data = JSON.parse(storage.getItem(key) || "null");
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
    ): void {
        const id = before.at(-1);
        if (!id || total <= 0) return;
        const later = new Set(after);
        this.observe(jid, [...before, ...this.mentions(jid).filter(key => !later.has(key))], anchor, offset);
        const value = this.chats.get(jid)!;
        const held = Math.max(0, total - after.length);
        const current = this.held(jid, total);
        if (held < current) return; // Browsing older history moves the viewport, not the read frontier.
        if (value.through?.id === id && value.through.held === held && value.through.total === total) return;
        this.store(jid, { ...value, through: { id, held, total }, updated: Date.now() });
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
    save(): boolean {
        if (!this.storage || !this.key) return false;
        try {
            this.storage.setItem(this.key, JSON.stringify({ version: 1, chats: [...this.chats] }));
            this.dirty = false;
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

export function startLocalReading(ctx: PluginContext): { ledger: () => LocalReading; refresh: () => void } {
    let account = "";
    let reading = new LocalReading();
    let activeJid = "";
    let dwell = new Map<string, number>();
    let restoring = false;
    let restoreTarget: { jid: string; anchor: string; until: number; ready: boolean } | undefined;
    let explicitJid = "";
    let openingResume = false;
    let generation = 0;
    let stopped = false;
    const bound = new WeakSet<object>();
    const enabled = () => ctx.settings.manualReadReceipts === true;
    const persist = () => {
        if (!reading.dirty) return;
        const saved = reading.save();
        ctx.reportFeature?.(
            "Local reading storage",
            saved ? "ready" : "degraded",
            saved
                ? "Reading progress is saved on this device."
                : "Progress is in memory; account identity or local storage is unavailable."
        );
    };
    const refresh = () => {
        const me = ctx.alias("meUser") as Model | undefined;
        const nextAccount = jidOf(me?.getMaybeMePnUser?.()) || jidOf(me?.getMaybeMeLidUser?.());
        if (nextAccount && nextAccount !== account) {
            persist();
            account = nextAccount;
            reading = new LocalReading(localStorage, `whatsforge.local_reading.v1:${account}`);
            activeJid = "";
            dwell.clear();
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
                    dwell.clear();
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
                        const target = { jid, anchor, until: Date.now() + 10_000, ready: false };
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
        const chat = (ctx.alias("chats") as Model | undefined)?.ChatCollection?.getActive?.();
        const jid = jidOf(chat?.id);
        const main = document.querySelector("#main");
        if (!enabled() || !chat || !jid || !main || !ctx.inScope(chat)) {
            activeJid = "";
            dwell.clear();
            return;
        }
        const rows = [...main.querySelectorAll<HTMLElement>("div[data-id]")].filter(isMessageBubble);
        const models = chatMessages(chat);
        const rowIds = new Map<HTMLElement, string>();
        for (const row of rows) {
            const matches = models.filter(msg => messageMatchesId(msg, row.dataset.id!));
            if (matches.length === 1) rowIds.set(row, serializeKey(matches[0]!.id));
        }
        const scroller = messageScroller(main);
        if (jid !== activeJid) {
            activeJid = jid;
            dwell.clear();
            generation++;
            if (restoreTarget?.jid !== jid) restoreTarget = undefined;
            const anchor = reading.anchor(jid);
            if (anchor && explicitJid !== jid && !restoreTarget)
                restoreTarget = { jid, anchor, until: Date.now() + 3000, ready: true };
            restoring = false;
        }
        if (restoreTarget?.jid === jid) {
            const row = rows.find(row => rowIds.get(row) === restoreTarget!.anchor);
            if (restoreTarget.ready && row && scroller) {
                restoring = true;
                const scale = scroller.offsetHeight
                    ? scroller.getBoundingClientRect().height / scroller.offsetHeight
                    : 1;
                scroller.scrollTop +=
                    (row.getBoundingClientRect().top - scroller.getBoundingClientRect().top) / scale -
                    reading.offset(jid);
                restoreTarget = undefined;
                const current = generation;
                ctx.timeout(() => {
                    if (!stopped && current === generation) restoring = false;
                }, 500);
            } else if (Date.now() >= restoreTarget.until) {
                restoreTarget = undefined;
                ctx.reportFeature?.(
                    "Local reading resume",
                    "degraded",
                    "The saved message is not available in loaded history."
                );
            } else {
                dwell.clear();
                return;
            }
        }
        const viewport = (scroller ?? main).getBoundingClientRect();
        const covered = [
            ...document.querySelectorAll("[role='dialog'], .wf-dialog-backdrop, #whatsforge-panel-mount")
        ].some(element => {
            if (!isVisibleElement(element)) return false;
            const rect = element.getBoundingClientRect();
            // Pinned-message strips use role=dialog while sitting above the scroller.
            return (
                rect.left < viewport.right &&
                rect.right > viewport.left &&
                rect.top < viewport.bottom &&
                rect.bottom > viewport.top
            );
        });
        if (
            restoring ||
            document.visibilityState === "hidden" ||
            !document.hasFocus() ||
            !isVisibleElement(main) ||
            covered
        ) {
            dwell.clear();
            return;
        }
        const getters = ctx.alias("msgGetters") as Model | undefined;
        const pending = pendingMessageIds(chat, getters?.getIsUnreadType);
        const total = Number(chat.unreadCount);
        reading.rememberMentions(jid, pendingMentionIds(chat, pending));
        if (Number.isInteger(total) && total >= 0) reading.reconcile(jid, total, pending);
        const pendingSet = new Set(pending);
        const now = Date.now();
        const visible = new Set<string>();
        const seen: string[] = [];
        let anchor: string | undefined;
        let offset: number | undefined;
        for (const row of rows) {
            const id = rowIds.get(row);
            // React can reuse #main before its rows are replaced on a chat switch.
            if (!id) continue;
            const rect = row.getBoundingClientRect();
            const bottom = Math.min(viewport.bottom, window.innerHeight);
            const top = Math.max(viewport.top, 0);
            if (
                rect.height <= 0 ||
                rect.width <= 0 ||
                rect.bottom > bottom + 1 ||
                rect.bottom < top + Math.min(rect.height, 32) ||
                rect.right <= 0 ||
                rect.left >= window.innerWidth
            )
                continue;
            visible.add(id);
            if (!dwell.has(id)) dwell.set(id, now);
            if (now - dwell.get(id)! < 750) continue;
            if (pendingSet.has(id)) seen.push(id);
            anchor = id;
            const scale = scroller?.offsetHeight ? viewport.height / scroller.offsetHeight : 1;
            offset = (rect.top - viewport.top) / scale;
        }
        dwell = new Map([...dwell].filter(([id]) => visible.has(id)));
        if (anchor && Number.isInteger(total) && total > 0) {
            const position = models.findIndex(model => serializeKey(model.id) === anchor);
            const before = models
                .slice(0, position + 1)
                .map(model => serializeKey(model.id))
                .filter(id => pendingSet.has(id));
            const reached = new Set(before);
            const after = pending.filter(id => !reached.has(id));
            const lastReceived = serializeKey(chat.lastReceivedKey);
            const hasLatestTail =
                pending.length >= total ||
                Boolean(lastReceived && models.some(model => serializeKey(model.id) === lastReceived));
            if (hasLatestTail && before.length)
                reading.readThrough(jid, total, before, after, anchor, offset);
            else reading.observe(jid, [...before, ...seen], anchor, offset);
        } else reading.observe(jid, seen, anchor, offset);
        ctx.reportFeature?.(
            "Local reading",
            "ready",
            "Green counts unseen messages; yellow counts locally read messages with receipts held."
        );
    };
    ctx.interval(refresh, 300);
    ctx.interval(persist, 2000);
    ctx.listen(window, "pagehide", persist);
    ctx.dispose(() => {
        stopped = true;
        generation++;
        persist();
    });
    return { ledger: () => reading, refresh };
}

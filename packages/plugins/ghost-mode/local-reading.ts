import type { PluginContext } from "@whatsforge/core";
import { isMessageBubble, isSerializedMessageId, jidOf, serializeKey } from "../shared/safety";
import { isVisibleElement, messageScroller } from "../shared/surfaces";

type Model = Record<string, any>;
type Reading = { seen: string[]; anchor?: string | undefined; updated: number };
const MAX_SEEN = 5000;
const MAX_CHATS = 200;
const TTL = 90 * 86400_000;

/** Device-local observations only. Never changes native models or sends receipts. */
export class LocalReading {
    private chats = new Map<string, Reading>();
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
                    anchor: isSerializedMessageId(value.anchor) ? value.anchor : undefined,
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
    observe(jid: string, ids: string[], anchor?: string): boolean {
        const previous = this.chats.get(jid);
        const seen = new Set(previous?.seen);
        for (const id of ids) if (isSerializedMessageId(id)) seen.add(id);
        const nextAnchor = anchor || previous?.anchor;
        if (seen.size === (previous?.seen.length ?? 0) && nextAnchor === previous?.anchor) return false;
        this.chats.delete(jid);
        this.chats.set(jid, { seen: [...seen].slice(-MAX_SEEN), anchor: nextAnchor, updated: Date.now() });
        while (this.chats.size > MAX_CHATS) this.chats.delete(this.chats.keys().next().value!);
        return true;
    }
    reconcile(jid: string, total: number, pending?: string[]): void {
        const value = this.chats.get(jid);
        if (!value) return;
        if (total === 0) value.seen = [];
        // A full native unread window safely retires receipts sent on another device.
        else if (pending && pending.length >= total) {
            const current = new Set(pending.slice(-total));
            value.seen = value.seen.filter(id => current.has(id));
        } else if (value.seen.length > total) value.seen = value.seen.slice(-total);
    }
    counts(jid: string, total: number): { count: number; kind: "unseen" | "held" } {
        const held = Math.min(Math.max(0, total), this.chats.get(jid)?.seen.length ?? 0);
        const unseen = Math.max(0, total - held);
        return { count: unseen || held, kind: unseen ? "unseen" : "held" };
    }
    acknowledge(jid: string, ids: string[]): void {
        const value = this.chats.get(jid);
        if (value) {
            const sent = new Set(ids);
            value.seen = value.seen.filter(id => !sent.has(id));
        }
    }
    save(): boolean {
        if (!this.storage || !this.key) return false;
        try {
            this.storage.setItem(this.key, JSON.stringify({ version: 1, chats: [...this.chats] }));
            return true;
        } catch {
            return false;
        }
    }
}

export function pendingMessageIds(chat: Model): string[] {
    const total = Number(chat.unreadCount);
    if (!Number.isInteger(total) || total <= 0) return [];
    const models = chat.msgs?.getModelsArray?.() ?? chat.msgs?.models;
    if (!Array.isArray(models)) return [];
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

export function startLocalReading(ctx: PluginContext): { ledger: () => LocalReading; refresh: () => void } {
    let account = "";
    let reading = new LocalReading();
    let dirty = false;
    let activeJid = "";
    let dwell = new Map<string, number>();
    let restoring = false;
    let generation = 0;
    let stopped = false;
    const bound = new WeakSet<object>();
    const enabled = () => ctx.settings.manualReadReceipts === true;
    const persist = () => {
        if (!dirty) return;
        dirty = false;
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
                "openChatFromUnread",
                (original, ...args) => {
                    const options = args[0] as Model | undefined;
                    const chat = options?.chat;
                    const jid = jidOf(chat?.id);
                    const anchor = reading.anchor(jid);
                    const msg =
                        anchor && (ctx.alias("messages") as Model | undefined)?.MsgCollection?.get?.(anchor);
                    if (
                        !enabled() ||
                        options?.threadId != null ||
                        !ctx.inScope(chat) ||
                        !msg ||
                        typeof msg.getMsgChunk !== "function"
                    )
                        return original(...args);
                    return cmd.openChatAt({
                        ...options,
                        msgContext: { collection: msg.getMsgChunk(), promise: Promise.resolve(), msg }
                    });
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
        const scroller = messageScroller(main);
        if (jid !== activeJid) {
            activeJid = jid;
            dwell.clear();
            generation++;
            const anchor = reading.anchor(jid);
            const row = anchor && rows.find(row => row.dataset.id === anchor);
            if (row && scroller) {
                restoring = true;
                scroller.scrollTop += row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
                const current = generation;
                ctx.timeout(() => {
                    if (!stopped && current === generation) restoring = false;
                }, 500);
            } else restoring = false;
        }
        if (
            restoring ||
            document.visibilityState === "hidden" ||
            !document.hasFocus() ||
            !isVisibleElement(main) ||
            [
                ...document.querySelectorAll("[role='dialog'], .wf-dialog-backdrop, #whatsforge-panel-mount")
            ].some(isVisibleElement)
        ) {
            dwell.clear();
            return;
        }
        const viewport = (scroller ?? main).getBoundingClientRect();
        const pending = pendingMessageIds(chat);
        const total = Number(chat.unreadCount);
        if (Number.isInteger(total) && total >= 0) reading.reconcile(jid, total, pending);
        const pendingSet = new Set(pending);
        const now = Date.now();
        const visible = new Set<string>();
        const seen: string[] = [];
        let anchor: string | undefined;
        for (const row of rows) {
            const id = row.dataset.id!;
            // React can reuse #main before its rows are replaced on a chat switch.
            if (!id.includes(`_${jid}_`)) continue;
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
        }
        dwell = new Map([...dwell].filter(([id]) => visible.has(id)));
        if (reading.observe(jid, seen, anchor)) dirty = true;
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

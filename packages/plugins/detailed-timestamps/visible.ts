import type { PluginContext } from "@whatsforge/core";
import { createChatMessageIndex, findMessage } from "../shared/message-model";
import { chatModelFromRow } from "../shared/surfaces";

interface OwnedTimeText {
    original: string;
    applied: string;
    identity: string;
}

const NATIVE_TIME_PATTERN =
    /^\s*(?:\d{1,2}\/\d{1,2}\/\d{4}\s+)?\d{1,2}[:.]\d{2}(?::\d{2})?(?:\.\d{3})?(?:\s*(?:[ap]\.?m\.?|hrs?))?\s*$/i;

function isValidUnixSeconds(timestamp: unknown): timestamp is number {
    return (
        typeof timestamp === "number" &&
        timestamp > 0 &&
        Number.isFinite(timestamp) &&
        Number.isFinite(new Date(timestamp * 1000).getTime())
    );
}

interface PendingTextWrite {
    node: Text;
    applied: string;
}

function planTimestampText(
    owned: Map<Text, OwnedTimeText>,
    host: Element,
    timestamp: unknown,
    identity: string,
    format: (seconds: number) => string,
    nativeFormat: (seconds: number, sidebar: boolean) => string,
    sidebar: boolean,
    writes: PendingTextWrite[]
): void {
    if (!isValidUnixSeconds(timestamp)) return;
    const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
        const node = walk.currentNode as Text;
        if (node.parentElement?.closest("svg, button, [data-wf-rewind]")) continue;
        const prior = owned.get(node);
        const trimmed = node.data.trim();
        if (!trimmed || (!prior && !NATIVE_TIME_PATTERN.test(node.data))) continue;

        const applied = format(timestamp);
        if (!prior || node.data !== prior.applied) {
            owned.set(node, { original: nativeFormat(timestamp, sidebar), applied, identity });
        } else {
            // A recycled model's native text normally arrives in the same render.
            // Never restore the previous chat's timestamp into a reused row.
            if (prior.identity !== identity) prior.original = nativeFormat(timestamp, sidebar);
            prior.applied = applied;
            prior.identity = identity;
        }
        if (node.data !== applied) writes.push({ node, applied });
        break;
    }
}

function collectMetaSlots(row: HTMLElement, meta: Element, out: Set<Element>): void {
    let slot = meta.parentElement;
    for (let depth = 0; slot && slot !== row && depth < 3; depth++, slot = slot.parentElement) {
        if (
            slot.matches("[data-testid='msg-container']") ||
            slot.querySelector(".selectable-text, img, video, audio, .wf-rewind-action")
        ) {
            break;
        }
        if (slot.classList.contains("wf-detailed-meta-slot")) {
            out.add(slot);
            continue;
        }
        const style = getComputedStyle(slot);
        if (style.cssFloat !== "none" || style.position === "absolute") {
            out.add(slot);
        }
    }
}

/** React Compiler caches Clock output. Refresh just the owned text leaf, not its metadata siblings. */
export function visibleTimestamps(
    ctx: PluginContext,
    format: (seconds: number) => string,
    nativeFormat: (seconds: number, sidebar: boolean) => string
): () => void {
    const owned = new Map<Text, OwnedTimeText>();
    const layouts = new Set<Element>();

    ctx.style(`
.wf-detailed-meta,
.wf-detailed-meta-slot {
    position: static !important;
    float: none !important;
    clear: both !important;
    display: flex !important;
    justify-content: flex-end;
    flex-wrap: wrap;
    width: auto !important;
    max-width: 100%;
    min-width: 0;
    margin: 4px 0 0 !important;
    transform: none !important;
    white-space: normal !important;
    overflow-wrap: anywhere;
    box-sizing: border-box;
}
.wf-detailed-meta-slot {
    width: 100% !important;
}
.wf-detailed-meta span {
    white-space: normal !important;
}
.wf-detailed-sidebar {
    max-inline-size: 16em;
    white-space: normal !important;
    overflow-wrap: anywhere;
    text-align: end;
    flex-shrink: 1;
}
`);

    let applying = false;
    let stopped = false;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;

    const restore = (node: Text) => {
        const state = owned.get(node);
        if (state && node.data === state.applied) node.data = state.original;
        owned.delete(node);
    };

    const scan = (scope: "all" | "main" | "pane" = "all") => {
        if (applying) return;
        applying = true;
        try {
            for (const node of owned.keys()) {
                if (!node.isConnected) owned.delete(node);
            }

            const textWrites: PendingTextWrite[] = [];
            const metaElements: Element[] = [];
            const metaSlotElements = new Set<Element>();
            const sidebarElements: Element[] = [];

            if (scope === "all" || scope === "main") {
                const activeChat = (
                    ctx.alias("chats") as
                        | { ChatCollection?: { getActive?: () => Record<string, any> } }
                        | undefined
                )?.ChatCollection?.getActive?.();
                const msgIndex = createChatMessageIndex(activeChat);

                for (const row of document.querySelectorAll<HTMLElement>("#main div[data-id]")) {
                    const id = row.dataset.id!;
                    const model = findMessage(ctx, id, activeChat, msgIndex);
                    for (const meta of row.querySelectorAll(
                        "[data-testid='msg-meta'], [data-testid='message-meta']"
                    )) {
                        if (meta.closest("div[data-id]") !== row || !model?.t) continue;
                        planTimestampText(owned, meta, model.t, id, format, nativeFormat, false, textWrites);
                        metaElements.push(meta);
                        collectMetaSlots(row, meta, metaSlotElements);
                    }
                }
            }

            if (scope === "all" || scope === "pane") {
                for (const time of document.querySelectorAll(
                    "#pane-side [data-testid='chat-list-timestamp']"
                )) {
                    const row = time.closest<HTMLElement>("[role='row'], [role='listitem']");
                    if (!row) continue;
                    const chat = chatModelFromRow(row);
                    planTimestampText(
                        owned,
                        time,
                        chat?.t,
                        String(chat?.id ?? ""),
                        format,
                        nativeFormat,
                        true,
                        textWrites
                    );
                    sidebarElements.push(time);
                }
            }

            // Apply all text/class writes together after the style-read pass completes.
            for (const { node, applied } of textWrites) {
                if (node.data !== applied) node.data = applied;
            }

            if (scope === "all") {
                const current = new Set<Element>([...metaElements, ...metaSlotElements, ...sidebarElements]);
                for (const meta of metaElements) meta.classList.add("wf-detailed-meta");
                for (const slot of metaSlotElements) slot.classList.add("wf-detailed-meta-slot");
                for (const time of sidebarElements) time.classList.add("wf-detailed-sidebar");
                for (const element of layouts) {
                    if (!current.has(element)) {
                        element.classList.remove(
                            "wf-detailed-meta",
                            "wf-detailed-meta-slot",
                            "wf-detailed-sidebar"
                        );
                    }
                }
                layouts.clear();
                for (const element of current) layouts.add(element);
            } else if (scope === "main") {
                for (const meta of metaElements) {
                    meta.classList.add("wf-detailed-meta");
                    layouts.add(meta);
                }
                for (const slot of metaSlotElements) {
                    slot.classList.add("wf-detailed-meta-slot");
                    layouts.add(slot);
                }
            } else {
                for (const time of sidebarElements) {
                    time.classList.add("wf-detailed-sidebar");
                    layouts.add(time);
                }
            }
        } finally {
            applying = false;
        }
    };

    let pendingScope: "all" | "main" | "pane" | undefined;
    const scheduleScan = (scope: "all" | "main" | "pane") => {
        if (stopped || applying) return;
        if (!pendingScope) pendingScope = scope;
        else if (pendingScope !== scope) pendingScope = "all";
        if (debounceTimer !== undefined) return;
        debounceTimer = setTimeout(() => {
            debounceTimer = undefined;
            const nextScope = pendingScope ?? "all";
            pendingScope = undefined;
            if (!stopped) scan(nextScope);
        }, 100);
    };

    ctx.observe?.(document.body, { childList: true, subtree: true, characterData: true }, records => {
        if (stopped || applying) return;
        let hitMain = false;
        let hitPane = false;
        for (const rec of records) {
            const el = rec.target instanceof Element ? rec.target : rec.target.parentElement;
            if (!el || el.closest("#main footer, #whatsforge-panel-mount")) continue;
            if (el.closest("#main")) hitMain = true;
            else if (el.closest("#pane-side")) hitPane = true;
            if (hitMain && hitPane) break;
        }
        if (hitMain && hitPane) scheduleScan("all");
        else if (hitMain) scheduleScan("main");
        else if (hitPane) scheduleScan("pane");
    });

    ctx.interval(() => {
        scan("all");
    }, 2000);

    ctx.dispose(() => {
        stopped = true;
        if (debounceTimer !== undefined) clearTimeout(debounceTimer);
        debounceTimer = undefined;
        for (const node of owned.keys()) restore(node);
        for (const element of layouts) {
            element.classList.remove("wf-detailed-meta", "wf-detailed-meta-slot", "wf-detailed-sidebar");
        }
    });

    scan("all");
    return () => scan("all");
}

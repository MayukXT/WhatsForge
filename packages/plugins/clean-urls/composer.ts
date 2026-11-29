import type { PluginContext } from "@whatsforge/core";
import { jidOf } from "../shared/safety";
import { cleanAll, cleanRanges, PasteUndo } from "./clean";

type Native = Record<string, any>;
type Segment = { key: string; start: number; length: number };
type Boundary = { key: string; offset: number; position: number };
type Snapshot = { text: string; segments: Segment[]; boundaries: Boundary[] };

function snapshot(lexical: Native): Snapshot {
    let text = "";
    const segments: Segment[] = [];
    const boundaries: Boundary[] = [];
    const visit = (node: Native) => {
        const children = node.getChildren?.();
        if (children) {
            children.forEach((child: Native, offset: number) => {
                if (node.getKey) boundaries.push({ key: node.getKey(), offset, position: text.length });
                visit(child);
            });
            if (node.getKey) {
                boundaries.push({ key: node.getKey(), offset: children.length, position: text.length });
            }
            return;
        }
        const value = node.getTextContent();
        if (lexical.$isTextNode(node)) {
            segments.push({ key: node.getKey(), start: text.length, length: value.length });
        }
        text += value;
    };
    lexical
        .$getRoot()
        .getChildren()
        .forEach((node: Native, index: number) => {
            if (index) text += "\n";
            visit(node);
        });
    return { text, segments, boundaries };
}

function pointOffset(point: Native, state: Snapshot): number | undefined {
    const segment = state.segments.find(item => item.key === point.key);
    if (segment) return segment.start + point.offset;
    return state.boundaries.find(item => item.key === point.key && item.offset === point.offset)?.position;
}

function locatePosition(state: Snapshot, position: number) {
    const text = state.segments.find(item => position >= item.start && position <= item.start + item.length);
    if (text) return { key: text.key, offset: position - text.start, type: "text" as const };
    const boundary = state.boundaries.find(item => item.position === position);
    return boundary ? { key: boundary.key, offset: boundary.offset, type: "element" as const } : undefined;
}

function selectRange(lexical: Native, state: Snapshot, from: number, to: number): boolean {
    const anchorPoint = locatePosition(state, from);
    const focusPoint = locatePosition(state, to);
    if (!anchorPoint || !focusPoint) return false;
    const selection = lexical.$createRangeSelection();
    selection.anchor.set(anchorPoint.key, anchorPoint.offset, anchorPoint.type);
    selection.focus.set(focusPoint.key, focusPoint.offset, focusPoint.type);
    lexical.$setSelection(selection);
    return true;
}

function insert(lexical: Native, text: string): void {
    const selection = lexical.$getSelection();
    if (!selection.isCollapsed()) selection.removeText();
    text.split(/\r\n|\r|\n/).forEach((line, index) => {
        if (index) selection.insertParagraph();
        selection.insertText(line);
    });
}

function adjustCursorOffset(
    offset: number | undefined,
    start: number,
    end: number,
    replacementLength: number,
    originalLength: number
): number | undefined {
    if (offset === undefined) return undefined;
    if (offset >= end) return offset + replacementLength - originalLength;
    if (offset > start) return start + replacementLength;
    return offset;
}

export function hookCleanPaste(ctx: PluginContext): void {
    let editor: Native | undefined;
    let root: HTMLElement | undefined;
    let lexical: Native | undefined;
    let unbind: (() => void) | undefined;
    let pending: PasteUndo[] = [];
    let pendingChat = "";
    let card: HTMLElement | undefined;
    let draft = "";
    let stopped = false;
    let changing = false;

    const chatId = () =>
        jidOf((ctx.alias?.("chats")?.ChatCollection as Native | undefined)?.getActive?.()?.id);
    const rules = () => String(ctx.settings.params ?? "");
    const stripMdxt = () => ctx.settings.stripInstagramMdxt !== false;
    const clear = () => {
        pending = [];
        card?.remove();
        card = undefined;
    };
    const valid = () =>
        Boolean(root?.isConnected) && pendingChat === chatId() && ctx.settings.onPaste !== false;
    const position = () => {
        if (!card || !root) return;
        const box = (root.closest("footer") || root).getBoundingClientRect();
        card.style.left = `${Math.max(8, box.left + 12)}px`;
        card.style.top = `${Math.max(8, box.top - card.offsetHeight - 8)}px`;
        card.style.maxWidth = `${Math.max(100, Math.min(360, box.width - 24))}px`;
    };
    const rebase = (text: string) => {
        pending = pending.filter(item => item.update(text));
    };

    const changeRanges = (undo: boolean) => {
        if (!editor || !lexical || !valid() || editor.isComposing?.()) return;
        changing = true;
        try {
            editor.update(
                () => {
                    const api = lexical!;
                    let current = snapshot(api);
                    rebase(current.text);
                    const selection = api.$getSelection();
                    let anchorOffset = api.$isRangeSelection(selection)
                        ? pointOffset(selection.anchor, current)
                        : undefined;
                    let focusOffset = api.$isRangeSelection(selection)
                        ? pointOffset(selection.focus, current)
                        : undefined;
                    const changes = undo
                        ? pending.map(item => ({
                              start: item.start,
                              original: item.cleaned,
                              cleaned: item.original
                          }))
                        : cleanRanges(current.text, rules(), stripMdxt());
                    if (undo) pending = [];
                    for (const item of changes.sort((left, right) => right.start - left.start)) {
                        const end = item.start + item.original.length;
                        if (
                            current.text.slice(item.start, end) !== item.original ||
                            !selectRange(api, current, item.start, end)
                        ) {
                            continue;
                        }
                        insert(api, item.cleaned);
                        current = snapshot(api);
                        rebase(current.text);
                        if (!undo) {
                            pending.push(
                                new PasteUndo(current.text, item.start, item.cleaned, item.original)
                            );
                        }
                        anchorOffset = adjustCursorOffset(
                            anchorOffset,
                            item.start,
                            end,
                            item.cleaned.length,
                            item.original.length
                        );
                        focusOffset = adjustCursorOffset(
                            focusOffset,
                            item.start,
                            end,
                            item.cleaned.length,
                            item.original.length
                        );
                    }
                    if (anchorOffset !== undefined && focusOffset !== undefined) {
                        selectRange(api, current, anchorOffset, focusOffset);
                    }
                    draft = current.text;
                },
                { tag: "history-push" }
            );
        } finally {
            changing = false;
        }
        renderStatusCard(!undo);
    };

    const renderStatusCard = (offerClean = true) => {
        card?.remove();
        card = undefined;
        if (!valid()) return;
        const available = offerClean ? cleanRanges(draft, rules(), stripMdxt()).length : 0;
        if (!pending.length && !available) return;

        card = document.createElement("div");
        card.className = "wf-clean-links-card";
        card.setAttribute("role", "status");
        card.setAttribute("aria-live", "polite");
        const label = document.createElement("span");
        label.textContent = pending.length
            ? `${pending.length} link${pending.length === 1 ? "" : "s"} cleaned`
            : `${available} link${available === 1 ? "" : "s"} with tracking`;
        card.append(label);

        const addActionButton = (text: string, undo: boolean) => {
            const action = document.createElement("button");
            action.type = "button";
            action.textContent = text;
            action.addEventListener("pointerdown", event => event.preventDefault());
            action.addEventListener("click", () => changeRanges(undo));
            card!.append(action);
        };
        if (pending.length) addActionButton("Undo clean links", true);
        if (available) addActionButton("Clean links", false);
        document.body.append(card);
        position();
    };

    const handlePasteCommand = (api: Native, text: unknown): boolean => {
        if (
            ctx.settings.onPaste === false ||
            typeof text !== "string" ||
            !root?.isConnected ||
            editor?.isComposing?.()
        ) {
            return false;
        }
        if (pendingChat !== chatId()) {
            clear();
            pendingChat = chatId();
        }
        const normalized = text.replace(/\r\n|\r/g, "\n");
        const changes = cleanRanges(normalized, rules(), stripMdxt());
        if (!changes.length) return false;
        const selection = api.$getSelection();
        if (!api.$isRangeSelection(selection)) return false;

        const before = snapshot(api);
        const anchorOffset = pointOffset(selection.anchor, before);
        const focusOffset = pointOffset(selection.focus, before);
        const start =
            before.text === ""
                ? 0
                : anchorOffset !== undefined && focusOffset !== undefined
                  ? Math.min(anchorOffset, focusOffset)
                  : undefined;
        if (start === undefined) return false;

        api.$addUpdateTag?.("history-push");
        const cleaned = cleanAll(normalized, rules(), stripMdxt());
        insert(api, cleaned);
        draft = snapshot(api).text;
        rebase(draft);
        let delta = 0;
        for (const item of changes) {
            const positionAt = start + item.start + delta;
            if (draft.slice(positionAt, positionAt + item.cleaned.length) === item.cleaned) {
                pending.push(new PasteUndo(draft, positionAt, item.cleaned, item.original));
            }
            delta += item.cleaned.length - item.original.length;
        }
        renderStatusCard();
        return true;
    };

    const scan = () => {
        if (stopped || typeof document.querySelector !== "function") return;
        const next = document.querySelector<HTMLElement>("#main footer [contenteditable='true']");
        const nextEditor = (next as unknown as Native | null)?.__lexicalEditor as Native | undefined;
        if (!valid()) {
            clear();
            pendingChat = chatId();
            draft = "";
        }
        if (next === root && nextEditor === editor && unbind) {
            if (card?.isConnected) position();
            return;
        }
        clear();
        unbind?.();
        unbind = undefined;
        root = next ?? undefined;
        editor = nextEditor;
        lexical = (ctx.module?.("Lexical") || ctx.module?.("Lexical.prod")) as Native | undefined;
        const command = ctx.module?.("WAWebClipboardPlugin")?.PASTE_TEXT_COMMAND;
        if (!editor?.registerCommand || !editor.registerUpdateListener || !lexical?.$getRoot || !command) {
            return;
        }
        const api = lexical;
        pendingChat = chatId();
        const removeCommand = editor.registerCommand(
            command,
            (text: unknown) => handlePasteCommand(api, text),
            3
        );
        const removeUpdate = editor.registerUpdateListener(({ editorState, tags }: Native) => {
            if (changing) return;
            if (!valid() || tags?.has("text-send-clear")) {
                clear();
                pendingChat = chatId();
                return;
            }
            editorState.read(() => {
                draft = snapshot(api).text;
                rebase(draft);
            });
            renderStatusCard();
        });
        unbind = () => {
            removeCommand();
            removeUpdate();
            clear();
        };
        editor.getEditorState?.().read(() => {
            draft = snapshot(api).text;
        });
        renderStatusCard();
        ctx.reportFeature?.(
            "Composer cleaning",
            "ready",
            "Clean links before sending; Undo restores the original links while preserving other draft edits."
        );
    };

    ctx.style(`
.wf-clean-links-card {
    position: fixed;
    z-index: 1000;
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    box-sizing: border-box;
    padding: 7px 10px 7px 12px;
    border: 1px solid var(--border-default, #3b4a54);
    border-radius: 8px;
    background: var(--incoming-background, #202020);
    color: var(--text-primary, #e9edef);
    font: 13px/20px system-ui;
    box-shadow: 0 3px 12px #0003;
}
.wf-clean-links-card button {
    border: 0;
    border-radius: 5px;
    padding: 3px 9px;
    background: #1565c0;
    color: #fff;
    font: 600 12px/18px system-ui;
    cursor: pointer;
}
.wf-clean-links-card button:hover {
    background: #0d57aa;
}
.wf-clean-links-card button:focus-visible {
    outline: 2px solid #68b4ff;
    outline-offset: 2px;
}
`);

    ctx.listen(document, "paste", scan, { capture: true });
    ctx.listen(
        document,
        "focusin",
        event => {
            const el = event.target instanceof Element ? event.target : null;
            if (el?.closest("#main footer [contenteditable='true']")) scan();
        },
        { passive: true }
    );
    if (typeof window !== "undefined") ctx.listen(window, "resize", position);
    ctx.interval(scan, 1000);
    ctx.dispose(() => {
        stopped = true;
        clear();
        unbind?.();
        editor = undefined;
        root = undefined;
    });
    scan();
}

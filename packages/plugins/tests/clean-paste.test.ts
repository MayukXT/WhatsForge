// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import clean from "../clean-urls";
import { hookCleanPaste } from "../clean-urls/composer";
import { domContext } from "./dom-context";

const stops: Array<() => void> = [];
afterEach(() => {
    for (const stop of stops.splice(0).reverse()) stop();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
});

// Contract fixture: native commands run in an editor transaction and notify after commit.
function composerFixture() {
    document.body.innerHTML =
        '<main id="main"><div id="messages">Messages</div><footer><div contenteditable="true"></div></footer></main>';
    const root = document.querySelector<HTMLElement>("[contenteditable]")!;
    let text = "Before ";
    let loaded = false;
    let jid = "chat@c.us";
    let command: ((value: unknown) => boolean) | undefined;
    let listener: ((value: any) => void) | undefined;
    const point = (offset: number) => ({
        key: "text",
        offset,
        set(key: string, next: number) {
            this.key = key;
            this.offset = next;
        }
    });
    const range = (from: number, to = from): any => ({
        anchor: point(from),
        focus: point(to),
        isCollapsed() {
            return this.anchor.offset === this.focus.offset;
        },
        removeText() {
            this.insertText("");
        },
        insertText(value: string) {
            for (const point of [this.anchor, this.focus]) {
                if (point.key === "paragraph") {
                    point.offset = point.offset ? text.length : 0;
                    point.key = "text";
                }
            }
            const start = Math.min(this.anchor.offset, this.focus.offset);
            const end = Math.max(this.anchor.offset, this.focus.offset);
            text = text.slice(0, start) + value + text.slice(end);
            this.anchor.offset = this.focus.offset = start + value.length;
        },
        insertParagraph() {
            this.insertText("\n");
        }
    });
    let selection = range(text.length);
    const lexical = {
        $getRoot: () => ({
            getChildren: () => [
                {
                    getKey: () => "paragraph",
                    getChildren: () => [{ getTextContent: () => text, getKey: () => "text" }]
                }
            ]
        }),
        $isTextNode: () => true,
        $getSelection: () => selection,
        $isRangeSelection: (value: unknown) => !!value,
        $createRangeSelection: () => range(0),
        $setSelection: (value: any) => {
            selection = value;
        },
        $addUpdateTag: vi.fn()
    };
    const notify = (tags = new Set<string>()) =>
        listener?.({ editorState: { read: (fn: () => void) => fn() }, tags });
    const editor = {
        registerCommand: vi.fn((_command: unknown, fn: typeof command) => {
            command = fn;
            return () => {
                command = undefined;
            };
        }),
        registerUpdateListener: (fn: typeof listener) => {
            listener = fn;
            return () => {
                listener = undefined;
            };
        },
        update: (fn: () => void) => {
            fn();
            notify();
        }
    };
    Object.assign(root, { __lexicalEditor: editor });
    const h = domContext(clean);
    h.ctx.module = name =>
        loaded ? (name === "WAWebClipboardPlugin" ? { PASTE_TEXT_COMMAND: "paste" } : lexical) : undefined;
    h.ctx.alias = () => ({ ChatCollection: { getActive: () => ({ id: jid }) } });
    hookCleanPaste(h.ctx);
    stops.push(h.stop);
    return {
        h,
        editor,
        lexical,
        load: () => {
            loaded = true;
            h.scan();
        },
        paste: (value: string) => {
            const result = command?.(value);
            notify();
            return result;
        },
        text: () => text,
        elementCaret: () => {
            selection = range(1);
            selection.anchor.key = selection.focus.key = "paragraph";
        },
        edit: (value: string) => {
            text = value;
            selection = range(text.length);
            notify();
        },
        navigate: () => {
            jid = "other@c.us";
            h.scan();
        },
        send: () => {
            text = "";
            notify(new Set(["text-send-clear"]));
        }
    };
}

it("retries late editor modules and undoes only the paste while retaining later typing", () => {
    const f = composerFixture();
    expect(f.editor.registerCommand).not.toHaveBeenCalled();
    f.load();
    expect(f.editor.registerCommand).toHaveBeenCalledOnce();
    const original = "https://instagram.com/reel/A/?mdxt=tracking";
    expect(f.paste(original)).toBe(true);
    expect(f.text()).toBe("Before https://instagram.com/reel/A/");
    const card = document.querySelector<HTMLElement>(".wf-clean-links-card")!;
    expect(card.parentElement).toBe(document.body);
    expect(document.querySelector("#messages")!.textContent).toBe("Messages");
    expect(f.lexical.$addUpdateTag).toHaveBeenCalledWith("history-push");
    f.edit(`${f.text()} after`);
    card.querySelector<HTMLButtonElement>("button")!.click();
    expect(f.text()).toBe(`Before ${original} after`);
    expect(document.querySelector(".wf-clean-links-card")).toBeNull();
});

it("keeps one card and invalidates it on affected edits, send, navigation and disable", () => {
    const f = composerFixture();
    f.load();
    const url = "https://instagram.com/reel/A/?mdxt=x";
    f.paste(url);
    f.paste(` ${url}`);
    expect(document.querySelectorAll(".wf-clean-links-card")).toHaveLength(1);
    f.edit(f.text().replace(/A\/$/, "B/"));
    expect(document.querySelector(".wf-clean-links-card")?.textContent).toContain("1 link cleaned");
    f.paste(url);
    f.send();
    expect(document.querySelector(".wf-clean-links-card")).toBeNull();
    f.paste(url);
    f.navigate();
    expect(document.querySelector(".wf-clean-links-card")).toBeNull();
    f.paste(url);
    f.h.ctx.settings.onPaste = false;
    f.h.scan();
    expect(document.querySelector(".wf-clean-links-card")).toBeNull();
    expect(f.paste(url)).toBe(false);
    f.h.stop();
    expect(f.paste(url)).toBeUndefined();
});

it("cleans at a native paragraph boundary without replacing the rest of the draft", () => {
    const f = composerFixture();
    f.load();
    f.elementCaret();
    expect(f.paste("https://instagram.com/reel/A/?mdxt=x")).toBe(true);
    expect(f.text()).toBe("Before https://instagram.com/reel/A/");
    document.querySelector<HTMLButtonElement>(".wf-clean-links-card button")!.click();
    expect(f.text()).toBe("Before https://instagram.com/reel/A/?mdxt=x");
});

it("undoes multiple pasted links across separate pastes without reverting later typing", () => {
    const f = composerFixture();
    f.load();
    const a = "https://example.com/a?utm_source=first";
    const b = "https://example.com/b?utm_source=second";
    f.paste(a);
    f.paste(` and ${b}`);
    f.edit(`${f.text()} afterwards`);
    expect(document.querySelector(".wf-clean-links-card")?.textContent).toContain("2 links cleaned");
    document.querySelector<HTMLButtonElement>(".wf-clean-links-card button")!.click();
    expect(f.text()).toBe(`Before ${a} and ${b} afterwards`);
});

it("offers cleaning for typed links and can undo only the cleaned URL ranges", () => {
    const f = composerFixture();
    f.load();
    const text = "Two https://example.com/?utm_source=a and https://example.org/?q=kept&fbclid=b";
    f.edit(text);
    const button = document.querySelector<HTMLButtonElement>(".wf-clean-links-card button")!;
    expect(button.textContent).toBe("Clean links");
    button.click();
    expect(f.text()).toBe("Two https://example.com/ and https://example.org/?q=kept");
    f.edit(`${f.text()} extra`);
    document.querySelector<HTMLButtonElement>(".wf-clean-links-card button")!.click();
    expect(f.text()).toBe(`${text} extra`);
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import media from "../media-vault";
import {
    type Attachment,
    type DownloadData,
    downloadFilename,
    saveBatch,
    selectedAttachments
} from "../media-vault/batch";
import { hookSelectionDownloads } from "../media-vault/selection-downloads";
import { domContext } from "./dom-context";

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const stop of cleanup.splice(0).reverse()) stop();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
});

function folder(existing: string[] = [], rejectWrite = false) {
    const files = new Map<string, Blob>(existing.map(name => [name, new Blob(["existing"])]));
    const closes = vi.fn();
    const handle = {
        name: "Downloads",
        getFileHandle: vi.fn(async (name: string, options?: { create?: boolean }) => {
            const match = [...files.keys()].find(file => file.toLowerCase() === name.toLowerCase());
            if (!match && !options?.create) throw new DOMException("Not found", "NotFoundError");
            if (!match) files.set(name, new Blob());
            return {
                createWritable: async () => {
                    let data = new Blob();
                    return {
                        write: async (blob: Blob) => {
                            if (rejectWrite) throw new DOMException("Full", "QuotaExceededError");
                            data = blob;
                        },
                        close: async () => {
                            closes();
                            files.set(name, data);
                        },
                        abort: vi.fn()
                    };
                }
            };
        }),
        removeEntry: vi.fn(async (name: string) => {
            files.delete(name);
        })
    } as unknown as FileSystemDirectoryHandle;
    return { handle, files, closes };
}

const attachment = (id: string, type = "document", filename = `${id}.pdf`): Attachment => ({
    id: `false_fixture@g.us_${id}`,
    type,
    filename,
    mediaData: {}
});

describe("selected attachment downloads", () => {
    it("expands albums, deduplicates selected children and includes mixed forwarded files", () => {
        const h = domContext(media);
        const image = attachment("PHOTO", "image", "image.jpg");
        const video = attachment("VIDEO", "video", "clip.mp4");
        const album = { id: "false_fixture@g.us_ALBUM", type: "album" };
        h.ctx.alias = name =>
            name === "messageAssociations"
                ? { getHiddenAssociatedMessages: () => [image, video] }
                : undefined;
        const doc = attachment("DOC");
        const exe = { ...attachment("EXE", "document", "tool.exe"), isForwarded: true };
        expect(selectedAttachments(h.ctx, [album, image, doc, exe, { type: "chat", body: "Text" }])).toEqual([
            image,
            video,
            doc,
            exe
        ]);
    });

    it("saves every type individually, preserves extensions and does not overwrite duplicate names", async () => {
        const f = folder(["photo.jpg"]);
        const messages = [
            attachment("A", "image", "Photo.jpg"),
            attachment("B", "video", "clip.mp4"),
            attachment("C"),
            attachment("D", "document", "tool.exe"),
            attachment("E", "image", "Photo.jpg")
        ];
        const data = vi.fn(async (message: Attachment) => ({
            name: message.filename,
            blob: new Blob(["new"])
        }));
        const result = await saveBatch(
            messages,
            f.handle,
            data,
            new AbortController().signal,
            () => undefined
        );
        expect(result.every(entry => entry.state === "saved")).toBe(true);
        expect([...f.files.keys()]).toEqual([
            "photo.jpg",
            "Photo (2).jpg",
            "clip.mp4",
            "C.pdf",
            "tool.exe",
            "Photo (3).jpg"
        ]);
        expect(f.files.get("photo.jpg")?.size).toBe(8);
        expect(f.closes).toHaveBeenCalledTimes(5);
    });

    it("continues after an unavailable attachment and reports only completed writes", async () => {
        const f = folder();
        const messages = [attachment("A"), attachment("B"), attachment("C")];
        const data = async (message: Attachment) => {
            if (message === messages[1]) throw new Error("Unavailable");
            return { name: message.filename, blob: new Blob(["data"]) };
        };
        const result = await saveBatch(
            messages,
            f.handle,
            data,
            new AbortController().signal,
            () => undefined
        );
        expect(result.map(entry => entry.state)).toEqual(["saved", "failed", "saved"]);
        expect(f.files.size).toBe(2);
    });

    it("removes an unfinished new file on disk failure and preserves existing files", async () => {
        const f = folder(["A.pdf"], true);
        const result = await saveBatch(
            [attachment("A")],
            f.handle,
            async () => ({ name: "A.pdf", blob: new Blob(["data"]) }),
            new AbortController().signal,
            () => undefined
        );
        expect(result[0]?.state).toBe("failed");
        expect(result[0]?.detail).toContain("storage space");
        expect([...f.files.keys()]).toEqual(["A.pdf"]);
        expect(f.handle.removeEntry).toHaveBeenCalledWith("A (2).pdf");
        expect(f.closes).not.toHaveBeenCalled();
    });

    it("cancels an in-flight native fetch and never writes its late result or later files", async () => {
        const f = folder();
        const controller = new AbortController();
        let resolve!: (data: DownloadData) => void;
        const data = vi.fn(
            () =>
                new Promise<DownloadData>(done => {
                    resolve = done;
                })
        );
        const run = saveBatch(
            [attachment("A"), attachment("B")],
            f.handle,
            data,
            controller.signal,
            () => undefined
        );
        await Promise.resolve();
        controller.abort();
        expect((await run).map(entry => entry.state)).toEqual(["canceled", "canceled"]);
        resolve({ name: "A.pdf", blob: new Blob(["late"]) });
        await Promise.resolve();
        expect(f.files.size).toBe(0);
        expect(data).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["../CON.txt", "_CON.txt"],
        ["..\\hello?.exe", "hello.exe"],
        ["...", "attachment"]
    ])("normalizes Windows filename %s", (input, expected) => {
        expect(downloadFilename(input)).toBe(expected);
    });
});

function selectedButton(messages: Attachment[]) {
    const button = document.createElement("button");
    button.disabled = true;
    button.setAttribute("aria-disabled", "true");
    button.setAttribute("aria-label", "Save as...");
    button.innerHTML = "<svg><title>ic-download</title></svg>";
    const state = { messages };
    const selection = { getSelected: () => state.messages };
    Object.assign(button, {
        __reactFiberFixture: { memoizedProps: {}, return: { memoizedProps: { selectedMessages: selection } } }
    });
    document.body.append(button);
    return { button, state };
}

describe("native selection control", () => {
    it("enables the native disabled button, opens Downloads directly on click and prevents a second native download", async () => {
        const { button } = selectedButton([attachment("A"), attachment("B", "document", "tool.exe")]);
        const f = folder();
        const picker = vi.fn(async () => f.handle);
        vi.stubGlobal("showDirectoryPicker", picker);
        const h = domContext(media);
        h.ctx.alias = name =>
            name === "downloadData"
                ? {
                      getMsgDownloadData: async (message: Attachment) => ({
                          name: message.filename,
                          blob: new Blob(["data"])
                      })
                  }
                : undefined;
        hookSelectionDownloads(h.ctx);
        cleanup.push(h.stop);
        const native = vi.fn();
        document.body.addEventListener("click", native);
        cleanup.push(() => document.body.removeEventListener("click", native));
        expect(button.disabled).toBe(false);
        button.click();
        expect(picker).toHaveBeenCalledWith({ mode: "readwrite", startIn: "downloads" });
        expect(native).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(f.closes).toHaveBeenCalledTimes(2));
        expect(document.querySelector(".wf-bulk-summary")?.textContent).toContain("2 of 2 saved");
        h.stop();
        expect(button.disabled).toBe(true);
        expect(button.getAttribute("aria-disabled")).toBe("true");
        expect(document.querySelector(".wf-bulk-backdrop")).toBeNull();
    });

    it("restores text-only and recycled controls, leaving unrelated download buttons alone", () => {
        vi.stubGlobal("showDirectoryPicker", vi.fn());
        const { button, state } = selectedButton([attachment("A")]);
        const other = document.createElement("button");
        other.disabled = true;
        other.innerHTML = "<svg><title>ic-download</title></svg>";
        document.body.append(other);
        const h = domContext(media);
        h.ctx.alias = () => ({ getMsgDownloadData: vi.fn() });
        hookSelectionDownloads(h.ctx);
        cleanup.push(h.stop);
        expect(button.disabled).toBe(false);
        expect(other.disabled).toBe(true);
        state.messages = [{ type: "chat" }];
        h.scan();
        expect(button.disabled).toBe(true);
        expect(button.dataset.wfBulkDownload).toBeUndefined();
        state.messages = [attachment("B", "ptt")];
        h.scan();
        expect(button.disabled).toBe(false);
        expect(button.querySelector("svg title")?.textContent).toBe("");
        h.stop();
        expect(button.querySelector("svg title")?.textContent).toBe("ic-download");
        expect(button.getAttribute("aria-label")).toBe("Save as...");
    });

    it("does no fetching or writing when the folder picker is canceled", async () => {
        const { button } = selectedButton([attachment("A")]);
        vi.stubGlobal(
            "showDirectoryPicker",
            vi.fn(async () => {
                throw new DOMException("Canceled", "AbortError");
            })
        );
        const data = vi.fn();
        const h = domContext(media);
        h.ctx.alias = () => ({ getMsgDownloadData: data });
        hookSelectionDownloads(h.ctx);
        cleanup.push(h.stop);
        button.click();
        await Promise.resolve();
        await Promise.resolve();
        expect(data).not.toHaveBeenCalled();
        expect(document.querySelector(".wf-bulk-backdrop")).toBeNull();
        expect(button.hasAttribute("aria-busy")).toBe(false);
    });
    it("waits for native download support and restores the button if that support disappears", () => {
        const { button } = selectedButton([attachment("A")]);
        vi.stubGlobal("showDirectoryPicker", vi.fn());
        const h = domContext(media);
        h.ctx.alias = () => undefined;
        hookSelectionDownloads(h.ctx);
        cleanup.push(h.stop);
        expect(button.disabled).toBe(true);
        h.ctx.alias = () => ({ getMsgDownloadData: vi.fn() });
        h.scan();
        expect(button.disabled).toBe(false);
        h.ctx.alias = () => undefined;
        h.scan();
        expect(button.disabled).toBe(true);
    });

    it("uses Windows' existing bulk-save flow for mixed selections without opening the browser picker", async () => {
        const photo = attachment("PHOTO", "image", "photo.jpg");
        const voice = attachment("VOICE", "ptt", "voice.ogg");
        const { button } = selectedButton([photo, voice, attachment("DELETED", "revoked"), { type: "chat" }]);
        const picker = vi.fn();
        vi.stubGlobal("showDirectoryPicker", picker);
        const save = vi.fn(async () => undefined);
        const h = domContext(media);
        h.ctx.alias = name =>
            name === "windowsMediaFiles"
                ? { supportsBulkMediaSaving: () => true, selectFolderAndSaveFiles: save }
                : undefined;
        hookSelectionDownloads(h.ctx);
        cleanup.push(h.stop);
        expect(button.disabled).toBe(false);
        button.click();
        expect(save).toHaveBeenCalledWith([photo, voice]);
        expect(picker).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(button.hasAttribute("aria-busy")).toBe(false));
        expect(document.querySelector("[role=dialog]")).toBeNull();
        expect(h.ctx.reportFeature).not.toHaveBeenCalledWith(
            "Selected downloads",
            "ready",
            expect.stringContaining("files saved")
        );
    });

    it("reports a native save failure without silently starting another downloader", async () => {
        const { button } = selectedButton([attachment("PHOTO", "image")]);
        const picker = vi.fn();
        vi.stubGlobal("showDirectoryPicker", picker);
        const h = domContext(media);
        h.ctx.alias = name =>
            name === "windowsMediaFiles"
                ? {
                      supportsBulkMediaSaving: () => true,
                      selectFolderAndSaveFiles: async () => {
                          throw new Error("Native failure");
                      }
                  }
                : undefined;
        hookSelectionDownloads(h.ctx);
        cleanup.push(h.stop);
        button.click();
        await vi.waitFor(() =>
            expect(document.querySelector("[role=alert]")?.textContent).toContain(
                "WhatsApp could not start saving"
            )
        );
        expect(picker).not.toHaveBeenCalled();
        expect(button.hasAttribute("aria-busy")).toBe(false);
    });

    it("removes raw icon tooltips only inside selection controls and leaves Delete's action intact", () => {
        const { button } = selectedButton([attachment("PHOTO", "image")]);
        const remove = document.createElement("button");
        remove.setAttribute("aria-label", "Delete");
        remove.innerHTML = "<svg><title>delete</title></svg>";
        Object.assign(remove, { __reactFiberFixture: (button as any).__reactFiberFixture });
        const deleted = vi.fn();
        remove.addEventListener("click", deleted);
        document.body.append(remove);
        const h = domContext(media);
        h.ctx.alias = name =>
            name === "windowsMediaFiles"
                ? { supportsBulkMediaSaving: () => true, selectFolderAndSaveFiles: vi.fn() }
                : undefined;
        hookSelectionDownloads(h.ctx);
        cleanup.push(h.stop);
        expect(remove.querySelector("title")!.textContent).toBe("");
        remove.click();
        expect(deleted).toHaveBeenCalledOnce();
        expect(remove.getAttribute("aria-label")).toBe("Delete");
        h.ctx.settings.bulkDownloads = false;
        h.scan();
        expect(remove.querySelector("title")!.textContent).toBe("delete");
        expect(button.querySelector("title")!.textContent).toBe("ic-download");
    });
});

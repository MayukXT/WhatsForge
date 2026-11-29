// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StoredAttachment } from "../anti-revoke/history";
import { renderAttachment } from "../anti-revoke/media";

const binary = "application/octet-stream";
// Two synthetic 2 × 2 WebP files, one still and one animated.
const still = "UklGRhwAAABXRUJQVlA4TA8AAAAvAUAAAAcQ/Y/+ByKi/wEA";
const animated =
    "UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAAAEAAAEAAGQAAAJWUDhMDwAAAC8BQAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAEAAGQAAABWUDhMDwAAAC8BQAAABxDR//4HIqL/AQA=";

const create = vi.fn(() => "blob:local-file");
const revoke = vi.fn();

function show(entry: Partial<StoredAttachment>) {
    const host = document.createElement("div");
    const close = renderAttachment(host, {
        kind: "sticker",
        name: "sticker.bin",
        size: 0,
        mime: binary,
        ...entry
    });
    return { host, close };
}

beforeEach(() => {
    vi.stubGlobal("URL", { createObjectURL: create, revokeObjectURL: revoke });
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

it.each([
    ["still WebP", still, "sticker", "image/webp"],
    ["animated WebP", animated, "sticker", "image/webp"],
    [
        "PNG photo",
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVRkAAAAASUVORK5CYII=",
        "image",
        "image/png"
    ]
] as const)("previews saved %s bytes with generic file labels", async (_label, data, kind, mime) => {
    const blob = new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type: binary });
    const { host, close } = show({ blob, kind });
    expect(host.querySelector("a[download]")?.getAttribute("href")).toBe("blob:local-file");
    await vi.waitFor(() => expect(host.querySelector("img")?.alt).toBe("sticker.bin"));
    expect(host.textContent).toContain(mime);
    expect(host.textContent).toContain(`${blob.size} B`);
    close();
    expect(revoke).toHaveBeenCalledWith("blob:local-file");
});

it("renders a declared raster type with parameters immediately and reports a decode failure", () => {
    const blob = new Blob(["broken"], { type: "image/webp; version=1" });
    const { host, close } = show({ blob });
    const img = host.querySelector("img");
    expect(img).not.toBeNull();
    img!.dispatchEvent(new Event("error"));
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("Preview unavailable");
    expect(host.querySelector("a[download]")).not.toBeNull();
    close();
});

it("keeps an unrecognised sticker downloadable without embedding it", async () => {
    const { host, close } = show({
        name: "sticker.webp",
        blob: new Blob(["<svg xmlns='http://www.w3.org/2000/svg'/>"], { type: binary })
    });
    await vi.waitFor(() => expect(host.textContent).toContain("Preview unavailable"));
    expect(host.querySelector("img, svg, iframe, object, embed")).toBeNull();
    expect(host.querySelector("a[download]")?.getAttribute("download")).toBe("sticker.webp");
    close();
});

it("distinguishes a metadata-only sticker from an empty saved document", () => {
    const empty = new Blob([]);
    for (const entry of [{ size: 2000 }, { size: 2000, blob: empty }]) {
        const { host, close } = show(entry);
        expect(host.textContent).toContain("Only the file details");
        expect(host.querySelector("a, img")).toBeNull();
        close();
    }
    const { host, close } = show({ kind: "document", name: "empty.txt", mime: "text/plain", blob: empty });
    expect(host.querySelector("a[download]")?.getAttribute("download")).toBe("empty.txt");
    close();
});

it("retains the PDF view and save actions for saved documents", () => {
    const { host, close } = show({
        kind: "document",
        name: "map?.pdf",
        blob: new Blob(["%PDF-1.7"], { type: "application/pdf" })
    });
    expect(host.querySelector("a[target=_blank]")?.textContent).toBe("View PDF");
    expect(host.querySelector("a[download]")?.getAttribute("download")).toBe("map_.pdf");
    close();
});

it("shows how many bytes are available when the listed file is larger", () => {
    const { host, close } = show({ kind: "document", size: 900, blob: new Blob(["short"]) });
    expect(host.textContent).toContain("Saved 5 of 900 listed bytes.");
    expect(host.querySelector("a[download]")).not.toBeNull();
    close();
});

it("reports a file-opening error separately from missing file data", () => {
    create.mockImplementationOnce(() => {
        throw new Error("Blob unavailable");
    });
    const { host, close } = show({ blob: new Blob(["saved"]) });
    expect(host.textContent).toContain("The saved file could not be opened");
    expect(host.querySelector("a, img")).toBeNull();
    close();
    expect(revoke).not.toHaveBeenCalled();
});

it("can close the preview while the local file header is being read", async () => {
    const blob = new Blob([Uint8Array.from(atob(still), c => c.charCodeAt(0))], { type: binary });
    const buffer = await blob.arrayBuffer();
    let finish!: (bytes: ArrayBuffer) => void;
    const header = blob.slice(0, 16);
    vi.spyOn(header, "arrayBuffer").mockReturnValue(
        new Promise(resolve => {
            finish = resolve;
        })
    );
    const slice = vi.spyOn(blob, "slice").mockReturnValue(header);
    const { host, close } = show({ blob });
    expect(slice).toHaveBeenCalledOnce();
    expect(slice.mock.calls[0]?.[1]).toBeLessThanOrEqual(64);
    close();
    finish(buffer);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(host.querySelector("img")).toBeNull();
    expect(revoke).toHaveBeenCalledTimes(1);
});

it("sniffs empty MIME strings on stickers and adds sticker modifier class", async () => {
    const blob = new Blob([Uint8Array.from(atob(still), c => c.charCodeAt(0))], { type: "" });
    const { host, close } = show({ kind: "sticker", mime: "", name: "sticker.webp", blob });
    expect(host.querySelector(".wf-rewind-file--sticker")).not.toBeNull();
    await vi.waitFor(() => expect(host.querySelector("img")?.alt).toBe("sticker.webp"));
    expect(host.textContent).toContain("image/webp");
    close();
});

it("renders active download progress while a large attachment is still being captured", () => {
    const host = document.createElement("div");
    const close = renderAttachment(
        host,
        {
            kind: "document",
            name: "big-video.mp4",
            mime: "video/mp4",
            size: 2 * 1048576
        },
        { loaded: 512 * 1024, total: 2 * 1048576, status: "downloading" }
    );
    expect(host.querySelector(".wf-rewind-progress")?.textContent).toBe("Capturing file… 512 KB of 2.0 MB");
    expect(host.textContent).not.toContain("Only the file details");
    close();
});

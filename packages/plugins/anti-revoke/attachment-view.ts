import type { StoredAttachment } from "./history";
import type { DownloadProgress } from "./media";

const raster = /^image\/(?:jpeg|png|gif|webp|avif)$/;
const binary = /^(?:$|(?:application|binary)\/octet-stream)$/;

function mediaType(value = ""): string {
    return value.split(";", 1)[0]!.trim().toLowerCase();
}

/** Read only the file header when an archived picture has a generic MIME type. */
async function rasterType(blob: Blob): Promise<string | undefined> {
    const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const header = String.fromCharCode(...bytes);
    if (header.startsWith("RIFF") && header.slice(8, 12) === "WEBP") return "image/webp";
    if (header.startsWith("\xff\xd8\xff")) return "image/jpeg";
    if (header.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
    if (header.startsWith("GIF87a") || header.startsWith("GIF89a")) return "image/gif";
    if (header.startsWith("ftyp", 4) && /^(avif|avis)$/.test(header.slice(8, 12))) return "image/avif";
}

function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1048576) return `${Math.ceil(bytes / 1024)} KB`;
    return `${(bytes / 1048576).toFixed(1)} MB`;
}

function notice(text: string, className?: string): HTMLParagraphElement {
    const message = document.createElement("p");
    if (className) message.className = className;
    message.textContent = text;
    return message;
}

function progressLabel(progress: DownloadProgress): string {
    if (progress.loaded > 0 && progress.total > 0) {
        return `Capturing file… ${formatSize(progress.loaded)} of ${formatSize(progress.total)}`;
    }
    if (progress.loaded > 0) {
        return `Capturing file… ${formatSize(progress.loaded)}`;
    }
    return "Capturing file…";
}

export function renderAttachment(
    host: HTMLElement,
    attachment: StoredAttachment,
    progress?: DownloadProgress
): () => void {
    const { blob, kind } = attachment;
    const recordedType = mediaType(attachment.mime);
    const mime = mediaType(blob?.type || recordedType) || "application/octet-stream";
    const picture =
        kind === "sticker" ||
        kind === "image" ||
        kind === "instant_image" ||
        raster.test(recordedType) ||
        raster.test(mime);
    const card = document.createElement("div");
    card.className = `wf-rewind-file${kind === "sticker" ? " wf-rewind-file--sticker" : ""}`;
    const name = document.createElement("strong");
    const filename = attachment.name || kind || "attachment";
    name.textContent = filename;
    const detail = document.createElement("span");
    const saved = blob && (blob.size > 0 || (kind === "document" && !picture && !attachment.size));
    const bytes = saved ? blob.size : attachment.size || undefined;
    const describe = (type: string) => {
        detail.textContent = bytes === undefined ? type : `${type} · ${formatSize(bytes)}`;
    };
    describe(mime);
    card.append(name, detail);
    host.append(card);

    if (!saved) {
        if (progress) {
            card.append(notice(progressLabel(progress), "wf-rewind-progress"));
        } else {
            card.append(notice("Only the file details are saved in this entry."));
        }
        return () => undefined;
    }
    let url: string;
    try {
        url = URL.createObjectURL(blob);
    } catch {
        card.append(notice("The saved file could not be opened."));
        return () => undefined;
    }
    if (blob.size < attachment.size) {
        card.append(
            notice(`Saved ${blob.size.toLocaleString()} of ${attachment.size.toLocaleString()} listed bytes.`)
        );
    }

    const actions = document.createElement("div");
    if (mime === "application/pdf") {
        const view = document.createElement("a");
        view.href = url;
        view.target = "_blank";
        view.rel = "noopener noreferrer";
        view.textContent = "View PDF";
        actions.append(view);
    }
    const download = document.createElement("a");
    download.href = url;
    // biome-ignore lint/suspicious/noControlCharactersInRegex: filenames cannot contain control bytes.
    download.download = filename.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_");
    download.textContent = "Save file";
    actions.append(download);
    card.append(actions);

    let open = true;
    const unavailable = () => notice("Preview unavailable for this saved file.");
    const showImage = (type?: string) => {
        if (!open) return;
        if (!type) {
            actions.before(unavailable());
            return;
        }
        describe(type);
        const image = document.createElement("img");
        image.alt = filename;
        image.addEventListener(
            "error",
            () => {
                if (open) image.replaceWith(unavailable());
            },
            { once: true }
        );
        image.src = url;
        card.prepend(image);
    };

    if (raster.test(mime)) {
        showImage(mime);
    } else if (/^(?:video|audio)\//.test(mime)) {
        const player = document.createElement(mime.startsWith("video/") ? "video" : "audio");
        player.src = url;
        player.controls = true;
        player.preload = "metadata";
        card.prepend(player);
    } else if (picture && binary.test(mime)) {
        void rasterType(blob).then(showImage, () => showImage());
    } else if (picture) {
        actions.before(unavailable());
    }
    return () => {
        if (!open) return;
        open = false;
        const player = card.querySelector<HTMLMediaElement>("video, audio");
        player?.pause();
        player?.removeAttribute("src");
        URL.revokeObjectURL(url);
    };
}

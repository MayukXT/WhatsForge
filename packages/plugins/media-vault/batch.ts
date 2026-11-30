import type { PluginContext } from "@whatsforge/core";
import { serializeKey } from "../shared/safety";

export type Attachment = Record<string, any>;
export type DownloadData = { name: string; blob: Blob };
export type DownloadEntry = {
    message: Attachment;
    name: string;
    state: "waiting" | "saving" | "saved" | "failed" | "canceled";
    detail?: string;
};

export function selectedAttachments(ctx: PluginContext, selected: Attachment[]): Attachment[] {
    const associations = ctx.alias("messageAssociations") as Attachment | undefined;
    const preferred = ctx.alias("preferredMedia") as Attachment | undefined;
    const seen = new Set<unknown>();
    const files: Attachment[] = [];
    const visit = (message: Attachment, depth: number) => {
        const key = serializeKey(message.id) || message;
        if (seen.has(key)) return;
        seen.add(key);
        // A revoked model can retain mediaData even though its attachment is gone.
        if (["revoked", "ciphertext", "call_log"].includes(message.type)) return;
        if (message.type === "album" && depth < 4) {
            try {
                const children = associations?.getHiddenAssociatedMessages?.(message.id);
                if (Array.isArray(children) && children.length) {
                    const chosen = preferred?.getPreferredMediaMsgs?.(children) ?? children;
                    if (Array.isArray(chosen) && chosen.length) {
                        for (const child of chosen)
                            if (child && typeof child === "object") visit(child, depth + 1);
                        return;
                    }
                }
            } catch {
                // Let the native downloader retrieve the album if expansion is unavailable.
            }
        }
        if (
            message.mediaData ||
            [
                "image",
                "video",
                "audio",
                "ptt",
                "ptv",
                "instant_image",
                "instant_video",
                "document",
                "sticker",
                "album",
                "vcard",
                "multi_vcard"
            ].includes(message.type)
        )
            files.push(message);
    };
    for (const message of selected) visit(message, 0);
    return files;
}

export function downloadFilename(value: string): string {
    const base = value.split(/[\\/]/).at(-1) || "attachment";
    let clean = [...base]
        .filter(char => {
            const code = char.codePointAt(0)!;
            return code >= 32 && code !== 127 && !'<>:"|?*'.includes(char);
        })
        .join("")
        .replace(/^[. ]+|[. ]+$/g, "");
    if (!clean) clean = "attachment";
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean)) clean = `_${clean}`;
    if (clean.length > 220) {
        const dot = clean.lastIndexOf(".");
        const extension = dot > 0 && clean.length - dot <= 32 ? clean.slice(dot) : "";
        clean = clean.slice(0, 220 - extension.length) + extension;
    }
    return clean;
}

function aborted(signal: AbortSignal): void {
    if (signal.aborted) throw new DOMException("Canceled", "AbortError");
}

/** Stop waiting for native transfers on cancel; never save their late results. */
async function cancellable<T>(load: () => Promise<T>, signal: AbortSignal): Promise<T> {
    aborted(signal);
    let cancel: () => void = () => undefined;
    const canceled = new Promise<never>((_, reject) => {
        cancel = () => reject(new DOMException("Canceled", "AbortError"));
        signal.addEventListener("abort", cancel, { once: true });
    });
    try {
        return await Promise.race([
            Promise.resolve().then(() => {
                aborted(signal);
                return load();
            }),
            canceled
        ]);
    } finally {
        signal.removeEventListener("abort", cancel);
    }
}

export function downloadErrorName(error: unknown): string {
    return error && typeof error === "object" && "name" in error && typeof error.name === "string"
        ? error.name
        : "";
}

async function unusedFilename(
    directory: FileSystemDirectoryHandle,
    proposed: string,
    signal: AbortSignal,
    usedNames: Set<string>
): Promise<string> {
    const safe = downloadFilename(proposed);
    const dot = safe.lastIndexOf(".");
    const stem = dot > 0 ? safe.slice(0, dot) : safe;
    const extension = dot > 0 ? safe.slice(dot) : "";
    for (let number = 1; number <= 10_000; number++) {
        aborted(signal);
        const name = number === 1 ? safe : `${stem} (${number})${extension}`;
        const lower = name.toLowerCase();
        if (usedNames.has(lower)) continue;
        try {
            await directory.getFileHandle(name);
        } catch (error) {
            if (downloadErrorName(error) === "NotFoundError") {
                usedNames.add(lower);
                return name;
            }
            if (downloadErrorName(error) !== "TypeMismatchError") throw error;
        }
    }
    throw new Error("Too many files with the same name");
}

function failureDetail(error: unknown): string {
    const name = downloadErrorName(error);
    if (name === "NotAllowedError" || name === "SecurityError")
        return "Folder access or file write was denied.";
    if (name === "QuotaExceededError") return "Not enough storage space.";
    return "Could not retrieve or save this attachment. Retry when it is available.";
}

export async function saveBatch(
    messages: Attachment[],
    directory: FileSystemDirectoryHandle,
    getData: (message: Attachment) => Promise<DownloadData>,
    signal: AbortSignal,
    update: (entries: DownloadEntry[]) => void
): Promise<DownloadEntry[]> {
    const entries: DownloadEntry[] = messages.map((message, index) => ({
        message,
        name: downloadFilename(
            typeof message.filename === "string" ? message.filename : `Attachment ${index + 1}`
        ),
        state: "waiting"
    }));
    const usedNames = new Set<string>();
    update(entries);
    for (const entry of entries) {
        if (signal.aborted) break;
        let stream: FileSystemWritableFileStream | undefined;
        let created: string | undefined;
        entry.state = "saving";
        update(entries);
        try {
            const data = await cancellable(() => getData(entry.message), signal);
            if (!(data?.blob instanceof Blob)) throw new Error("No downloadable data");
            aborted(signal);
            const name = await unusedFilename(directory, data.name || entry.name, signal, usedNames);
            aborted(signal);
            const file = await directory.getFileHandle(name, { create: true });
            created = name;
            aborted(signal);
            stream = await file.createWritable();
            aborted(signal);
            await stream.write(data.blob);
            aborted(signal);
            await stream.close();
            stream = undefined;
            created = undefined;
            entry.name = name;
            entry.state = "saved";
        } catch (error) {
            if (stream) {
                try {
                    await stream.abort();
                } catch {
                    /* A failed close can already release the stream. */
                }
            }
            if (created) {
                try {
                    await directory.removeEntry(created);
                } catch {
                    /* Report failure even if cleanup is denied. */
                }
            }
            entry.state = signal.aborted ? "canceled" : "failed";
            if (entry.state === "failed") entry.detail = failureDetail(error);
        }
        update(entries);
    }
    for (const entry of entries) if (entry.state === "waiting") entry.state = "canceled";
    update(entries);
    return entries;
}

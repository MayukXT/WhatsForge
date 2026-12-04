import { jidOf, serializeKey } from "../shared/safety";

export interface StoredAttachment {
    name: string;
    mime: string;
    size: number;
    kind: string;
    blob?: Blob;
    filehash?: string;
    isAnimated?: boolean;
    isLottie?: boolean;
    /** Persisted CDN/decryption credentials kept until the decrypted blob is captured. */
    descriptor?: MediaDescriptor;
}

export interface MediaDescriptor {
    filehash: string;
    encFilehash: string;
    directPath: string;
    mediaKey: string;
    mediaKeyTimestamp?: number;
    deprecatedMms3Url: string;
    staticUrl: string;
    mimetype: string;
    msgType: string;
    mmsMediaType: string;
    size: number;
    filename: string;
    isGif: boolean;
    isNewsletter: boolean;
    isViewOnce: boolean;
    isAnimated: boolean;
    isLottie: boolean;
    vcardBody?: string;
}

export interface StoredMessageRevision {
    text: string;
    timestamp: number;
    isDeleted?: boolean;
}

export interface StoredMessageHistory {
    id: string;
    chatId: string;
    sender: string;
    originalText: string;
    currentText: string;
    isDeleted: boolean;
    isEdited: boolean;
    createdAt: number;
    updatedAt: number;
    deletedAt?: number;
    attachment?: StoredAttachment;
    revisions: StoredMessageRevision[];
}

const MEDIA_TYPES = new Set([
    "image",
    "instant_image",
    "video",
    "instant_video",
    "ptv",
    "audio",
    "ptt",
    "document",
    "sticker",
    "vcard",
    "multi_vcard"
]);

function nonEmptyString(...values: unknown[]): string {
    for (const value of values) {
        if (typeof value === "string") {
            const trimmed = value.trim();
            if (trimmed) return trimmed;
        }
    }
    return "";
}

function positiveNumber(...values: unknown[]): number {
    for (const value of values) {
        const n = Number(value);
        if (Number.isFinite(n) && n > 0) return n;
    }
    return 0;
}

function defaultMimeForKind(kind: string): string {
    switch (kind) {
        case "sticker":
            return "image/webp";
        case "image":
        case "instant_image":
            return "image/jpeg";
        case "video":
        case "ptv":
        case "instant_video":
            return "video/mp4";
        case "ptt":
            return "audio/ogg";
        case "audio":
            return "audio/mpeg";
        case "vcard":
        case "multi_vcard":
            return "text/vcard";
        default:
            return "application/octet-stream";
    }
}

function normalizeAttachmentKind(type: string, mime: string): string {
    if (type === "instant_image") return "image";
    if (type === "instant_video") return "video";
    if (type === "interactive") {
        const lower = mime.toLowerCase();
        if (lower.startsWith("image/")) return "image";
        if (lower.startsWith("video/")) return "video";
        if (lower.startsWith("audio/")) return "audio";
        return "document";
    }
    return type;
}

function defaultExtensionForMime(mime: string, kind: string): string {
    const base = mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    const sub = base.split("/")[1];
    if (sub) {
        if (sub === "jpeg") return "jpg";
        if (sub === "plain") return "txt";
        if (sub === "vcard") return "vcf";
        return sub.replace(/[^a-z0-9.+-]/g, "") || "bin";
    }
    if (kind === "sticker") return "webp";
    return "bin";
}

function defaultMmsMediaType(msg: Record<string, unknown>, rawType: string, mime: string): string {
    switch (rawType) {
        case "image":
        case "instant_image":
            return "image";
        case "video":
        case "instant_video":
            return msg.isGif === true ? "gif" : "video";
        case "ptv":
            return "ptv";
        case "ptt":
            return "ptt";
        case "audio":
            return "audio";
        case "sticker":
            return "sticker";
        case "document":
            return "document";
        default: {
            const lower = mime.toLowerCase();
            if (lower.startsWith("image/webp")) return "sticker";
            if (lower.startsWith("image/")) return "image";
            if (lower.startsWith("video/")) return "video";
            if (lower.startsWith("audio/")) return "audio";
            return "document";
        }
    }
}

function firstEntry(msg: Record<string, unknown>): Record<string, unknown> | undefined {
    try {
        const mediaObject = msg.mediaObject as
            | { entries?: { entries?: Array<Record<string, unknown>> } }
            | undefined;
        const entries = mediaObject?.entries?.entries;
        return Array.isArray(entries) && entries.length > 0 ? entries[0] : undefined;
    } catch {
        return undefined;
    }
}

function vcardPayload(msg: Record<string, unknown>, rawType: string): string {
    if (rawType === "vcard") return typeof msg.body === "string" ? msg.body : "";
    if (rawType === "multi_vcard" && Array.isArray(msg.vcardList)) {
        return msg.vcardList
            .map(item =>
                item &&
                typeof item === "object" &&
                typeof (item as Record<string, unknown>).vcard === "string"
                    ? ((item as Record<string, unknown>).vcard as string)
                    : ""
            )
            .filter(Boolean)
            .join("\n");
    }
    return "";
}

export function attachmentOf(msg: Record<string, unknown>): StoredAttachment | undefined {
    const rawType = String(msg.type ?? "");
    const media = msg.mediaData as Record<string, unknown> | undefined;
    const mediaObj = msg.mediaObject as Record<string, unknown> | undefined;
    const entry = firstEntry(msg);
    const hasInteractiveMedia =
        rawType === "interactive" &&
        Boolean(
            nonEmptyString(
                msg.filehash,
                media?.filehash,
                mediaObj?.filehash,
                msg.directPath,
                media?.directPath,
                entry?.directPath,
                msg.mediaKey,
                media?.mediaKey
            )
        );
    if (!MEDIA_TYPES.has(rawType) && !hasInteractiveMedia) return;
    const mime = nonEmptyString(msg.mimetype, media?.mimetype) || defaultMimeForKind(rawType);
    const kind = normalizeAttachmentKind(rawType, mime);
    const filehash = nonEmptyString(msg.filehash, media?.filehash, mediaObj?.filehash);
    const ext = defaultExtensionForMime(mime, kind);
    const defaultName =
        kind === "vcard" || kind === "multi_vcard"
            ? `${nonEmptyString(msg.vcardFormattedName, "contact")}.${ext}`
            : `${kind}.${ext}`;
    const name = nonEmptyString(msg.filename, media?.filename, defaultName);
    const size = positiveNumber(msg.size, media?.size, mediaObj?.size);
    const isAnimated = msg.isAnimated === true || media?.isAnimated === true;
    const isLottie = msg.isLottie === true || media?.isLottie === true;
    return {
        kind,
        mime,
        name,
        size,
        ...(filehash ? { filehash } : {}),
        ...(isAnimated ? { isAnimated: true } : {}),
        ...(isLottie ? { isLottie: true } : {})
    };
}

/**
 * Fallback recovery for models that are already `type === "revoked"` when
 * WhatsForge observes them, because WhatsApp sometimes leaves filehash /
 * CDN credentials on the model even after wiping `mediaData`.
 */
export function attachmentFromRevoked(msg: Record<string, unknown>): StoredAttachment | undefined {
    if (msg.type !== "revoked") return;
    const filehash = nonEmptyString(msg.filehash);
    const directPath = nonEmptyString(msg.directPath);
    const mediaKey = nonEmptyString(msg.mediaKey);
    const encFilehash = nonEmptyString(msg.encFilehash);
    const mimetype = nonEmptyString(msg.mimetype);
    if (!filehash && !(directPath && mediaKey && encFilehash)) return;
    const lower = mimetype.toLowerCase();
    const kind =
        lower === "image/webp"
            ? "sticker"
            : lower.startsWith("image/")
              ? "image"
              : lower.startsWith("video/")
                ? "video"
                : lower.startsWith("audio/")
                  ? "audio"
                  : "document";
    const mime = mimetype || defaultMimeForKind(kind);
    const ext = defaultExtensionForMime(mime, kind);
    return {
        kind,
        mime,
        name: nonEmptyString(msg.filename, `${kind}.${ext}`),
        size: positiveNumber(msg.size),
        ...(filehash ? { filehash } : {})
    };
}

/**
 * Snapshot immutable CDN + crypto fields synchronously before WhatsApp's
 * revoke action can clear `mediaData`, `deprecatedMms3Url`, or `mediaObject`.
 */
export function mediaDescriptorOf(
    msg: Record<string, unknown>,
    attachment?: StoredAttachment,
    resolveMmsType?: (msg: Record<string, unknown>) => string | undefined
): MediaDescriptor | undefined {
    const rawType = String(msg.type ?? "");
    const media = msg.mediaData as Record<string, unknown> | undefined;
    const mediaObj = msg.mediaObject as Record<string, unknown> | undefined;
    const entry = firstEntry(msg);

    const filehash = nonEmptyString(msg.filehash, media?.filehash, mediaObj?.filehash, attachment?.filehash);
    const encFilehash = nonEmptyString(msg.encFilehash, media?.encFilehash, entry?.encFilehash);
    const directPath = nonEmptyString(msg.directPath, media?.directPath, entry?.directPath);
    const mediaKey = nonEmptyString(msg.mediaKey, media?.mediaKey, entry?.mediaKey);
    const deprecatedMms3Url = nonEmptyString(msg.deprecatedMms3Url, entry?.deprecatedMms3Url);
    const staticUrl = nonEmptyString(msg.staticUrl, media?.staticUrl, entry?.staticUrl);
    const vcardBody = vcardPayload(msg, rawType);
    const mimetype = nonEmptyString(
        msg.mimetype,
        media?.mimetype,
        attachment?.mime,
        defaultMimeForKind(attachment?.kind ?? rawType)
    );
    const size = positiveNumber(msg.size, media?.size, mediaObj?.size, attachment?.size);

    if (!filehash && !directPath && !staticUrl && !vcardBody && !size) return undefined;

    const rawTimestamp = msg.mediaKeyTimestamp ?? media?.mediaKeyTimestamp ?? entry?.mediaKeyTimestamp;
    const mediaKeyTimestamp =
        typeof rawTimestamp === "number" && Number.isFinite(rawTimestamp) ? rawTimestamp : undefined;

    let mmsMediaType = "";
    try {
        mmsMediaType = nonEmptyString(resolveMmsType?.(msg));
    } catch {
        mmsMediaType = "";
    }
    if (!mmsMediaType) {
        mmsMediaType = defaultMmsMediaType(msg, rawType, mimetype);
    }

    const msgIdObj = msg.id as { remote?: unknown } | undefined;
    const chatJid =
        jidOf(msgIdObj?.remote) ||
        jidOf(msg.from) ||
        jidOf(msg.to) ||
        serializeKey(msg.id).split("_")[1] ||
        "";

    return {
        filehash,
        encFilehash,
        directPath,
        mediaKey,
        ...(mediaKeyTimestamp !== undefined ? { mediaKeyTimestamp } : {}),
        deprecatedMms3Url,
        staticUrl,
        mimetype,
        msgType: rawType,
        mmsMediaType,
        size,
        filename: nonEmptyString(msg.filename, media?.filename, attachment?.name),
        isGif: msg.isGif === true || media?.isGif === true,
        isNewsletter:
            msg.isNewsletter === true || media?.isNewsletter === true || chatJid.endsWith("@newsletter"),
        isViewOnce: msg.isViewOnce === true || media?.isViewOnce === true,
        isAnimated: msg.isAnimated === true || media?.isAnimated === true || attachment?.isAnimated === true,
        isLottie: msg.isLottie === true || media?.isLottie === true || attachment?.isLottie === true,
        ...(vcardBody ? { vcardBody } : {})
    };
}

// Older captures treated the encoded thumbnail in media.body as message text.
export function isEncodedPreview(text: string): boolean {
    return (
        /^(?:data:(?:image|application|video|audio)\/[^,]+;base64,|\/9j\/|iVBORw0KGgo|JVBERi0)/.test(text) &&
        text.length > 64
    );
}

export function messageText(msg: Record<string, unknown>): string {
    const value = attachmentOf(msg) ? msg.caption : msg.body || msg.caption;
    return typeof value === "string" && !isEncodedPreview(value) ? value.slice(0, 250_000) : "";
}

/** Migrate legacy deletion rows without counting deletion or duplicate signals as edits. */
export function normalizeHistory(record: StoredMessageHistory): StoredMessageHistory {
    const revisions: StoredMessageRevision[] = [];
    let deletedAt = record.deletedAt;
    for (const revision of record.revisions) {
        if (revision.isDeleted) {
            deletedAt ??= revision.timestamp;
            continue;
        }
        const text = isEncodedPreview(revision.text) ? "" : revision.text;
        if (revisions.length && revisions.at(-1)!.text === text) continue;
        revisions.push({ text, timestamp: revision.timestamp });
    }
    const clean = (text: string) => (isEncodedPreview(text) ? "" : text);
    if (!revisions.length)
        revisions.push({
            text: clean(record.currentText || record.originalText),
            timestamp: record.createdAt
        });
    return {
        ...record,
        ...(deletedAt ? { deletedAt } : {}),
        originalText: revisions[0]!.text,
        currentText: revisions.at(-1)!.text,
        isEdited: revisions.length > 1,
        revisions
    };
}

export function isRevokeProtocolMsg(msg: Record<string, unknown>): boolean {
    if (!msg.protocolMessageKey) return false;
    return (
        msg.kind === "protocol_revoke" || msg.subtype === "sender_revoke" || msg.subtype === "admin_revoke"
    );
}

export function isEditProtocolMsg(msg: Record<string, unknown>): boolean {
    return msg.type === "protocol" && msg.subtype === "message_edit" && Boolean(msg.protocolMessageKey);
}

export function historyBytes(record: StoredMessageHistory): number {
    const blobSize = record.attachment?.blob?.size ?? 0;
    const descriptorBytes = record.attachment?.descriptor ? 512 : 0;
    const revisions = Array.isArray(record.revisions) ? record.revisions : [];
    const textBytes =
        ((record.originalText?.length ?? 0) +
            (record.currentText?.length ?? 0) +
            revisions.reduce((sum, rev) => sum + (rev?.text?.length ?? 0), 0)) *
            2 +
        256;
    return textBytes + blobSize + descriptorBytes;
}

/** Small, dependency-free guards shared by first-party plugins. */

const MESSAGE_ID = /^(?:true|false)_[^_]+_[^_]+(?:_.+)?$/;
const JID = /^[A-Za-z0-9._:-]+@[A-Za-z0-9._:-]+$/;

export function isSerializedMessageId(value: string | null | undefined): boolean {
    return Boolean(value && MESSAGE_ID.test(value));
}

/**
 * WhatsApp's private key objects have changed shape across desktop releases.
 * Prefer the object's own stable string, then known serialized fields, and
 * only rebuild a key when all required pieces are present.
 */
export function serializeKey(value: unknown): string {
    if (typeof value === "string") return value;
    if (!value || typeof value !== "object") return "";

    const object = value as Record<string, unknown>;
    try {
        const own = String(value);
        if (isSerializedMessageId(own)) return own;
    } catch {
        // Some private objects throw from toString; field fallbacks still work.
    }

    for (const key of ["_serialized", "serialized", "id"]) {
        const candidate = object[key];
        if (typeof candidate === "string" && candidate) {
            if (isSerializedMessageId(candidate) || key !== "id") return candidate;
        }
    }

    const remote = jidOf(object.remote);
    const id = typeof object.id === "string" ? object.id : "";
    if (remote && id) return `${object.fromMe === true ? "true" : "false"}_${remote}_${id}`;
    return "";
}

/** Return a JID only when the value actually exposes one. */
export function jidOf(value: unknown): string {
    if (typeof value === "string") return JID.test(value) ? value : "";
    if (!value || typeof value !== "object") return "";

    const object = value as Record<string, unknown>;
    for (const key of ["_serialized", "serialized", "user", "jid"]) {
        const candidate = object[key];
        if (typeof candidate === "string" && JID.test(candidate)) return candidate;
    }
    try {
        const own = String(value);
        if (!own.startsWith("[object ") && JID.test(own)) return own;
    } catch {
        // Keep the helper total for odd private-model objects.
    }
    return "";
}

export function messageIdFrom(value: unknown): string {
    return serializeKey(value);
}

export function senderJid(message: unknown): string {
    if (!message || typeof message !== "object") return "";
    const object = message as Record<string, unknown>;
    const id =
        object.id && typeof object.id === "object" ? (object.id as Record<string, unknown>) : undefined;
    return jidOf(object.author) || jidOf(object.sender) || jidOf(id?.participant) || jidOf(object.from);
}

export function remoteJid(message: unknown): string {
    if (!message || typeof message !== "object") return "";
    const object = message as Record<string, unknown>;
    const id =
        object.id && typeof object.id === "object" ? (object.id as Record<string, unknown>) : undefined;
    return jidOf(id?.remote) || jidOf(object.from) || jidOf(object.to) || jidOf(object.chatId);
}

/**
 * `div[data-id]` also matches chat-list rows. Message-row classes are the
 * stable first filter; metadata descendants are the conservative fallback for
 * releases that rename those classes.
 */
export function isMessageBubble(element: Element | null): element is HTMLElement {
    if (!element) return false;
    const id = element.getAttribute("data-id");
    if (!isSerializedMessageId(id)) return false;
    return (
        element.matches(".message-in, .message-out") ||
        Boolean(
            element.querySelector(
                "[data-testid*='msg-meta'], [data-testid*='message-meta'], [data-icon='recalled-msg'], [data-icon='pencil'], span.selectable-text"
            )
        )
    );
}

export async function copyText(text: string): Promise<boolean> {
    if (!text) return false;
    try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // Clipboard permission failures are expected in some WebView states.
    }

    if (typeof document === "undefined" || !document.body) return false;
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "true");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    let copied = false;
    try {
        copied = document.execCommand("copy");
    } catch {
        copied = false;
    }
    textarea.remove();
    return copied;
}

export function mediaSource(element: Element | null): string {
    if (!element) return "";
    const media = element as HTMLMediaElement & HTMLImageElement;
    return media.currentSrc || media.src || element.getAttribute("src") || "";
}

export function isRenderableMediaSource(source: string): boolean {
    return /^(?:blob:|data:image\/(?:png|jpe?g|gif|webp|avif);|https?:\/\/)/i.test(source);
}

/** Values accepted by the wallpaper plugin for persistent CSS. */
export function safeWallpaperValue(value: string): string | undefined {
    const candidate = value.trim();
    if (!candidate) return undefined;
    if (/^https?:\/\//i.test(candidate)) {
        try {
            const url = new URL(candidate);
            if (url.username || url.password) return undefined;
            return url.href;
        } catch {
            return undefined;
        }
    }
    if (
        /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=]+$/i.test(candidate) &&
        candidate.length <= 1_500_000
    ) {
        return candidate;
    }
    if (/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/i.test(candidate)) return candidate;
    if (/^(?:rgb|hsl)a?\([^;{}<>]{1,80}\)$/i.test(candidate)) {
        try {
            if (
                typeof CSS === "undefined" ||
                typeof CSS.supports !== "function" ||
                CSS.supports("color", candidate)
            ) {
                return candidate;
            }
        } catch {
            return undefined;
        }
    }
    return undefined;
}

export function safeJid(value: string): string | undefined {
    const candidate = value.trim();
    return JID.test(candidate) ? candidate : undefined;
}

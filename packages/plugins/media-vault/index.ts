import { definePlugin, type PluginContext } from "@whatsforge/core";
import { isMessageBubble, isRenderableMediaSource, jidOf, mediaSource } from "../shared/safety";
import {
    avatarImageIn,
    avatarOverlayHost,
    findInfoSurface,
    isVisibleElement,
    targetJidFromInfoSurface
} from "../shared/surfaces";

/**
 * Universal media downloader and vault.
 *
 * Replaces the old `status-saver` plugin, which did one of these four jobs.
 *
 * Everything here saves media that WhatsApp has *already decrypted and put in the
 * page*, by reading the blob URL off the rendered element. That is a deliberate
 * limit: WhatsApp's media is end-to-end encrypted and the keys live in
 * `mediaKey` / `directPath`, so fetching and decrypting it ourselves would mean
 * reimplementing that pipeline and issuing our own requests to Meta's CDN — more
 * code, more to break on every release, and a traffic pattern that looks nothing
 * like a WhatsApp client. If you can see it, you can save it; if you cannot, no
 * button appears.
 *
 * The one exception is profile pictures, where WhatsApp itself hands us a plain
 * URL to the uncompressed original (`imgFull`) alongside the thumbnail it shows.
 */
export default definePlugin({
    id: "media-vault",
    name: "Media downloader & vault",
    description: "Save voice notes, statuses, view-once media and full-resolution profile pictures.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "media",
    tags: ["download", "media", "voice notes", "status", "view once", "avatar", "vault"],
    searchTerms: [
        "download",
        "save media",
        "voice note",
        "audio download",
        "status",
        "story",
        "stories",
        "save status",
        "view once",
        "viewonce",
        "profile picture",
        "avatar",
        "full res",
        "dp"
    ],
    // messages:store because the whole point is keeping a copy on this PC — the
    // badge should say so even though the copy lands in Downloads, not in a
    // WhatsForge database.
    permissions: ["ui", "messages:read", "chats:read", "messages:store"],
    accountRisk: "low",
    caveat: "Saving a view-once photo keeps a copy the sender expected to disappear. The button only works while WhatsApp has already rendered the media; it never re-fetches hidden or expired content.",

    settings: {
        voiceNotes: {
            type: "boolean",
            label: "Download button on voice notes",
            hint: "Adds a save button to voice message players.",
            default: true
        },
        statuses: {
            type: "boolean",
            label: "Download button in the Status viewer",
            hint: "Saves the photo or video you are currently watching.",
            default: true
        },
        viewOnce: {
            type: "boolean",
            label: "Download button on view-once media",
            hint: "Only while the media is open — WhatsApp does not keep it either.",
            default: false
        },
        profilePictures: {
            type: "boolean",
            label: "Full-resolution profile pictures",
            hint: "Adds a save button to Contact Info that fetches the original, not the small crop.",
            default: true
        },
        saveCaptions: {
            type: "boolean",
            label: "Save captions alongside media",
            hint: "Writes a matching .txt file when the media has a caption.",
            default: true
        },
        filenameFormat: {
            type: "select",
            label: "Filename format",
            default: "who_when",
            choices: [
                { value: "who_when", label: "Who and when (Status_Alice_2026-08-26.jpg)" },
                { value: "when", label: "Timestamp only (Status_20260826-1730.jpg)" }
            ]
        }
    },

    start(ctx) {
        injectStyles(ctx);
        hookStatusViewer(ctx);
        hookVoiceNotes(ctx);
        hookViewOnce(ctx);
        hookProfilePicture(ctx);

        ctx.dispose(() => {
            for (const el of document.querySelectorAll(".wf-dl-btn, .wf-dl-row")) el.remove();
            for (const host of document.querySelectorAll(".wf-profile-avatar-host")) {
                host.classList.remove("wf-profile-avatar-host");
            }
        });
    }
});

/* =========================================================================
   Icons and saving
   ========================================================================= */

const DOWNLOAD_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M19 9h-4V3H9v6H5l7 7 7-7ZM5 18v2h14v-2H5Z"/></svg>`;
const CHECK_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z"/></svg>`;
const FAIL_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z"/></svg>`;

/** Extensions we would rather write than what a MIME type maps to by default. */
const EXTENSIONS: Record<string, string> = {
    "audio/ogg": "ogg",
    "audio/opus": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/aac": "m4a",
    "audio/wav": "wav",
    "video/mp4": "mp4",
    "video/webm": "webm",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif"
};

function extensionFor(mime: string, fallback: string): string {
    const clean = mime.split(";")[0]!.trim().toLowerCase();
    if (EXTENSIONS[clean]) return EXTENSIONS[clean];
    const guess = clean.split("/")[1];
    return guess && /^[a-z0-9]{2,5}$/.test(guess) ? guess : fallback;
}

/** Windows refuses these outright, so stripping them is not merely tidiness. */
const BANNED_IN_NAMES = '\\/:*?"<>|';

/** Turns a contact or status name into something Explorer will accept as a filename. */
function safeName(value: string): string {
    let out = "";
    for (const char of value) {
        // Filtered by code point rather than by a regex range: the range form needs
        // literal control bytes in the source, which do not survive an edit.
        const code = char.codePointAt(0) ?? 0;
        if (code === 0x09 || code === 0x0a || code === 0x0d) {
            // Tab and newline are separators, so they become a space and get
            // collapsed below. Dropping them outright glued two words together.
            out += " ";
            continue;
        }
        if (code < 0x20 || code === 0x7f) continue;
        if (BANNED_IN_NAMES.includes(char)) continue;
        out += char;
    }
    return out.replace(/\s+/g, " ").trim().slice(0, 60) || "WhatsApp";
}

function stamp(): string {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function filenameFor(ctx: PluginContext, kind: string, who: string, extension: string): string {
    if (ctx.settings.filenameFormat === "when") return `${kind}_${stamp()}.${extension}`;
    const date = new Date().toISOString().slice(0, 10);
    return `${kind}_${safeName(who).replace(/ /g, "_")}_${date}.${extension}`;
}

/** Hands a blob to the browser's downloader. */
function save(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.style.display = "none";
    document.body.append(a);
    a.click();
    a.remove();
    // Long enough for the download to have started; revoking immediately cancels it.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Fetches a blob: or data: URL out of the page and saves it.
 *
 * These are same-origin by construction, so no CSP directive is involved — unlike
 * anything that tries to reach an outside host from this page.
 */
async function saveFrom(
    ctx: PluginContext,
    source: string,
    kind: string,
    who: string,
    fallbackExtension: string,
    caption?: string
): Promise<boolean> {
    if (!isRenderableMediaSource(source)) return false;
    try {
        const response = await fetch(source, {
            credentials: source.startsWith("blob:") ? "same-origin" : "omit"
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        if (blob.size === 0) throw new Error("empty blob");

        const extension = extensionFor(blob.type, fallbackExtension);
        const name = filenameFor(ctx, kind, who, extension);
        save(blob, name);

        if (caption && ctx.settings.saveCaptions === true) {
            const text = name.replace(/\.[^.]+$/, ".txt");
            save(new Blob([caption], { type: "text/plain;charset=utf-8" }), text);
        }
        return true;
    } catch (err) {
        // A rendered https profile URL can be downloaded by the browser even
        // when CORS blocks a script fetch. This fallback is still user initiated
        // and never runs against an unseen WhatsApp media path.
        if (/^https?:\/\//i.test(source)) {
            try {
                const a = document.createElement("a");
                a.href = source;
                a.download = filenameFor(ctx, kind, who, fallbackExtension);
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                a.style.display = "none";
                document.body.append(a);
                a.click();
                a.remove();
                return true;
            } catch {
                // Fall through to the concise diagnostic below.
            }
        }
        ctx.log.error(`could not save ${kind}`, err);
        return false;
    }
}

/** Swaps the icon to a tick or a cross and back, so a click always answers. */
function acknowledge(button: HTMLElement, ok: boolean): void {
    if (button instanceof HTMLButtonElement) {
        button.disabled = false;
        button.removeAttribute("aria-busy");
    }
    button.innerHTML = ok ? CHECK_ICON : FAIL_ICON;
    button.title = ok ? "Saved" : "Could not save — try again";
    button.classList.add(ok ? "done" : "failed");
    setTimeout(() => {
        button.innerHTML = DOWNLOAD_ICON;
        button.title = button.getAttribute("aria-label") || "Save media";
        button.classList.remove("done", "failed");
    }, 1600);
}

async function runSave(button: HTMLButtonElement, task: () => Promise<boolean>): Promise<void> {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.title = "Saving…";
    try {
        acknowledge(button, await task());
    } catch {
        acknowledge(button, false);
    }
}

function makeButton(label: string, extraClass = ""): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `wf-dl-btn ${extraClass}`.trim();
    button.setAttribute("aria-label", label);
    button.title = label;
    button.innerHTML = DOWNLOAD_ICON;
    return button;
}

/* =========================================================================
   Reading WhatsApp's own state
   ========================================================================= */

function activeChatName(ctx: PluginContext): string {
    const chats = ctx.alias("chats");
    const collection = (chats as Record<string, unknown> | undefined)?.ChatCollection;
    const current = (collection as { getActive?: () => Record<string, unknown> } | undefined)?.getActive?.();
    const name = current?.formattedTitle ?? current?.name;
    return typeof name === "string" && name ? name : "Chat";
}

function activeChatJid(ctx: PluginContext): string {
    const chats = ctx.alias("chats");
    const collection = (chats as Record<string, unknown> | undefined)?.ChatCollection;
    const current = (collection as { getActive?: () => Record<string, unknown> } | undefined)?.getActive?.();
    return jidOf(current?.id) || jidOf(current);
}

/**
 * Every media element WhatsApp has decrypted, indexed by its blob URL.
 *
 * The bubble in the DOM and the model in the collection have no attribute in
 * common to join on, so matching is by position: the nth media bubble in the
 * thread is the nth media message. Good enough to recover a caption and a
 * view-once flag, and nothing depends on it being right — a miss just means a
 * plainer filename.
 */
function captionNear(bubble: Element): string | undefined {
    const text = bubble.querySelector<HTMLElement>(".copyable-text span[dir='auto'], span.selectable-text");
    const caption = text?.innerText?.trim();
    return caption || undefined;
}

/* =========================================================================
   Status and stories
   ========================================================================= */

const STATUS_MODAL = "[data-animate-status-v3-modal='true'], div[data-testid='status-v3-modal']";

function isVisible(element: Element): boolean {
    const node = element as HTMLElement;
    if (!node.isConnected) return false;
    const style = getComputedStyle(node);
    return (
        style.display !== "none" && style.visibility !== "hidden" && node.getBoundingClientRect().width > 0
    );
}

function mediaIn(container: Element): HTMLVideoElement | HTMLImageElement | undefined {
    const candidates = [...container.querySelectorAll<HTMLVideoElement | HTMLImageElement>("video, img")];
    const visible = candidates.filter(
        element => isVisible(element) && isRenderableMediaSource(mediaSource(element))
    );
    visible.sort((left, right) => {
        const leftSize = left instanceof HTMLVideoElement ? left.videoWidth : left.naturalWidth;
        const rightSize = right instanceof HTMLVideoElement ? right.videoWidth : right.naturalWidth;
        const leftScore = (left instanceof HTMLVideoElement ? 2 : 1) * leftSize;
        const rightScore = (right instanceof HTMLVideoElement ? 2 : 1) * rightSize;
        return rightScore - leftScore;
    });
    return visible[0];
}

function statusModal(): HTMLElement | undefined {
    const known = document.querySelector<HTMLElement>(STATUS_MODAL);
    if (known && isVisible(known) && mediaIn(known)) return known;

    // Some desktop builds keep the status test id off the outer dialog. A
    // visible dialog or status-labelled root containing rendered media is the
    // conservative fallback; ordinary chat bubbles are not full-screen roots.
    const labelled = [
        ...document.querySelectorAll<HTMLElement>(
            "div[role='dialog'], [data-testid*='status'], [data-animate*='status'], [aria-label*='status' i]"
        )
    ].filter(element => isVisible(element) && Boolean(mediaIn(element)));
    labelled.sort((left, right) => {
        const a = left.getBoundingClientRect();
        const b = right.getBoundingClientRect();
        return b.width * b.height - a.width * a.height;
    });
    if (labelled[0]) return labelled[0];

    // The current viewer can be an unlabelled fixed WebView layer. Walk up from
    // rendered media and accept only a large fixed/absolute container so this
    // cannot accidentally attach a status action to a normal message bubble.
    const viewportArea = Math.max(1, window.innerWidth * window.innerHeight);
    for (const media of [...document.querySelectorAll<HTMLVideoElement | HTMLImageElement>("video, img")]) {
        if (!isVisible(media) || !isRenderableMediaSource(mediaSource(media))) continue;
        let candidate = media.parentElement;
        for (let depth = 0; candidate && depth < 10; depth += 1, candidate = candidate.parentElement) {
            const style = getComputedStyle(candidate);
            const rect = candidate.getBoundingClientRect();
            const area = rect.width * rect.height;
            if (
                (style.position === "fixed" || style.position === "absolute") &&
                area >= viewportArea * 0.45 &&
                rect.width >= window.innerWidth * 0.45 &&
                rect.height >= window.innerHeight * 0.65 &&
                mediaIn(candidate)
            ) {
                return candidate;
            }
        }
    }
    return undefined;
}

function statusActionContainer(modal: HTMLElement): HTMLElement | undefined {
    const header = modal.querySelector<HTMLElement>("header");
    const toolbar =
        header?.querySelector<HTMLElement>("[role='toolbar']") ||
        modal.querySelector<HTMLElement>("[role='toolbar']");
    if (toolbar && isVisibleElement(toolbar)) return toolbar;

    const candidates = [...(header || modal).querySelectorAll<HTMLElement>("div, span")]
        .map(element => ({
            element,
            buttons: [...element.children].filter(child => child.matches("button, [role='button']")).length
        }))
        .filter(candidate => candidate.buttons > 0 && isVisibleElement(candidate.element));
    candidates.sort((left, right) => {
        if (right.buttons !== left.buttons) return right.buttons - left.buttons;
        const a = left.element.getBoundingClientRect();
        const b = right.element.getBoundingClientRect();
        return a.width * a.height - b.width * b.height;
    });
    return (
        candidates[0]?.element ||
        header ||
        modal.querySelector<HTMLElement>("button")?.parentElement ||
        undefined
    );
}

function hookStatusViewer(ctx: PluginContext): void {
    const scan = () => {
        if (ctx.settings.statuses !== true) {
            for (const b of document.querySelectorAll(".wf-dl-btn--status")) b.remove();
            return;
        }

        const modal = statusModal();
        if (!modal) {
            document.querySelectorAll(".wf-dl-btn--status").forEach(button => {
                button.remove();
            });
            return;
        }

        const actions = statusActionContainer(modal);
        if (!actions || actions.querySelector(".wf-dl-btn--status")) return;

        const button = makeButton("Download status", "wf-dl-btn--status wf-dl-btn--overlay");
        button.addEventListener("click", async event => {
            event.preventDefault();
            event.stopPropagation();

            const media = mediaIn(modal);
            if (!media) {
                acknowledge(button, false);
                return;
            }
            const isVideo = media instanceof HTMLVideoElement;
            const source = mediaSource(media);
            const who =
                modal.querySelector("header span[dir='auto'], header strong")?.textContent?.trim() ||
                "Status";

            await runSave(button, () =>
                saveFrom(ctx, source, "Status", who, isVideo ? "mp4" : "jpg", captionNear(modal))
            );
        });

        actions.prepend(button);
    };

    ctx.interval(scan, 900);
}

/* =========================================================================
   Voice notes
   ========================================================================= */

function hookVoiceNotes(ctx: PluginContext): void {
    const scan = () => {
        if (ctx.settings.voiceNotes !== true) {
            for (const b of document.querySelectorAll(".wf-dl-btn--voice")) b.remove();
            return;
        }

        // An <audio> inside a bubble is a voice note or an audio file; either way it
        // is decrypted and saveable. WhatsApp keeps the element even when paused.
        for (const audio of document.querySelectorAll<HTMLAudioElement>("#main audio[src]")) {
            const bubble = audio.closest<HTMLElement>("div[data-id]");
            if (!isMessageBubble(bubble) || bubble.querySelector(".wf-dl-btn--voice")) continue;

            const player = audio.closest<HTMLElement>("div[aria-label], div[role='button']") ?? bubble;
            const host = player.parentElement ?? bubble;

            const button = makeButton("Save this voice note", "wf-dl-btn--voice wf-dl-btn--inline");
            button.addEventListener("click", async event => {
                event.preventDefault();
                event.stopPropagation();
                const source = mediaSource(audio);
                if (!isRenderableMediaSource(source)) {
                    acknowledge(button, false);
                    return;
                }
                const outgoing = bubble.classList.contains("message-out");
                const who = outgoing ? "Me" : activeChatName(ctx);
                await runSave(button, () => saveFrom(ctx, source, "Voice", who, "ogg"));
            });

            host.append(button);
        }
    };

    ctx.interval(scan, 900);
}

/* =========================================================================
   View-once and ephemeral media
   ========================================================================= */

function hookViewOnce(ctx: PluginContext): void {
    const scan = () => {
        if (ctx.settings.viewOnce !== true) {
            for (const b of document.querySelectorAll(".wf-dl-btn--once")) b.remove();
            return;
        }

        // WhatsApp opens view-once media in its own full-screen viewer, labelled with
        // its own icon. Anything on screen there has already been decrypted.
        const viewer = document.querySelector<HTMLElement>(
            "div[role='dialog']:has([data-icon='status-v3-viewonce']), div[role='dialog']:has([data-icon='view-once'])"
        );
        if (!viewer) return;

        const actions = viewer.querySelector("header div:last-child, div[role='toolbar']") ?? viewer;
        if (actions.querySelector(".wf-dl-btn--once")) return;

        const button = makeButton("Save this view-once media", "wf-dl-btn--once wf-dl-btn--overlay");
        button.addEventListener("click", async event => {
            event.preventDefault();
            event.stopPropagation();
            const media = mediaIn(viewer);
            if (!media) {
                acknowledge(button, false);
                return;
            }
            const isVideo = media instanceof HTMLVideoElement;
            const source = mediaSource(media);
            await runSave(button, () =>
                saveFrom(ctx, source, "ViewOnce", activeChatName(ctx), isVideo ? "mp4" : "jpg")
            );
        });

        actions.prepend(button);
    };

    ctx.interval(scan, 900);
}

/* =========================================================================
   Full-resolution profile pictures
   ========================================================================= */

/**
 * The uncompressed original, from WhatsApp's own collection.
 *
 * `ProfilePicThumbCollection` holds both: `img` is the small crop the UI shows and
 * `imgFull` is the original upload. Saving what is on screen gets you a ~96px
 * thumbnail, which is the whole reason this reads the model instead.
 */
function fullProfilePicture(ctx: PluginContext, jid: string): string | undefined {
    const module = ctx.alias("profilePics");
    const collection = (module as Record<string, unknown> | undefined)?.ProfilePicThumbCollection as
        | { get?: (id: string) => Record<string, unknown> | undefined }
        | undefined;
    const model = collection?.get?.(jid);
    if (!model) return undefined;

    for (const key of ["imgFull", "eurl", "img"]) {
        const value = model[key];
        if (typeof value === "string" && value) return value;
    }
    return undefined;
}

function hookProfilePicture(ctx: PluginContext): void {
    const scan = () => {
        if (ctx.settings.profilePictures !== true) {
            for (const r of document.querySelectorAll(".wf-profile-avatar-action")) r.remove();
            return;
        }

        const drawer = findInfoSurface();
        if (!drawer) return;

        const jid = targetJidFromInfoSurface(drawer) || activeChatJid(ctx);
        const image = avatarImageIn(drawer);
        const existing = drawer.querySelector<HTMLElement>(".wf-profile-avatar-action");
        if (!image || !jid) {
            existing?.remove();
            return;
        }

        const host = avatarOverlayHost(image, drawer);
        if (!host) {
            existing?.remove();
            return;
        }

        if (existing && existing.dataset.wfJid === jid && existing.parentElement === host) return;
        existing?.remove();

        host.classList.add("wf-profile-avatar-host");
        const button = makeButton("Download profile picture", "wf-profile-avatar-action");
        button.dataset.wfJid = jid;
        button.title = "Download profile picture (full resolution)";

        const activate = async () => {
            const source = fullProfilePicture(ctx, jid) ?? mediaSource(image);
            if (!isRenderableMediaSource(source || "")) return;
            const who = drawer.querySelector("header span[dir='auto']")?.textContent?.trim() ?? "Contact";
            await runSave(button, () => saveFrom(ctx, source, "Avatar", who, "jpg"));
        };

        button.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            void activate();
        });

        host.append(button);
    };

    ctx.interval(scan, 1000);
}

/* =========================================================================
   Styles
   ========================================================================= */

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-dl-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: none;
    background: transparent;
    color: var(--text-secondary, #8696a0);
    cursor: pointer;
    border-radius: 50%;
    transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1), background-color 120ms ease, color 120ms ease;
}
.wf-dl-btn:active { transform: scale(0.94); }
.wf-dl-btn.done { color: var(--primary, #00a884); }
.wf-dl-btn.failed { color: var(--wds-cool-gray-negative, #ea4335); }

/* Over a photo or video, where there is no theme to inherit from. */
.wf-dl-btn--overlay {
    width: 40px;
    height: 40px;
    margin-right: 8px;
    background: rgba(0, 0, 0, 0.45);
    color: #fff;
}
.wf-dl-btn--overlay:hover { background: rgba(0, 0, 0, 0.72); color: var(--primary, #00a884); }

/* Beside a voice note, inside the bubble. */
.wf-dl-btn--inline {
    width: 28px;
    height: 28px;
    margin-left: 2px;
    opacity: 0;
    transition: opacity 120ms ease, transform 120ms cubic-bezier(0.16, 1, 0.3, 1), color 120ms ease;
}
.wf-dl-btn--inline svg { width: 16px; height: 16px; }
/* Revealed on hover, like WhatsApp's own per-message actions — a permanent extra
   button on every voice note would be noise on a thread full of them. */
div.message-in:hover .wf-dl-btn--inline,
div.message-out:hover .wf-dl-btn--inline,
.wf-dl-btn--inline:focus-visible { opacity: 1; }
.wf-dl-btn--inline:hover { color: var(--primary, #00a884); background: var(--background-default-hover, rgba(255,255,255,0.08)); }

/* Small, obvious control anchored to the avatar instead of a noisy drawer row. */
.wf-profile-avatar-host {
    position: relative !important;
    overflow: visible !important;
}
.wf-profile-avatar-action {
    position: absolute;
    right: 4px;
    bottom: 4px;
    z-index: 2;
    width: 30px;
    height: 30px;
    margin: 0;
    border: 1px solid rgba(255, 255, 255, 0.24);
    background: rgba(17, 19, 21, 0.82);
    color: #fff;
    opacity: 0.96;
}
.wf-profile-avatar-action:hover,
.wf-profile-avatar-action:focus-visible {
    background: var(--primary, #00a884);
    color: #071b13;
    outline: none;
}
.wf-profile-avatar-action svg { width: 16px; height: 16px; }

@media (prefers-reduced-motion: reduce) {
    .wf-dl-btn, .wf-dl-btn--inline { transition: none; }
    .wf-dl-btn:active { transform: none; }
}
`);
}

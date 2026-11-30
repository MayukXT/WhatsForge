import { definePlugin, type PluginContext } from "@whatsforge/core";
import { isRenderableMediaSource, mediaSource } from "../shared/safety";
import {
    avatarImageIn,
    avatarOverlayHost,
    findInfoSurface,
    findStatusViewer,
    isVisibleElement,
    rectInHost,
    statusActions,
    targetJidFromInfoSurface
} from "../shared/surfaces";
import { hookSelectionDownloads } from "./selection-downloads";

/**
 * Downloads media already available in the client.
 *
 * Selected attachments use WhatsApp's own download/decryption pipeline, including
 * attachments outside the rendered viewport. Individual voice/Status actions use
 * rendered media URLs. Profile pictures prefer the host's cached larger source.
 * No custom CDN/decryption pipeline or persistent media collection is introduced.
 */
export default definePlugin({
    id: "media-vault",
    name: "Better Downloads",
    description:
        "Download selected photos, videos, voice notes and documents together—including forwarded messages—from individual and group chats.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "media",
    tags: ["download", "media", "voice notes", "status", "view once", "avatar", "vault"],
    searchTerms: [
        "download",
        "save media",
        "bulk download",
        "selected files",
        "documents",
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
    caveat: "Downloads available media; there is no persistent vault. Hidden or expired View Once media cannot be recovered. Profile quality depends on the source WhatsApp exposes.",

    settings: {
        advanced: { type: "boolean", label: "Advanced download options", default: false },
        bulkDownloads: {
            type: "boolean",
            label: "Download all selected attachments",
            hint: "Save mixed selections to a folder using WhatsApp's download button, with no extra batch limit.",
            default: true
        },
        statuses: {
            type: "boolean",
            label: "Download button in the Status viewer",
            hint: "Saves the photo or video you are currently watching.",
            default: true
        },
        viewOnce: {
            when: values => values.advanced === true,
            parent: "advanced",
            type: "boolean",
            label: "Download button on view-once media",
            hint: "Only while the media is open — WhatsApp does not keep it either.",
            default: false
        },
        profilePictures: {
            type: "boolean",
            label: "Download profile pictures",
            hint: "Uses the largest cached picture WhatsApp exposes, with the displayed image as a fallback.",
            default: true
        },
        saveCaptions: {
            when: values => values.advanced === true,
            parent: "advanced",
            type: "boolean",
            label: "Save captions alongside media",
            hint: "Writes a matching .txt caption for individual media and Status downloads.",
            default: true
        },
        filenameFormat: {
            when: values => values.advanced === true,
            parent: "advanced",
            type: "select",
            label: "Status and profile-picture filenames",
            hint: "Selected batches use WhatsApp's native filenames.",
            default: "who_when",
            choices: [
                { value: "who_when", label: "Who and when (Status_Alice_2026-08-26.jpg)" },
                { value: "when", label: "Timestamp only (Status_20260826-1730.jpg)" }
            ]
        }
    },

    start(ctx) {
        injectStyles(ctx);
        hookSelectionDownloads(ctx);
        hookStatusViewer(ctx);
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
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function filenameFor(ctx: PluginContext, kind: string, who: string, extension: string): string {
    if (ctx.settings.filenameFormat === "when") return `${kind}_${stamp()}.${extension}`;
    return `${kind}_${safeName(who).replace(/ /g, "_")}_${stamp()}.${extension}`;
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
    // Long enough for large or slow downloads; revoking early can cancel transfers.
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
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
    button.title = ok ? "Download requested" : "Could not download — try again";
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

function captionNear(bubble: Element): string | undefined {
    const text = bubble.querySelector<HTMLElement>(".copyable-text span[dir='auto'], span.selectable-text");
    const caption = text?.innerText?.trim();
    return caption || undefined;
}

/* =========================================================================
   Status and stories
   ========================================================================= */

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
    const viewer = findStatusViewer();
    return viewer && mediaIn(viewer) ? viewer : undefined;
}

function hookStatusViewer(ctx: PluginContext): void {
    let mounted = false;
    const clearStatusButtons = () => {
        if (!mounted) return;
        mounted = false;
        for (const b of document.querySelectorAll(".wf-dl-btn--status")) b.remove();
    };
    const scan = () => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        if (ctx.settings.statuses !== true) {
            clearStatusButtons();
            return;
        }

        const modal = statusModal();
        if (!modal) {
            clearStatusButtons();
            return;
        }

        const actions = statusActions(modal);
        for (const stale of document.querySelectorAll(".wf-dl-btn--status")) {
            if (!actions?.contains(stale)) stale.remove();
        }
        if (!actions || actions.querySelector(".wf-dl-btn--status")) return;

        const button = makeButton("Download status", "wf-dl-btn--status wf-dl-btn--overlay");
        button.addEventListener("click", async event => {
            event.preventDefault();
            event.stopPropagation();

            if (!modal.isConnected || statusModal() !== modal) return;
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

        mounted = true;
        actions.prepend(button);
    };

    let clickTimer: ReturnType<typeof setTimeout> | undefined;
    ctx.listen(
        document,
        "click",
        () => {
            if (clickTimer !== undefined) clearTimeout(clickTimer);
            clickTimer = setTimeout(() => {
                clickTimer = undefined;
                scan();
            }, 120);
        },
        { capture: true }
    );
    ctx.dispose(() => {
        if (clickTimer !== undefined) {
            clearTimeout(clickTimer);
            clickTimer = undefined;
        }
    });
    ctx.interval(scan, 1500);
}

/* =========================================================================
   View-once and ephemeral media
   ========================================================================= */

function hookViewOnce(ctx: PluginContext): void {
    const viewerSelector =
        "div[role='dialog']:has(header [data-icon='status-v3-viewonce']), div[role='dialog']:has(header [data-icon='view-once'])";
    let mounted = false;
    const clearOnceButtons = () => {
        if (!mounted) return;
        mounted = false;
        for (const b of document.querySelectorAll(".wf-dl-btn--once")) b.remove();
    };
    const scan = () => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        if (ctx.settings.viewOnce !== true) {
            clearOnceButtons();
            return;
        }
        if (!document.querySelector("div[role='dialog']")) {
            clearOnceButtons();
            return;
        }

        // WhatsApp opens view-once media in its own full-screen viewer, labelled with
        // its own icon. Anything on screen there has already been decrypted.
        const viewer = [...document.querySelectorAll<HTMLElement>(viewerSelector)].find(
            candidate => isVisibleElement(candidate) && mediaIn(candidate)
        );
        if (mounted) {
            for (const old of document.querySelectorAll(".wf-dl-btn--once"))
                if (!viewer?.contains(old)) old.remove();
        }
        if (!viewer) {
            mounted = false;
            return;
        }

        const actions = statusActions(viewer);
        if (!actions) return;
        if (actions.querySelector(".wf-dl-btn--once")) return;

        const button = makeButton("Save this view-once media", "wf-dl-btn--once wf-dl-btn--overlay");
        button.addEventListener("click", async event => {
            event.preventDefault();
            event.stopPropagation();
            if (!isVisibleElement(viewer) || !viewer.matches(viewerSelector)) return;
            const media = mediaIn(viewer);
            if (!media) {
                acknowledge(button, false);
                return;
            }
            const isVideo = media instanceof HTMLVideoElement;
            const source = mediaSource(media);
            await runSave(button, () =>
                saveFrom(
                    ctx,
                    source,
                    "ViewOnce",
                    activeChatName(ctx),
                    isVideo ? "mp4" : "jpg",
                    captionNear(viewer)
                )
            );
        });

        mounted = true;
        actions.prepend(button);
    };

    let clickTimer: ReturnType<typeof setTimeout> | undefined;
    ctx.listen(
        document,
        "click",
        () => {
            if (clickTimer !== undefined) clearTimeout(clickTimer);
            clickTimer = setTimeout(() => {
                clickTimer = undefined;
                scan();
            }, 120);
        },
        { capture: true }
    );
    ctx.dispose(() => {
        if (clickTimer !== undefined) {
            clearTimeout(clickTimer);
            clickTimer = undefined;
        }
    });
    ctx.interval(scan, 1500);
}

/* =========================================================================
   Full-resolution profile pictures
   ========================================================================= */

/**
 * Prefer the represented contact's larger cached source when available.
 * Field names do not prove the original upload's resolution; never promise that.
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
    let mounted = false;
    let needsPosition = true;
    let lastDrawer: Element | null = null;
    let lastImage: Element | null = null;
    let lastHost: Element | null = null;

    ctx.listen(window, "resize", () => {
        needsPosition = true;
    });

    const scan = () => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        if (ctx.settings.profilePictures !== true) {
            if (mounted) {
                mounted = false;
                for (const r of document.querySelectorAll(".wf-profile-avatar-action")) r.remove();
            }
            return;
        }

        const drawer = findInfoSurface();
        if (!drawer) return;

        const jid = targetJidFromInfoSurface(drawer);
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

        const position = (control: HTMLElement) => {
            const rect = rectInHost(image.getBoundingClientRect(), host);
            const left = `${rect.left + rect.width - 34}px`;
            const top = `${rect.top + rect.height - 34}px`;
            if (control.style.left !== left) control.style.left = left;
            if (control.style.top !== top) control.style.top = top;
            if (control.style.right !== "auto") control.style.right = "auto";
            if (control.style.bottom !== "auto") control.style.bottom = "auto";
        };
        if (existing && existing.dataset.wfJid === jid && existing.parentElement === host) {
            if (needsPosition || drawer !== lastDrawer || image !== lastImage || host !== lastHost) {
                lastDrawer = drawer;
                lastImage = image;
                lastHost = host;
                needsPosition = false;
                position(existing);
            }
            return;
        }
        existing?.remove();

        host.classList.add("wf-profile-avatar-host");
        const button = makeButton("Download profile picture", "wf-profile-avatar-action");
        button.dataset.wfJid = jid;
        button.title = "Download available profile picture";

        const activate = async () => {
            if (!drawer.isConnected || targetJidFromInfoSurface(drawer) !== jid) return;
            const currentImage = avatarImageIn(drawer);
            if (!currentImage) return;
            const source = fullProfilePicture(ctx, jid) ?? mediaSource(currentImage);
            if (!isRenderableMediaSource(source || "")) return;
            const who = drawer.querySelector("header span[dir='auto']")?.textContent?.trim() ?? "Contact";
            await runSave(button, () => saveFrom(ctx, source, "Avatar", who, "jpg"));
        };

        button.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            void activate();
        });

        mounted = true;
        host.append(button);
        lastDrawer = drawer;
        lastImage = image;
        lastHost = host;
        needsPosition = false;
        position(button);
    };

    let clickTimer: ReturnType<typeof setTimeout> | undefined;
    ctx.listen(
        document,
        "click",
        () => {
            if (clickTimer !== undefined) clearTimeout(clickTimer);
            clickTimer = setTimeout(() => {
                clickTimer = undefined;
                scan();
            }, 120);
        },
        { capture: true }
    );
    ctx.dispose(() => {
        if (clickTimer !== undefined) {
            clearTimeout(clickTimer);
            clickTimer = undefined;
        }
    });
    ctx.interval(scan, 1500);
}

/* =========================================================================
   Styles
   ========================================================================= */

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-dl-btn {
    appearance: none;
    box-sizing: border-box;
    padding: 0;
    min-width: 0;
    min-height: 0;
    line-height: 0;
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
.wf-dl-btn svg { display:block; flex:none; }
.wf-dl-btn:active { transform: scale(0.94); }
.wf-dl-btn.done { color: var(--wf-green, var(--WDS-accent, #00a884)); }
.wf-dl-btn.failed { color: var(--wds-cool-gray-negative, #ea4335); }

/* Over a photo or video, where there is no theme to inherit from. */
.wf-dl-btn--overlay {
    width: 40px;
    height: 40px;
    margin-right: 8px;
    background: rgba(0, 0, 0, 0.45);
    color: #fff;
}
.wf-dl-btn--overlay:hover { background: rgba(0, 0, 0, 0.72); color: var(--wf-green, var(--WDS-accent, #00a884)); }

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
.wf-dl-btn--inline:hover { color: var(--wf-green, var(--WDS-accent, #00a884)); background: var(--background-default-hover, rgba(255,255,255,0.08)); }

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
    background: var(--wf-green, var(--WDS-accent, #00a884));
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

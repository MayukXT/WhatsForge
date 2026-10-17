import { definePlugin, type PluginContext } from "@whatsforge/core";
import { closeDialog, openDialog } from "../shared/dialog";
import { jidOf, safeJid, safeWallpaperValue } from "../shared/safety";
import { findInfoSurface, targetJidFromInfoSurface } from "../shared/surfaces";

/**
 * Custom Chat Wallpaper per Contact.
 *
 * Assign unique background wallpapers, solid colors, or image URLs to individual
 * direct chats and groups.
 *
 * Integrates directly into WhatsApp's native Contact Info / Group Info sidebar
 * drawer so you can set custom wallpapers right from the contact settings.
 */
export default definePlugin({
    id: "custom-wallpapers",
    name: "Custom chat wallpapers",
    description: "Set unique wallpaper images or background colors for individual contacts and groups.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "appearance",
    tags: ["wallpaper", "custom", "background", "themes", "personalization"],
    searchTerms: ["wallpaper", "background", "chat wallpaper", "custom wallpaper", "contact wallpaper"],
    permissions: ["ui", "chats:read"],
    compatibility: ctx =>
        ctx.alias("chats")?.ChatCollection ? true : "WhatsApp's chat collection is unavailable",

    settings: {
        defaultDim: {
            type: "slider",
            label: "Wallpaper dim level",
            hint: "Darkens custom wallpapers to keep message text easily readable.",
            default: 20,
            min: 0,
            max: 80,
            step: 5,
            unit: "%"
        }
    },

    start(ctx) {
        hookChatWallpaper(ctx);
        hookContactInfoDrawer(ctx);
        injectStyles(ctx);
    },

    settingsChanged() {
        // Force the active chat to be re-applied with the new dim level.
        activeChatJid = "";
    }
});

const WALLPAPER_STORAGE_KEY = "whatsforge.custom_wallpapers";
const MAX_WALLPAPERS = 500;
const WALLPAPER_ICON_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2Zm0 16H5V5h14v14Zm-5.04-6.71-2.75 3.54-1.96-2.36L6.5 17h11l-3.54-4.71Z"/></svg>`;

function getWallpapers(): Record<string, string> {
    try {
        const value = JSON.parse(localStorage.getItem(WALLPAPER_STORAGE_KEY) || "{}");
        if (!value || typeof value !== "object" || Array.isArray(value)) return {};
        return Object.entries(value)
            .slice(0, MAX_WALLPAPERS)
            .reduce<Record<string, string>>((out, [jid, raw]) => {
                const safe = typeof raw === "string" ? safeWallpaperValue(raw) : undefined;
                if (safeJid(jid) && safe) out[jid] = safe;
                return out;
            }, {});
    } catch {
        return {};
    }
}

function saveWallpaper(jid: string, urlOrColor: string): boolean {
    if (!safeJid(jid)) return false;
    const list = getWallpapers();
    const safe = urlOrColor ? safeWallpaperValue(urlOrColor) : undefined;
    if (urlOrColor && !safe) return false;
    if (safe) list[jid] = safe;
    else delete list[jid];
    try {
        localStorage.setItem(WALLPAPER_STORAGE_KEY, JSON.stringify(list));
        return true;
    } catch {
        return false;
    }
}

let activeChatJid = "";
let originalMainStyle:
    | {
          main: HTMLElement;
          backgroundImage: string;
          backgroundColor: string;
          backgroundSize: string;
          backgroundPosition: string;
      }
    | undefined;
let activeWallpaperModal: HTMLElement | null = null;

function restoreMainWallpaper(): void {
    if (!originalMainStyle) return;
    const { main, backgroundImage, backgroundColor, backgroundSize, backgroundPosition } = originalMainStyle;
    if (main.isConnected) {
        main.style.backgroundImage = backgroundImage;
        main.style.backgroundColor = backgroundColor;
        main.style.backgroundSize = backgroundSize;
        main.style.backgroundPosition = backgroundPosition;
        delete main.dataset.wfCustomWallpaper;
    }
    originalMainStyle = undefined;
}

function hookChatWallpaper(ctx: PluginContext): void {
    if (typeof window !== "undefined")
        ctx.listen(window, "whatsforge:preferences-changed", () => {
            activeChatJid = "";
        });
    const updateWallpaper = () => {
        const main = document.querySelector<HTMLElement>("#main");
        if (!main) {
            restoreMainWallpaper();
            activeChatJid = "";
            return;
        }

        const chats = ctx.alias("chats");
        const activeChat = (chats as Record<string, unknown> | undefined)?.ChatCollection;
        const current = (
            activeChat as { getActive?: () => Record<string, unknown> } | undefined
        )?.getActive?.();
        const jid = jidOf(current?.id) || jidOf(current);

        if (jid === activeChatJid && main.dataset.wfCustomWallpaper) return;
        restoreMainWallpaper();
        activeChatJid = jid;

        const wallpapers = getWallpapers();
        const customVal = wallpapers[jid];

        if (customVal) {
            originalMainStyle = {
                main,
                backgroundImage: main.style.backgroundImage,
                backgroundColor: main.style.backgroundColor,
                backgroundSize: main.style.backgroundSize,
                backgroundPosition: main.style.backgroundPosition
            };
            main.dataset.wfCustomWallpaper = "true";
            const requestedDim = Number(ctx.settings.defaultDim);
            const dim = Number.isFinite(requestedDim) ? Math.min(80, Math.max(0, requestedDim)) : 20;
            if (/^(?:https?:\/\/|data:image\/)/i.test(customVal)) {
                const cssValue = customVal.replace(/["\\)]/g, match => `\\${match}`);
                main.style.backgroundImage = `linear-gradient(rgba(0, 0, 0, ${dim / 100}), rgba(0, 0, 0, ${dim / 100})), url("${cssValue}")`;
                main.style.backgroundSize = "cover";
                main.style.backgroundPosition = "center";
            } else {
                main.style.backgroundImage = "none";
                main.style.backgroundColor = customVal;
            }
        } else {
            restoreMainWallpaper();
        }
    };

    ctx.interval(updateWallpaper, 800);

    ctx.dispose(() => {
        restoreMainWallpaper();
        activeChatJid = "";
        closeDialog(activeWallpaperModal);
        activeWallpaperModal = null;
    });
}

function hookContactInfoDrawer(ctx: PluginContext): void {
    const scan = () => {
        const contactDrawer = findInfoSurface();
        if (!contactDrawer) return;
        const jid = targetJidFromInfoSurface(contactDrawer);
        const existing = contactDrawer.querySelector<HTMLElement>(".wf-contact-wallpaper-row");
        if (jid && existing?.dataset.wfJid === jid) return;
        existing?.remove();
        if (!jid) return;

        // Locate Chat Settings or Actions section inside drawer
        const container = contactDrawer.querySelector("div[role='list'], div:has(> div[role='button'])");
        if (!container) return;

        const row = document.createElement("button");
        row.type = "button";
        row.dataset.wfJid = jid;
        row.className = "wf-contact-wallpaper-row";
        row.setAttribute("role", "button");
        row.innerHTML = `
            <div class="wf-row-icon">${WALLPAPER_ICON_SVG}</div>
            <div class="wf-row-content">
                <span class="wf-row-title">Custom Wallpaper</span>
                <span class="wf-row-subtitle">Set custom image or color for this chat</span>
            </div>
        `;

        row.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            if (!contactDrawer.isConnected || targetJidFromInfoSurface(contactDrawer) !== jid) return;
            openWallpaperPickerModal(jid);
        });

        container.appendChild(row);
    };

    ctx.interval(scan, 1000);

    ctx.dispose(() => {
        for (const r of document.querySelectorAll(".wf-contact-wallpaper-row")) {
            r.remove();
        }
    });
}

const UPLOAD_ICON_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>`;

function compressImageFile(file: File, callback: (dataUrl: string) => void): void {
    const reader = new FileReader();
    reader.onload = e => {
        const raw = e.target?.result as string;
        if (!raw) return;
        const img = new Image();
        img.onload = () => {
            const maxDim = 1920;
            let width = img.naturalWidth;
            let height = img.naturalHeight;
            if (width > maxDim || height > maxDim) {
                if (width > height) {
                    height = Math.round((height * maxDim) / width);
                    width = maxDim;
                } else {
                    width = Math.round((width * maxDim) / height);
                    height = maxDim;
                }
            }
            const canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            if (ctx) {
                ctx.drawImage(img, 0, 0, width, height);
                callback(canvas.toDataURL("image/jpeg", 0.82));
            } else {
                callback(raw);
            }
        };
        img.onerror = () => callback(raw);
        img.src = raw;
    };
    reader.readAsDataURL(file);
}

function openWallpaperPickerModal(jid: string): void {
    if (!jid) return;
    closeDialog(activeWallpaperModal);
    let currentVal = getWallpapers()[jid] || "";

    const backdrop = document.createElement("div");
    backdrop.className = "wf-wp-backdrop";

    backdrop.innerHTML = `
        <div class="wf-wp-modal">
            <div class="wf-wp-header">
                <div class="wf-wp-header-text">
                    <h3>Chat Wallpaper</h3>
                    <span class="wf-wp-sub">Custom background for this contact</span>
                </div>
                <button type="button" class="wf-wp-close" aria-label="Close">✕</button>
            </div>
            <div class="wf-wp-body">
                <!-- Live Preview Mockup -->
                <div class="wf-wp-preview-wrap">
                    <div class="wf-wp-preview-box" id="wf-wp-preview">
                        <div class="wf-wp-mock-bubble in">Hey, what do you think?</div>
                        <div class="wf-wp-mock-bubble out">Looks clean and sharp!</div>
                    </div>
                </div>

                <!-- Local File Upload Dropzone -->
                <label class="wf-wp-dropzone" id="wf-wp-dropzone" tabindex="0" role="button" aria-label="Upload wallpaper image">
                    <input type="file" id="wf-wp-file-input" accept="image/*" style="display:none;" />
                    <div class="wf-wp-drop-icon">${UPLOAD_ICON_SVG}</div>
                    <div class="wf-wp-drop-details">
                        <span class="wf-wp-drop-title">Upload image from computer</span>
                        <span class="wf-wp-drop-hint">Click or drag image here (PNG, JPG, WebP)</span>
                    </div>
                </label>

                <div class="wf-wp-divider"><span>or enter URL / color</span></div>

                <!-- URL or Color Input -->
                <label for="wf-wp-input">Image URL or color</label><input id="wf-wp-input" class="wf-wp-input" placeholder="https://example.com/wallpaper.jpg or #0f172a" value="${escapeHtml(currentVal)}" />

                <!-- Palette Swatches -->
                <div class="wf-wp-palette">
                    <span class="wf-wp-palette-label">Presets:</span>
                    <button type="button" class="wf-wp-swatch" data-val="#0b141a" title="WhatsApp Dark" style="background:#0b141a"></button>
                    <button type="button" class="wf-wp-swatch" data-val="#0f172a" title="Dark Slate" style="background:#0f172a"></button>
                    <button type="button" class="wf-wp-swatch" data-val="#1e1b4b" title="Midnight Indigo" style="background:#1e1b4b"></button>
                    <button type="button" class="wf-wp-swatch" data-val="#064e3b" title="Deep Forest" style="background:#064e3b"></button>
                    <button type="button" class="wf-wp-swatch" data-val="#3b0764" title="Dark Plum" style="background:#3b0764"></button>
                    <button type="button" class="wf-wp-swatch" data-val="#18181b" title="Charcoal" style="background:#18181b"></button>
                </div>
            </div>
            <div class="wf-wp-actions">
                ${currentVal ? `<button type="button" class="wf-wp-btn-remove">Remove</button>` : ""}
                <button type="button" class="wf-wp-btn-cancel">Cancel</button>
                <button type="button" class="wf-wp-btn-save">Apply Wallpaper</button>
            </div>
        </div>
    `;

    openDialog(backdrop, "Chat wallpaper", () => {
        if (activeWallpaperModal === backdrop) activeWallpaperModal = null;
    });
    activeWallpaperModal = backdrop;

    const preview = backdrop.querySelector<HTMLElement>("#wf-wp-preview");
    const input = backdrop.querySelector<HTMLInputElement>("#wf-wp-input");
    const fileInput = backdrop.querySelector<HTMLInputElement>("#wf-wp-file-input");
    const dropzone = backdrop.querySelector<HTMLElement>("#wf-wp-dropzone");

    const updatePreview = (val: string) => {
        if (!preview) return;
        if (/^(?:https?:\/\/|data:image\/)/i.test(val)) {
            const escaped = val.replace(/["\\)]/g, m => `\\${m}`);
            preview.style.backgroundImage = `linear-gradient(rgba(0,0,0,0.25), rgba(0,0,0,0.25)), url("${escaped}")`;
            preview.style.backgroundColor = "transparent";
        } else if (val) {
            preview.style.backgroundImage = "none";
            preview.style.backgroundColor = val;
        } else {
            preview.style.backgroundImage = "none";
            preview.style.backgroundColor = "var(--background-default, #111b21)";
        }
    };

    updatePreview(currentVal);

    input?.addEventListener("input", () => {
        currentVal = input.value.trim();
        updatePreview(currentVal);
    });

    dropzone?.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            fileInput?.click();
        }
    });
    fileInput?.addEventListener("change", () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        compressImageFile(file, dataUrl => {
            currentVal = dataUrl;
            if (input) input.value = "(Local Image Loaded)";
            updatePreview(dataUrl);
        });
    });

    dropzone?.addEventListener("dragover", e => {
        e.preventDefault();
        dropzone.classList.add("dragover");
    });
    dropzone?.addEventListener("dragleave", () => {
        dropzone.classList.remove("dragover");
    });
    dropzone?.addEventListener("drop", e => {
        e.preventDefault();
        dropzone.classList.remove("dragover");
        const file = e.dataTransfer?.files?.[0];
        if (!file?.type.startsWith("image/")) return;
        compressImageFile(file, dataUrl => {
            currentVal = dataUrl;
            if (input) input.value = "(Local Image Loaded)";
            updatePreview(dataUrl);
        });
    });

    backdrop.querySelectorAll<HTMLButtonElement>(".wf-wp-swatch").forEach(swatch => {
        swatch.addEventListener("click", () => {
            const val = swatch.dataset.val || "";
            currentVal = val;
            if (input) input.value = val;
            updatePreview(val);
        });
    });

    const close = () => {
        closeDialog(backdrop);
        if (activeWallpaperModal === backdrop) activeWallpaperModal = null;
    };

    backdrop.addEventListener("click", e => {
        if (e.target === backdrop) close();
    });
    backdrop.querySelector(".wf-wp-close")?.addEventListener("click", close);
    backdrop.querySelector(".wf-wp-btn-cancel")?.addEventListener("click", close);

    backdrop.querySelector(".wf-wp-btn-remove")?.addEventListener("click", () => {
        saveWallpaper(jid, "");
        activeChatJid = "";
        close();
    });

    backdrop.querySelector(".wf-wp-btn-save")?.addEventListener("click", () => {
        if (!saveWallpaper(jid, currentVal)) {
            input?.setCustomValidity(
                "Use an uploaded image, an https/http image link, or a CSS hex/RGB color."
            );
            input?.reportValidity();
            return;
        }
        activeChatJid = "";
        close();
    });
}

function escapeHtml(str: string): string {
    return str.replace(
        /[&<>"']/g,
        c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c
    );
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-contact-wallpaper-row {
    width:100%; border:0; background:transparent; text-align:start; font:inherit;
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 12px 18px;
    cursor: pointer;
    transition: background-color 120ms ease;
}
.wf-contact-wallpaper-row:hover {
    background-color: var(--background-default-hover, rgba(255, 255, 255, 0.06));
}
.wf-contact-wallpaper-row .wf-row-icon {
    color: var(--text-secondary, #8696a0);
    display: flex;
    align-items: center;
}
.wf-contact-wallpaper-row .wf-row-content { display: flex; flex-direction: column; gap: 2px; }
.wf-contact-wallpaper-row .wf-row-title { font-size: 14px; color: var(--text-primary, #e9edef); font-weight: 500; }
.wf-contact-wallpaper-row .wf-row-subtitle { font-size: 12px; color: var(--text-muted, #667781); }

/* Minimalist Wallpaper Modal */
.wf-wp-backdrop {
    position: fixed;
    inset: 0;
    z-index: 10006;
    background: rgba(0, 0, 0, 0.72);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    backdrop-filter: blur(4px);
    animation: wf-wp-fade 150ms ease-out;
}
@keyframes wf-wp-fade {
    from { opacity: 0; }
    to { opacity: 1; }
}
.wf-wp-modal {
    width: 440px;
    max-width: 100%;
    background: #111b21;
    border: 1px solid #222e35;
    border-radius: 12px;
    box-shadow: 0 20px 48px rgba(0, 0, 0, 0.55);
    color: #e9edef;
    overflow: hidden;
    animation: wf-wp-in 180ms cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes wf-wp-in {
    from { opacity: 0; transform: scale(0.96); }
    to { opacity: 1; transform: scale(1); }
}
.wf-wp-header {
    height: 58px;
    padding: 0 20px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: #182229;
    border-bottom: 1px solid #222e35;
}
.wf-wp-header-text { display: flex; flex-direction: column; gap: 2px; }
.wf-wp-header-text h3 { margin: 0; font-size: 14.5px; font-weight: 600; color: #e9edef; }
.wf-wp-sub { font-size: 11.5px; color: #8696a0; }
.wf-wp-close {
    background: transparent;
    border: none;
    color: #8696a0;
    cursor: pointer;
    font-size: 16px;
    padding: 4px;
    border-radius: 4px;
    transition: color 120ms ease;
}
.wf-wp-close:hover { color: #e9edef; }

.wf-wp-body { padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; }

/* Live Preview Mock */
.wf-wp-preview-wrap {
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid #222e35;
}
.wf-wp-preview-box {
    height: 110px;
    background-color: #111b21;
    background-size: cover;
    background-position: center;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 8px;
    padding: 12px 14px;
    transition: background 160ms ease;
}
.wf-wp-mock-bubble {
    padding: 5px 10px;
    border-radius: 6px;
    font-size: 12px;
    line-height: 1.4;
    max-width: 80%;
    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
}
.wf-wp-mock-bubble.in {
    align-self: flex-start;
    background: #202c33;
    color: #e9edef;
}
.wf-wp-mock-bubble.out {
    align-self: flex-end;
    background: #005c4b;
    color: #e9edef;
}

/* Dropzone */
.wf-wp-dropzone {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 12px 16px;
    border: 1px dashed #2a3942;
    border-radius: 8px;
    background: #182229;
    cursor: pointer;
    transition: border-color 150ms ease, background-color 150ms ease;
}
.wf-wp-dropzone:hover, .wf-wp-dropzone.dragover {
    border-color: #00a884;
    background: rgba(0, 168, 132, 0.08);
}
.wf-wp-drop-icon {
    color: #00a884;
    display: flex;
    align-items: center;
    justify-content: center;
}
.wf-wp-drop-details { display: flex; flex-direction: column; gap: 2px; }
.wf-wp-drop-title { font-size: 13px; font-weight: 500; color: #e9edef; }
.wf-wp-drop-hint { font-size: 11px; color: #8696a0; }

.wf-wp-divider {
    display: flex;
    align-items: center;
    text-align: center;
    color: #667781;
    font-size: 11px;
}
.wf-wp-divider::before, .wf-wp-divider::after {
    content: '';
    flex: 1;
    border-bottom: 1px solid #222e35;
}
.wf-wp-divider span { padding: 0 8px; }

.wf-wp-input {
    height: 36px;
    padding: 0 12px;
    border-radius: 6px;
    border: 1px solid #222e35;
    background: #182229;
    color: #e9edef;
    font-size: 13px;
    outline: none;
    transition: border-color 120ms ease;
}
.wf-wp-input:focus { border-color: #00a884; }

.wf-wp-palette { display: flex; align-items: center; gap: 8px; }
.wf-wp-palette-label { font-size: 11.5px; color: #8696a0; }
.wf-wp-swatch {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    border: 1px solid rgba(255, 255, 255, 0.2);
    cursor: pointer;
    transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1), border-color 120ms ease;
}
.wf-wp-swatch:hover { transform: scale(1.15); border-color: #00a884; }
.wf-wp-swatch:active { transform: scale(0.95); }

.wf-wp-actions {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 8px;
    padding: 12px 20px;
    background: #182229;
    border-top: 1px solid #222e35;
}
.wf-wp-btn-cancel, .wf-wp-btn-remove {
    height: 34px;
    padding: 0 14px;
    border-radius: 6px;
    border: 1px solid #222e35;
    background: transparent;
    color: #e9edef;
    font-size: 12.5px;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 120ms ease;
}
.wf-wp-btn-cancel:hover { background: rgba(255, 255, 255, 0.06); }
.wf-wp-btn-remove {
    color: #ea4335;
    border-color: rgba(234, 67, 53, 0.3);
    margin-right: auto;
}
.wf-wp-btn-remove:hover { background: rgba(234, 67, 53, 0.1); }
.wf-wp-btn-save {
    height: 34px;
    padding: 0 16px;
    border-radius: 6px;
    border: none;
    background: #00a884;
    color: #111b21;
    font-weight: 600;
    font-size: 12.5px;
    cursor: pointer;
    transition: transform 100ms ease, opacity 120ms ease;
}
.wf-wp-btn-save:hover { opacity: 0.94; }
.wf-wp-btn-save:active { transform: scale(0.97); }

`);
}

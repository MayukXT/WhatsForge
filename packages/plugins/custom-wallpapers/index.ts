import { definePlugin, type PluginContext } from "@whatsforge/core";
import { jidOf, safeJid, safeWallpaperValue } from "../shared/safety";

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
            const dim = Math.min(80, Math.max(0, Number(ctx.settings.defaultDim) || 20));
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
        activeWallpaperModal?.remove();
        activeWallpaperModal = null;
    });
}

function hookContactInfoDrawer(ctx: PluginContext): void {
    const scan = () => {
        const contactDrawer = document.querySelector(
            "#app [role='region']:has(header span[dir='auto']), div[data-testid='contact-info-drawer'], div[data-testid='chat-info-drawer']"
        );
        if (!contactDrawer || contactDrawer.querySelector(".wf-contact-wallpaper-row")) return;

        // Locate Chat Settings or Actions section inside drawer
        const container = contactDrawer.querySelector("div[role='list'], div:has(> div[role='button'])");
        if (!container) return;

        const row = document.createElement("div");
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
            openWallpaperPickerModal(activeChatJid);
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

function openWallpaperPickerModal(jid: string): void {
    if (!jid) return;
    activeWallpaperModal?.remove();
    const current = getWallpapers()[jid] || "";

    const backdrop = document.createElement("div");
    backdrop.className = "wf-wp-backdrop";

    backdrop.innerHTML = `
        <div class="wf-wp-modal">
            <div class="wf-wp-header">
                <h3>Set Custom Chat Wallpaper</h3>
                <button type="button" class="wf-wp-close">✕</button>
            </div>
            <div class="wf-wp-body">
                <label for="wf-wp-input">Image URL or Color (Hex / RGB):</label>
                <input id="wf-wp-input" class="wf-wp-input" placeholder="https://example.com/wallpaper.jpg or #1a237e" value="${escapeHtml(current)}" />
                <div class="wf-wp-presets">
                    <span>Quick presets:</span>
                    <button type="button" class="wf-wp-chip" data-val="#0f172a">Dark Slate</button>
                    <button type="button" class="wf-wp-chip" data-val="#1e1b4b">Midnight Blue</button>
                    <button type="button" class="wf-wp-chip" data-val="#14532d">Forest Green</button>
                    <button type="button" class="wf-wp-chip" data-val="#4a044e">Deep Purple</button>
                </div>
            </div>
            <div class="wf-wp-actions">
                ${current ? `<button type="button" class="wf-wp-btn-remove">Remove</button>` : ""}
                <button type="button" class="wf-wp-btn-cancel">Cancel</button>
                <button type="button" class="wf-wp-btn-save">Apply Wallpaper</button>
            </div>
        </div>
    `;

    document.body.appendChild(backdrop);
    activeWallpaperModal = backdrop;

    const input = backdrop.querySelector<HTMLInputElement>("#wf-wp-input");

    backdrop.querySelectorAll<HTMLButtonElement>(".wf-wp-chip").forEach(chip => {
        chip.addEventListener("click", () => {
            if (input) input.value = chip.dataset.val || "";
        });
    });

    const close = () => {
        backdrop.remove();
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
        const val = input?.value.trim() || "";
        if (!saveWallpaper(jid, val)) {
            input?.setCustomValidity(
                "Use an https/http image URL, a small data image, or a CSS hex/RGB color."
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

/* Modal */
.wf-wp-backdrop {
    position: fixed;
    inset: 0;
    z-index: 10006;
    background: rgba(0, 0, 0, 0.65);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
}
.wf-wp-modal {
    width: 440px;
    max-width: 100%;
    background: var(--background-default, #111b21);
    border: 1px solid var(--border-subtle, #222e35);
    border-radius: 12px;
    box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45);
    color: var(--text-primary, #e9edef);
    overflow: hidden;
    animation: wf-wp-in 180ms cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes wf-wp-in {
    from { opacity: 0; transform: scale(0.95); }
    to { opacity: 1; transform: scale(1); }
}
.wf-wp-header {
    height: 54px;
    padding: 0 18px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--panel-header-background, #202c33);
    border-bottom: 1px solid var(--border-subtle, #222e35);
}
.wf-wp-header h3 { margin: 0; font-size: 14.5px; font-weight: 600; }
.wf-wp-close { background: transparent; border: none; color: var(--text-secondary, #8696a0); cursor: pointer; font-size: 16px; }
.wf-wp-body { padding: 18px; display: flex; flex-direction: column; gap: 10px; }
.wf-wp-body label { font-size: 12.5px; color: var(--text-secondary, #8696a0); }
.wf-wp-input {
    height: 38px;
    padding: 0 12px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle, #222e35);
    background: var(--input-background, #2a3942);
    color: var(--text-primary, #e9edef);
    font-size: 13.5px;
    outline: none;
}
.wf-wp-presets { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 4px; }
.wf-wp-presets span { font-size: 11px; color: var(--text-muted, #667781); }
.wf-wp-chip {
    padding: 3px 8px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle, #222e35);
    background: var(--input-background, #2a3942);
    color: var(--text-secondary, #8696a0);
    font-size: 11px;
    cursor: pointer;
}
.wf-wp-chip:hover { color: var(--primary, #00a884); border-color: var(--primary, #00a884); }
.wf-wp-actions { display: flex; justify-content: flex-end; gap: 8px; padding: 14px 18px; background: var(--panel-header-background, #202c33); border-top: 1px solid var(--border-subtle, #222e35); }
.wf-wp-btn-cancel, .wf-wp-btn-remove {
    height: 34px; padding: 0 14px; border-radius: 6px; border: 1px solid var(--border-subtle, #222e35); background: transparent; color: var(--text-primary, #e9edef); font-size: 12.5px; cursor: pointer;
}
.wf-wp-btn-remove { color: var(--wds-cool-gray-negative, #ea4335); border-color: var(--wds-cool-gray-negative, #ea4335); margin-right: auto; }
.wf-wp-btn-save {
    height: 34px; padding: 0 16px; border-radius: 6px; border: none; background: var(--primary, #00a884); color: #111b21; font-weight: 600; font-size: 12.5px; cursor: pointer;
}
`);
}

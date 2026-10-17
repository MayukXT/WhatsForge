import { definePlugin, type PluginContext } from "@whatsforge/core";
import { isMessageBubble, jidOf, safeJid, senderJid } from "../shared/safety";
import {
    findInfoSurface,
    isVisibleElement,
    reactTargetJid,
    targetJidFromInfoSurface
} from "../shared/surfaces";

/**
 * IgnoreThem (Discord-style User Ignore).
 *
 * Mutes and collapses messages from specific users in group chats and direct messages.
 * Works like Discord's ignore feature: instead of reading their messages, it shows a
 * clean collapsible placeholder: "1 ignored message (Click to reveal)".
 *
 * Easily toggle ignore status from the Contact Info drawer or context menu.
 */
export default definePlugin({
    id: "ignore-them",
    name: "IgnoreThem (Discord-style ignore)",
    description: "Collapse messages from specific users into a clean 'Show ignored message' container.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "privacy",
    tags: ["ignore", "block", "collapse", "quiet", "filter", "hide messages"],
    searchTerms: [
        "ignore",
        "ignore user",
        "hide messages",
        "block user",
        "discord ignore",
        "collapse messages"
    ],
    permissions: ["ui", "chats:read", "messages:read"],
    compatibility: ctx => {
        const messages = ctx.alias("messages");
        // Message modules are lazy in the desktop client. Let the DOM scan
        // retry while the module is absent; only a resolved, incompatible
        // export should be reported as unsupported.
        return !messages || messages.MsgCollection ? true : "WhatsApp's message collection is unavailable";
    },

    settings: {
        collapseInGroups: {
            type: "boolean",
            label: "Collapse ignored messages in groups",
            default: true
        },
        allowPeek: {
            type: "boolean",
            label: "Allow 1-click message reveal",
            hint: "Clicking the ignored bar expands the hidden message.",
            default: true
        }
    },

    start(ctx) {
        hookIgnoredMessages(ctx);
        hookContactInfoIgnoreToggle(ctx);
        hookContextMenuIgnoreToggle(ctx);
        injectStyles(ctx);
    },

    settingsChanged() {
        refreshIgnoredMessages?.();
    }
});

const IGNORED_STORAGE_KEY = "whatsforge.ignored_users";
const EYE_OFF_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M12 7c2.76 0 5 2.24 5 5 0 .65-.13 1.26-.36 1.83l2.92 2.92c1.51-1.26 2.7-2.89 3.44-4.75-1.73-4.39-6-7.5-11-7.5-1.4 0-2.74.25-3.98.7l2.16 2.16C10.74 7.13 11.35 7 12 7ZM2 4.27l2.28 2.28.46.46C3.08 8.3 1.78 10.02 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l.42.42L19.73 22 21 20.73 3.27 3 2 4.27ZM7.53 9.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2Zm4.31-.78 3.15 3.15.02-.16c0-1.66-1.34-3-3-3l-.17.01Z"/></svg>`;

function getIgnoredUsers(): string[] {
    try {
        const value = JSON.parse(localStorage.getItem(IGNORED_STORAGE_KEY) || "[]");
        return Array.isArray(value)
            ? value
                  .filter((jid): jid is string => typeof jid === "string" && Boolean(safeJid(jid)))
                  .slice(0, 500)
            : [];
    } catch {
        return [];
    }
}

function toggleIgnoreUser(jid: string): boolean {
    if (!safeJid(jid)) return false;
    const list = getIgnoredUsers();
    const idx = list.indexOf(jid);
    let nowIgnored = false;
    if (idx >= 0) {
        list.splice(idx, 1);
    } else {
        list.push(jid);
        nowIgnored = true;
    }
    try {
        localStorage.setItem(IGNORED_STORAGE_KEY, JSON.stringify(list.slice(0, 500)));
    } catch {
        return idx >= 0;
    }
    return nowIgnored;
}

function isUserIgnored(jid: string): boolean {
    if (!jid) return false;
    return getIgnoredUsers().includes(jid);
}

let refreshIgnoredMessages: (() => void) | undefined;

function hookIgnoredMessages(ctx: PluginContext): void {
    let groups = new WeakMap<HTMLElement, HTMLElement[]>();
    const restoreBubble = (bubble: HTMLElement) => {
        bubble.classList.remove("wf-bubble-ignored", "wf-revealed", "wf-ignored-follow");
        bubble.querySelector(".wf-ignored-bar")?.remove();
        delete bubble.dataset.wfIgnoredHandled;
        delete bubble.dataset.wfIgnoredGroup;
    };

    const addRevealButton = (bar: HTMLElement, bubble: HTMLElement) => {
        if (bar.querySelector(".wf-ignored-reveal-btn")) return;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "wf-ignored-reveal-btn";
        button.setAttribute("aria-expanded", String(bubble.classList.contains("wf-revealed")));
        button.textContent = bubble.classList.contains("wf-revealed") ? "Hide" : "Show";
        button.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            if (ctx.settings.allowPeek !== true || !bubble.isConnected) return;
            const reveal = !bubble.classList.contains("wf-revealed");
            for (const member of groups.get(bubble) ?? [bubble]) {
                if (member.isConnected && member.dataset.wfIgnoredHandled)
                    member.classList.toggle("wf-revealed", reveal);
            }
            button.setAttribute("aria-expanded", String(bubble.classList.contains("wf-revealed")));
            button.textContent = bubble.classList.contains("wf-revealed") ? "Hide" : "Show";
        });
        bar.append(button);
    };

    const scan = () => {
        const main = document.querySelector("#main");
        if (!main) return;

        const bubbles = main.querySelectorAll<HTMLElement>("div[data-id]");
        const ignored = getIgnoredUsers();
        const chats = ctx.alias("chats");
        const current = (
            (chats as Record<string, unknown> | undefined)?.ChatCollection as
                | { getActive?: () => Record<string, unknown> }
                | undefined
        )?.getActive?.();
        const currentJid = jidOf(current?.id) || jidOf(current);
        const isGroup = current?.isGroup === true || currentJid.endsWith("@g.us");
        const messages = ctx.alias("messages") as
            | { MsgCollection?: { get?: (id: string) => Record<string, unknown> | undefined } }
            | undefined;

        for (const bubble of bubbles) {
            if (!isMessageBubble(bubble)) continue;
            const dataId = bubble.getAttribute("data-id") || "";
            const model = messages?.MsgCollection?.get?.(dataId);
            // Never infer a sender by substring matching a DOM id. A DOM id can
            // contain a remote chat JID and would hide the wrong person's post.
            const matchedJid = ignored.find(jid => senderJid(model) === jid);
            if (!matchedJid || (isGroup && ctx.settings.collapseInGroups !== true)) {
                if (bubble.dataset.wfIgnoredHandled) restoreBubble(bubble);
                continue;
            }

            const identity = JSON.stringify([dataId, matchedJid]);
            if (bubble.dataset.wfIgnoredHandled !== identity) restoreBubble(bubble);
            if (ctx.settings.allowPeek !== true) bubble.classList.remove("wf-revealed");
            const existingBar = bubble.querySelector<HTMLElement>(":scope > .wf-ignored-bar");
            if (existingBar) {
                if (ctx.settings.allowPeek === true) addRevealButton(existingBar, bubble);
                else existingBar.querySelector(".wf-ignored-reveal-btn")?.remove();
                continue;
            }

            // Leave React-owned children in place; conceal the complete content region.
            bubble.classList.add("wf-bubble-ignored");
            const bar = document.createElement("div");
            bar.className = "wf-ignored-bar";
            const label = document.createElement("span");
            label.textContent = "1 ignored message";
            bar.append(label);
            if (ctx.settings.allowPeek === true) addRevealButton(bar, bubble);
            bubble.prepend(bar);
            bubble.dataset.wfIgnoredHandled = identity;
        }
        groups = new WeakMap();
        let run: HTMLElement[] = [];
        const finish = () => {
            const first = run[0];
            if (!first) return;
            const signature = run.map(row => row.dataset.id).join("|");
            if (first.dataset.wfIgnoredGroup && first.dataset.wfIgnoredGroup !== signature) {
                for (const row of run) row.classList.remove("wf-revealed");
            }
            first.dataset.wfIgnoredGroup = signature;
            groups.set(first, run);
            const label = first.querySelector(".wf-ignored-bar > span");
            const text = `${run.length} ignored ${run.length === 1 ? "message" : "messages"}`;
            if (label && label.textContent !== text) label.textContent = text;
            run.forEach((row, index) => {
                row.classList.toggle("wf-ignored-follow", index > 0);
            });
            const button = first.querySelector(".wf-ignored-reveal-btn");
            const revealed = first.classList.contains("wf-revealed");
            if (button) {
                button.setAttribute("aria-expanded", String(revealed));
                if (button.textContent !== (revealed ? "Hide" : "Show"))
                    button.textContent = revealed ? "Hide" : "Show";
            }
            run = [];
        };
        for (const bubble of bubbles) {
            if (!isMessageBubble(bubble)) continue;
            if (bubble.classList.contains("wf-bubble-ignored")) run.push(bubble);
            else finish();
        }
        finish();
    };

    refreshIgnoredMessages = scan;
    ctx.interval(scan, 800);
    ctx.style(
        `.wf-ignored-follow:not(.wf-revealed) { display:none !important; } .wf-ignored-follow > .wf-ignored-bar { display:none !important; }`
    );

    ctx.dispose(() => {
        if (refreshIgnoredMessages === scan) refreshIgnoredMessages = undefined;
        document.querySelectorAll(".wf-bubble-ignored").forEach(b => {
            restoreBubble(b as HTMLElement);
        });
    });
}

function hookContactInfoIgnoreToggle(ctx: PluginContext): void {
    const scan = () => {
        const contactDrawer = findInfoSurface();
        if (!contactDrawer) {
            document.querySelectorAll(".wf-contact-ignore-row").forEach(row => {
                row.remove();
            });
            return;
        }

        const jid = infoTargetJid(ctx, contactDrawer);
        const existing = contactDrawer.querySelector<HTMLElement>(
            ".wf-rail-ignore-btn, .wf-contact-ignore-row"
        );
        if (!jid) {
            existing?.remove();
            return;
        }

        if (existing?.dataset.wfJid === jid) {
            updateRailIgnoreButton(existing, jid);
            return;
        }
        existing?.remove();

        const container = findInfoRailContainer(contactDrawer);
        if (!container) return;

        const button = createRailIgnoreButton(jid);
        button.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            toggleIgnoreUser(jid);
            updateRailIgnoreButton(button, jid);
        });
        button.addEventListener("keydown", event => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            toggleIgnoreUser(jid);
            updateRailIgnoreButton(button, jid);
        });

        container.append(button);
    };

    ctx.interval(scan, 1000);

    ctx.dispose(() => {
        for (const r of document.querySelectorAll(".wf-rail-ignore-btn, .wf-contact-ignore-row")) {
            r.remove();
        }
    });
}

function activeChat(ctx: PluginContext): Record<string, unknown> | undefined {
    const chats = ctx.alias("chats");
    const collection = (chats as Record<string, unknown> | undefined)?.ChatCollection;
    return (collection as { getActive?: () => Record<string, unknown> } | undefined)?.getActive?.();
}

/** Never fall back to a group JID: ignore is a person-level feature. */
function infoTargetJid(ctx: PluginContext, surface: HTMLElement): string {
    const surfaceTarget = targetJidFromInfoSurface(surface);
    if (surfaceTarget) return surfaceTarget;

    const current = activeChat(ctx);
    const currentJid = jidOf(current?.id) || jidOf(current);
    const isGroup = current?.isGroup === true || currentJid.endsWith("@g.us");
    return isGroup ? "" : currentJid;
}

function isNativeAction(element: Element): boolean {
    return element.matches("button, [role='button']");
}

/** Finds the horizontal action button rail in Contact Info (Message, Voice, Video, Search). */
function findInfoRailContainer(surface: HTMLElement): HTMLElement | undefined {
    // 1. Primary: Look for horizontal action strip with buttons
    const candidates = [...surface.querySelectorAll<HTMLElement>("div, section")].filter(element => {
        if (!isVisibleElement(element)) return false;
        // The rail has multiple action buttons arranged side-by-side
        const buttons = [...element.children].filter(isNativeAction);
        if (buttons.length < 2 || buttons.length > 6) return false;
        const rects = buttons.map(b => b.getBoundingClientRect());
        const first = rects[0];
        const second = rects[1];
        // Verify horizontal arrangement
        if (first && second && Math.abs(first.top - second.top) > 18) return false;
        return true;
    });

    if (candidates.length > 0) {
        // Pick container closest to header/hero
        candidates.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
        return candidates[0];
    }

    // 2. Backward compatibility fallback: look for header / hero section
    const header = surface.querySelector<HTMLElement>("header, [data-testid*='header']");
    if (header && isVisibleElement(header)) return header;

    return undefined;
}

function createRailIgnoreButton(jid: string): HTMLElement {
    const btn = document.createElement("div");
    btn.className = "wf-rail-ignore-btn";
    btn.dataset.wfJid = jid;
    btn.setAttribute("role", "button");
    btn.tabIndex = 0;

    const iconWrap = document.createElement("div");
    iconWrap.className = "wf-rail-icon-wrap";
    iconWrap.innerHTML = EYE_OFF_SVG;

    const label = document.createElement("span");
    label.className = "wf-rail-label";

    btn.append(iconWrap, label);
    updateRailIgnoreButton(btn, jid);
    return btn;
}

function updateRailIgnoreButton(btn: HTMLElement, jid: string): void {
    const ignored = isUserIgnored(jid);
    btn.classList.toggle("is-ignored", ignored);
    const label = btn.querySelector<HTMLElement>(".wf-rail-label");
    if (label) label.textContent = ignored ? "Unignore" : "Ignore";
    btn.setAttribute("aria-label", ignored ? "Unignore user" : "Ignore user");
    btn.title = ignored ? "Unignore this user" : "Ignore user (collapse their messages)";
}

interface IgnoreContextTarget {
    jid: string;
    anchor: HTMLElement;
    messageId?: string;
}

function contextTargetFromEvent(ctx: PluginContext, event: MouseEvent): IgnoreContextTarget | undefined {
    const path = (typeof event.composedPath === "function" ? event.composedPath() : [event.target]).filter(
        (value): value is Element => value instanceof Element
    );
    const messages = ctx.alias("messages") as
        | { MsgCollection?: { get?: (id: string) => Record<string, unknown> | undefined } }
        | undefined;

    for (const element of path) {
        const bubble = element.closest<HTMLElement>("div[data-id]");
        if (!isMessageBubble(bubble)) continue;
        const dataId = bubble.getAttribute("data-id") || "";
        const model = messages?.MsgCollection?.get?.(dataId);
        let jid = senderJid(model);
        if (!jid && dataId) {
            // Fallback for group messages: data-id format is [fromMe]_[remote]_[id]_[participant]
            const parts = dataId.split("_");
            const partJid = parts[3];
            if (parts.length >= 4 && partJid) {
                jid = safeJid(partJid) ?? "";
            }
        }
        if (jid) return { jid, anchor: bubble, messageId: dataId };
    }

    // A few desktop releases put the avatar component outside the message
    // bubble. React props are a guarded fallback for those builds.
    for (const element of path) {
        if (
            element.tagName !== "IMG" &&
            !element.matches("[data-testid*='avatar' i], [aria-label*='profile picture' i]")
        )
            continue;
        const jid = reactTargetJid(element);
        const anchor = element.closest<HTMLElement>("div[data-id]") || (element as HTMLElement);
        if (jid && anchor instanceof HTMLElement) return { jid, anchor };
    }
    return undefined;
}

function hookContextMenuIgnoreToggle(ctx: PluginContext): void {
    let pending: IgnoreContextTarget | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let customMenu: HTMLElement | undefined;
    let mountedMenu: HTMLElement | undefined;
    let fallbackPoll: ReturnType<typeof setInterval> | undefined;

    const closeCustom = () => {
        customMenu?.remove();
        customMenu = undefined;
    };

    const closeAll = () => {
        closeCustom();
        document.querySelectorAll(".wf-ignore-menu-item").forEach(item => {
            item.remove();
        });
        pending = undefined;
        mountedMenu = undefined;
        if (fallbackPoll !== undefined) clearInterval(fallbackPoll);
        fallbackPoll = undefined;
        if (fallbackTimer !== undefined) {
            clearTimeout(fallbackTimer);
            fallbackTimer = undefined;
        }
    };

    const nativeMenu = (): HTMLElement | undefined => {
        const candidates = [
            ...document.querySelectorAll<HTMLElement>(
                "[role='menu'], [data-testid*='context-menu'], [data-testid*='contextmenu'], ul[tabindex='-1'], div[data-animate-dropdown-item='true']"
            )
        ]
            .map(el => (el.matches("[data-animate-dropdown-item='true']") ? el.parentElement || el : el))
            .filter(menu => !menu.classList.contains("wf-ignore-context-menu") && isVisibleElement(menu));

        candidates.sort(
            (left, right) => right.getBoundingClientRect().width - left.getBoundingClientRect().width
        );
        return candidates[0];
    };

    const mountNative = (): boolean => {
        if (!pending) return false;
        if (
            !pending.anchor.isConnected ||
            (pending.messageId && pending.anchor.getAttribute("data-id") !== pending.messageId) ||
            (mountedMenu && !mountedMenu.isConnected)
        ) {
            closeAll();
            return false;
        }
        const menu = nativeMenu();
        if (!menu) return false;
        closeCustom();
        mountedMenu = menu;
        const existing = menu.querySelector<HTMLElement>(".wf-ignore-menu-item");
        if (existing?.dataset.wfJid === pending.jid) {
            updateIgnoreMenuItem(existing, pending.jid);
            return true;
        }
        existing?.remove();

        const item = createIgnoreMenuItem(pending.jid, closeAll);
        menu.append(item);
        return true;
    };

    const showFallback = (x: number, y: number) => {
        if (!pending || nativeMenu()) return;
        closeCustom();

        const menu = document.createElement("div");
        menu.className = "wf-ignore-context-menu";
        menu.setAttribute("role", "menu");
        menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - 236))}px`;
        menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - 60))}px`;
        menu.append(createIgnoreMenuItem(pending.jid, closeAll));
        document.body.append(menu);
        customMenu = menu;
    };

    ctx.listen(document, "contextmenu", event => {
        const mouse = event as MouseEvent;
        const target = contextTargetFromEvent(ctx, mouse);
        if (!target) {
            closeAll();
            return;
        }
        closeAll();
        pending = target;
        if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
        // Attempt immediate mount in case menu opens synchronously
        if (!mountNative()) {
            // Poll quickly over 250ms for native dropdown animation
            let attempts = 0;
            fallbackPoll = setInterval(() => {
                attempts++;
                if (mountNative() || attempts > 10) {
                    clearInterval(fallbackPoll);
                    fallbackPoll = undefined;
                    if (!nativeMenu() && pending) showFallback(mouse.clientX, mouse.clientY);
                }
            }, 25);
            fallbackTimer = setTimeout(() => {
                clearInterval(fallbackPoll);
                fallbackPoll = undefined;
                fallbackTimer = undefined;
            }, 260);
        }
    });

    ctx.listen(
        document,
        "pointerdown",
        event => {
            if (
                pending &&
                !customMenu?.contains(event.target as Node) &&
                !mountedMenu?.contains(event.target as Node)
            )
                closeAll();
        },
        { capture: true }
    );
    ctx.listen(document, "keydown", event => {
        if ((event as KeyboardEvent).key === "Escape") closeAll();
    });
    ctx.listen(window, "blur", closeAll);

    const scanMenus = () => {
        if (pending) mountNative();
    };
    ctx.observe(document.body || document.documentElement, { childList: true, subtree: true }, records => {
        if (
            records.every(record =>
                (record.target instanceof Element ? record.target : record.target.parentElement)?.closest(
                    ".wf-ignore-menu-item, .wf-ignore-context-menu"
                )
            )
        )
            return;
        scanMenus();
    });

    ctx.dispose(() => {
        closeAll();
        document.querySelectorAll(".wf-ignore-menu-item, .wf-ignore-context-menu").forEach(item => {
            item.remove();
        });
    });
}

function createIgnoreMenuItem(jid: string, close: () => void): HTMLElement {
    const item = document.createElement("div");
    item.className = "wf-ignore-menu-item";
    item.dataset.wfJid = jid;
    item.setAttribute("role", "menuitem");
    item.tabIndex = 0;
    const icon = document.createElement("span");
    icon.className = "wf-ignore-menu-icon";
    icon.innerHTML = EYE_OFF_SVG;
    const label = document.createElement("span");
    label.className = "wf-ignore-menu-label";
    item.append(icon, label);
    updateIgnoreMenuItem(item, jid);
    item.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        toggleIgnoreUser(jid);
        close();
    });
    item.addEventListener("keydown", event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        item.click();
    });
    return item;
}

function updateIgnoreMenuItem(item: HTMLElement, jid: string): void {
    const ignored = isUserIgnored(jid);
    const label = item.querySelector<HTMLElement>(".wf-ignore-menu-label");
    const text = ignored ? "Unignore user" : "Ignore user";
    if (label && label.textContent !== text) label.textContent = text;
    item.setAttribute("aria-label", ignored ? "Unignore user" : "Ignore user");
    item.title = ignored ? "Unignore this user" : "Collapse messages from this user";
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-bubble-ignored:not(.wf-revealed) > :not(.wf-ignored-bar) {
    display: none !important;
}

.wf-ignored-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px;
    background: var(--input-background, #2a3942);
    border-radius: 6px;
    color: var(--text-muted, #667781);
    font-size: 12px;
    margin: 2px 0;
}
.wf-ignored-reveal-btn {
    background: transparent;
    border: none;
    color: var(--primary, #00a884);
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: 4px;
}
.wf-ignored-reveal-btn:hover {
    background: color-mix(in srgb, var(--primary, #00a884) 15%, transparent);
}

/* Horizontal Action Rail Ignore Button (Matches Message, Voice, Video, Search) */
.wf-rail-ignore-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    background: transparent;
    border: none;
    padding: 0;
    min-width: 56px;
    user-select: none;
    transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1);
}
.wf-rail-ignore-btn:active { transform: scale(0.95); }
.wf-rail-icon-wrap {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--background-default-hover, rgba(255, 255, 255, 0.08));
    color: var(--text-secondary, #8696a0);
    border: 1px solid var(--border-subtle, rgba(255, 255, 255, 0.08));
    transition: background-color 120ms ease, color 120ms ease;
}
.wf-rail-ignore-btn:hover .wf-rail-icon-wrap {
    background: var(--background-default-hover, rgba(255, 255, 255, 0.14));
    color: var(--primary, #00a884);
}
.wf-rail-ignore-btn.is-ignored .wf-rail-icon-wrap {
    background: color-mix(in srgb, var(--wds-cool-gray-negative, #ea4335) 18%, transparent);
    color: var(--wds-cool-gray-negative, #ea4335);
    border-color: color-mix(in srgb, var(--wds-cool-gray-negative, #ea4335) 30%, transparent);
}
.wf-rail-label {
    font-size: 12px;
    margin-top: 6px;
    color: var(--text-secondary, #8696a0);
    font-weight: 500;
}
.wf-rail-ignore-btn.is-ignored .wf-rail-label {
    color: var(--wds-cool-gray-negative, #ea4335);
}


/* Native WhatsApp context menus and the bounded fallback use the same action
   so the feature remains available when a release changes its menu portal. */
.wf-ignore-menu-item {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 42px;
    padding: 8px 16px;
    color: var(--text-primary, #e9edef);
    cursor: pointer;
    user-select: none;
}
.wf-ignore-menu-item:hover,
.wf-ignore-menu-item:focus-visible {
    background: var(--background-default-hover, rgba(255, 255, 255, 0.08));
    outline: none;
}
.wf-ignore-menu-icon { display: inline-flex; color: var(--wds-cool-gray-negative, #ea4335); }
.wf-ignore-menu-label { white-space: nowrap; font-size: 14px; }
.wf-ignore-context-menu {
    position: fixed;
    z-index: 1000;
    min-width: 220px;
    overflow: hidden;
    padding: 4px 0;
    border: 1px solid var(--border-default, rgba(255, 255, 255, 0.16));
    border-radius: 8px;
    background: var(--menu-background, #233138);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);
}
.wf-ignore-context-menu .wf-ignore-menu-item {
    width: 100%;
    border: 0;
    background: transparent;
}
`);
}

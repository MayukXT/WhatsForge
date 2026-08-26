import { definePlugin, type PluginContext } from "@whatsforge/core";
import { isMessageBubble, jidOf, safeJid, senderJid } from "../shared/safety";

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
    compatibility: ctx =>
        ctx.alias("messages")?.MsgCollection ? true : "WhatsApp's message collection is unavailable",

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
        injectStyles(ctx);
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

function hookIgnoredMessages(ctx: PluginContext): void {
    const restoreBubble = (bubble: HTMLElement) => {
        bubble.classList.remove("wf-bubble-ignored", "wf-revealed");
        bubble.querySelector(".wf-ignored-bar")?.remove();
        delete bubble.dataset.wfIgnoredHandled;
    };

    const addRevealButton = (bar: HTMLElement, bubble: HTMLElement) => {
        if (bar.querySelector(".wf-ignored-reveal-btn")) return;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "wf-ignored-reveal-btn";
        button.textContent = bubble.classList.contains("wf-revealed") ? "Hide" : "Show";
        button.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            bubble.classList.toggle("wf-revealed");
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

            const existingBar = bubble.querySelector<HTMLElement>(".wf-ignored-bar");
            if (existingBar) {
                if (ctx.settings.allowPeek === true) addRevealButton(existingBar, bubble);
                else existingBar.querySelector(".wf-ignored-reveal-btn")?.remove();
                continue;
            }

            // Wrap contents in collapsed container
            const inner = bubble.querySelector("div[role='row'] > div, span.selectable-text")?.parentElement;
            if (!inner) continue;

            bubble.classList.add("wf-bubble-ignored");

            const bar = document.createElement("div");
            bar.className = "wf-ignored-bar";
            bar.innerHTML = `
                <span>Hidden message from ignored user</span>
            `;
            if (ctx.settings.allowPeek === true) addRevealButton(bar, bubble);

            inner.prepend(bar);
            bubble.dataset.wfIgnoredHandled = "true";
        }
    };

    ctx.interval(scan, 800);

    ctx.dispose(() => {
        document.querySelectorAll(".wf-bubble-ignored").forEach(b => {
            restoreBubble(b as HTMLElement);
        });
    });
}

function hookContactInfoIgnoreToggle(ctx: PluginContext): void {
    const scan = () => {
        const contactDrawer = document.querySelector(
            "#app [role='region']:has(header span[dir='auto']), div[data-testid='contact-info-drawer']"
        );
        if (!contactDrawer) return;

        const chats = ctx.alias("chats");
        const activeChat = (chats as Record<string, unknown> | undefined)?.ChatCollection;
        const current = (
            activeChat as { getActive?: () => Record<string, unknown> } | undefined
        )?.getActive?.();
        const jid = jidOf(current?.id) || jidOf(current);
        if (!jid) return;

        const existing = contactDrawer.querySelector<HTMLElement>(".wf-contact-ignore-row");
        if (existing?.dataset.wfJid === jid) return;
        existing?.remove();

        const container = contactDrawer.querySelector("div[role='list'], div:has(> div[role='button'])");
        if (!container) return;

        const isIgnored = isUserIgnored(jid);

        const row = document.createElement("div");
        row.className = "wf-contact-ignore-row";
        row.dataset.wfJid = jid;
        row.setAttribute("role", "button");
        row.innerHTML = `
            <div class="wf-row-icon">${EYE_OFF_SVG}</div>
            <div class="wf-row-content">
                <span class="wf-row-title">${isIgnored ? "Unignore User" : "Ignore User"}</span>
                <span class="wf-row-subtitle">${isIgnored ? "Messages currently collapsed" : "Collapse this user's messages in chat"}</span>
            </div>
        `;

        row.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            const nowIgnored = toggleIgnoreUser(jid);
            row.querySelector(".wf-row-title")!.textContent = nowIgnored ? "Unignore User" : "Ignore User";
            row.querySelector(".wf-row-subtitle")!.textContent = nowIgnored
                ? "Messages currently collapsed"
                : "Collapse this user's messages in chat";
        });

        container.appendChild(row);
    };

    ctx.interval(scan, 1000);

    ctx.dispose(() => {
        for (const r of document.querySelectorAll(".wf-contact-ignore-row")) {
            r.remove();
        }
    });
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-bubble-ignored > div > div:not(.wf-ignored-bar) {
    display: none !important;
}
.wf-bubble-ignored.wf-revealed > div > div:not(.wf-ignored-bar) {
    display: block !important;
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

.wf-contact-ignore-row {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 12px 18px;
    cursor: pointer;
    transition: background-color 120ms ease;
}
.wf-contact-ignore-row:hover {
    background-color: var(--background-default-hover, rgba(255, 255, 255, 0.06));
}
.wf-contact-ignore-row .wf-row-icon {
    color: var(--wds-cool-gray-negative, #ea4335);
    display: flex;
    align-items: center;
}
.wf-contact-ignore-row .wf-row-content { display: flex; flex-direction: column; gap: 2px; }
.wf-contact-ignore-row .wf-row-title { font-size: 14px; color: var(--text-primary, #e9edef); font-weight: 500; }
.wf-contact-ignore-row .wf-row-subtitle { font-size: 12px; color: var(--text-muted, #667781); }
`);
}

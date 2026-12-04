import { definePlugin, notifyHostStateChanged, type PluginContext } from "@whatsforge/core";
import { currentUserJids, equivalentJids, jidMatchesSet } from "../shared/identity";
import { isMessageMenuTrigger } from "../shared/message-menu";
import { createChatMessageIndex, findMessage } from "../shared/message-model";
import { nativeActionButton } from "../shared/native-actions";
import {
    appendNativeMenuItem,
    dismissNativeMenu,
    type NativeActionMenu,
    nativeActionMenu
} from "../shared/native-menu";
import { isMessageBubble, jidOf, safeJid, senderJid } from "../shared/safety";
import {
    chatJidFromRow,
    findInfoSurface,
    infoActionRail,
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
const MAX_IGNORED_USERS = 5_000;
const EYE_OFF_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M12 7c2.76 0 5 2.24 5 5 0 .65-.13 1.26-.36 1.83l2.92 2.92c1.51-1.26 2.7-2.89 3.44-4.75-1.73-4.39-6-7.5-11-7.5-1.4 0-2.74.25-3.98.7l2.16 2.16C10.74 7.13 11.35 7 12 7ZM2 4.27l2.28 2.28.46.46C3.08 8.3 1.78 10.02 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l.42.42L19.73 22 21 20.73 3.27 3 2 4.27ZM7.53 9.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2Zm4.31-.78 3.15 3.15.02-.16c0-1.66-1.34-3-3-3l-.17.01Z"/></svg>`;

let cachedIgnoredRaw: string | null | undefined;
let cachedIgnoredList: string[] = [];

function getIgnoredUsers(): string[] {
    try {
        const raw = localStorage.getItem(IGNORED_STORAGE_KEY);
        if (raw === cachedIgnoredRaw) return [...cachedIgnoredList];
        const value = JSON.parse(raw || "[]");
        cachedIgnoredRaw = raw;
        cachedIgnoredList = Array.isArray(value)
            ? value
                  .filter((jid): jid is string => typeof jid === "string" && Boolean(safeJid(jid)))
                  .slice(0, MAX_IGNORED_USERS)
            : [];
        return [...cachedIgnoredList];
    } catch {
        cachedIgnoredRaw = undefined;
        cachedIgnoredList = [];
        return [];
    }
}

function toggleIgnoreUser(ctx: PluginContext, jid: string): boolean {
    if (!safeJid(jid)) return false;
    const list = getIgnoredUsers();
    const aliases = equivalentJids(ctx, jid);
    const matchingIndices = list.reduce<number[]>((acc, item, i) => {
        if (item === jid || aliases.has(item)) acc.push(i);
        return acc;
    }, []);
    let nowIgnored = false;
    if (matchingIndices.length > 0) {
        for (let i = matchingIndices.length - 1; i >= 0; i--) {
            list.splice(matchingIndices[i]!, 1);
        }
    } else {
        if (list.length >= MAX_IGNORED_USERS) return false;
        list.push(jid);
        nowIgnored = true;
    }
    try {
        localStorage.setItem(IGNORED_STORAGE_KEY, JSON.stringify(list));
        notifyHostStateChanged(true);
        refreshIgnoredMessages?.();
    } catch {
        return matchingIndices.length > 0;
    }
    return nowIgnored;
}

function isUserIgnored(ctx: PluginContext, jid: string): boolean {
    if (!jid) return false;
    return jidMatchesSet(ctx, jid, new Set(getIgnoredUsers()));
}

let refreshIgnoredMessages: (() => void) | undefined;

function hookIgnoredMessages(ctx: PluginContext): void {
    let groups = new WeakMap<HTMLElement, HTMLElement[]>();
    const restoreBubble = (bubble: HTMLElement) => {
        bubble.classList.remove("wf-bubble-ignored", "wf-revealed", "wf-ignored-follow");
        bubble.querySelector(".wf-ignored-bar")?.remove();
        delete bubble.dataset.wfIgnoredHandled;
        delete bubble.dataset.wfIgnoredGroup;
        for (const element of [
            bubble,
            ...bubble.querySelectorAll<HTMLElement>(".wf-ignored-content, .wf-ignored-avatar")
        ]) {
            element.classList.remove("wf-ignored-content", "wf-ignored-avatar");
            delete element.dataset.wfIgnoreCollapsed;
        }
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
                if (member.isConnected && member.dataset.wfIgnoredHandled) {
                    member.classList.toggle("wf-revealed", reveal);
                    const content = member.matches(".wf-ignored-content")
                        ? member
                        : member.querySelector<HTMLElement>(".wf-ignored-content");
                    if (content) content.toggleAttribute("data-wf-ignore-collapsed", !reveal);
                }
            }
            button.setAttribute("aria-expanded", String(bubble.classList.contains("wf-revealed")));
            button.textContent = bubble.classList.contains("wf-revealed") ? "Hide" : "Show";
        });
        bar.append(button);
    };

    let hasIgnoredDecorations = false;
    let observedMain: Element | null = null;
    let mainObserver: MutationObserver | undefined;
    let scanTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimer = () => {
        if (scanTimer !== undefined) {
            clearTimeout(scanTimer);
            scanTimer = undefined;
        }
    };

    const scheduleScan = () => {
        if (scanTimer !== undefined) return;
        scanTimer = setTimeout(() => {
            scanTimer = undefined;
            scan();
        }, 120);
    };

    const bindMainObserver = (main: Element) => {
        if (main === observedMain && mainObserver) return;
        mainObserver?.disconnect();
        observedMain = main;
        if (typeof MutationObserver === "undefined") return;
        mainObserver = new MutationObserver(records => {
            const relevant = records.some(record => {
                const el = record.target instanceof Element ? record.target : record.target.parentElement;
                return !el?.closest("#main footer, #whatsforge-panel-mount, .wf-ignored-bar");
            });
            if (relevant) scheduleScan();
        });
        mainObserver.observe(main, { childList: true, subtree: true });
    };

    const scan = () => {
        const main = document.querySelector("#main");
        if (!main) {
            mainObserver?.disconnect();
            mainObserver = undefined;
            observedMain = null;
            return;
        }
        bindMainObserver(main);

        const ignored = getIgnoredUsers();
        if (ignored.length === 0) {
            if (hasIgnoredDecorations) {
                hasIgnoredDecorations = false;
                for (const old of main.querySelectorAll<HTMLElement>(".wf-bubble-ignored")) {
                    restoreBubble(old);
                }
            }
            return;
        }

        const bubbles = main.querySelectorAll<HTMLElement>("div[data-id]");
        const ignoredSet = new Set(ignored);
        const chats = ctx.alias("chats");
        const current = (
            (chats as Record<string, unknown> | undefined)?.ChatCollection as
                | { getActive?: () => Record<string, unknown> }
                | undefined
        )?.getActive?.();
        const currentJid = jidOf(current?.id) || jidOf(current);
        const isGroup = current?.isGroup === true || currentJid.endsWith("@g.us");
        const msgIndex = createChatMessageIndex(current);
        for (const bubble of bubbles) {
            if (!isMessageBubble(bubble)) continue;
            const dataId = bubble.getAttribute("data-id") || "";
            const model = findMessage(ctx, dataId, current, msgIndex);
            // Never infer a sender by substring matching a DOM id. A DOM id can
            // contain a remote chat JID and would hide the wrong person's post.
            const sender = senderJid(model);
            const matchedJid = sender && jidMatchesSet(ctx, sender, ignoredSet) ? sender : undefined;
            if (!matchedJid || (isGroup && ctx.settings.collapseInGroups !== true)) {
                if (bubble.dataset.wfIgnoredHandled) restoreBubble(bubble);
                continue;
            }

            const identity = JSON.stringify([dataId, matchedJid]);
            if (bubble.dataset.wfIgnoredHandled !== identity) restoreBubble(bubble);
            if (ctx.settings.allowPeek !== true) bubble.classList.remove("wf-revealed");
            const content = bubble.querySelector<HTMLElement>("[data-testid='msg-container']") ?? bubble;
            content.classList.add("wf-ignored-content");
            content.toggleAttribute("data-wf-ignore-collapsed", !bubble.classList.contains("wf-revealed"));
            for (const child of content.children) {
                if (
                    child.matches("[data-testid='group-chat-profile-picture']") ||
                    child.querySelector("[data-testid='group-chat-profile-picture']")
                )
                    child.classList.add("wf-ignored-avatar");
            }
            const existingBar = content.querySelector<HTMLElement>(":scope > .wf-ignored-bar");
            if (existingBar) {
                if (content.firstElementChild !== existingBar) content.prepend(existingBar);
                if (ctx.settings.allowPeek === true) addRevealButton(existingBar, bubble);
                else existingBar.querySelector(".wf-ignored-reveal-btn")?.remove();
                continue;
            }

            // Keep the native message row, virtualization and avatar gutter intact.
            bubble.classList.add("wf-bubble-ignored");
            hasIgnoredDecorations = true;
            const bar = document.createElement("div");
            bar.className = "wf-ignored-bar";
            const label = document.createElement("span");
            label.textContent = "1 ignored message";
            bar.append(label);
            if (ctx.settings.allowPeek === true) addRevealButton(bar, bubble);
            // Keep the disclosure before the entire run when its messages are revealed.
            content.prepend(bar);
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
                const content = row.matches(".wf-ignored-content")
                    ? row
                    : row.querySelector<HTMLElement>(".wf-ignored-content");
                content?.toggleAttribute("data-wf-ignore-collapsed", !row.classList.contains("wf-revealed"));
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
            if (bubble.classList.contains("wf-bubble-ignored")) {
                const previous = run.at(-1);
                if (previous) {
                    const gap = document.createRange();
                    gap.setStartAfter(previous);
                    gap.setEndBefore(bubble);
                    // Dates and the unread divider must remain between independent runs.
                    if (gap.toString().trim()) finish();
                }
                run.push(bubble);
            } else finish();
        }
        finish();
    };

    refreshIgnoredMessages = scan;
    ctx.interval(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        scan();
    }, 2000);
    ctx.style(
        `.wf-ignored-follow:not(.wf-revealed) { display:none !important; } .wf-ignored-follow .wf-ignored-bar { display:none !important; }`
    );

    ctx.dispose(() => {
        clearTimer();
        mainObserver?.disconnect();
        mainObserver = undefined;
        observedMain = null;
        if (refreshIgnoredMessages === scan) refreshIgnoredMessages = undefined;
        document.querySelectorAll(".wf-bubble-ignored").forEach(b => {
            restoreBubble(b as HTMLElement);
        });
    });
}

function hookContactInfoIgnoreToggle(ctx: PluginContext): void {
    let mounted = false;
    const scan = () => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        const contactDrawer = findInfoSurface();
        if (!contactDrawer) {
            if (mounted) {
                mounted = false;
                document.querySelectorAll(".wf-rail-ignore-slot").forEach(row => {
                    row.remove();
                });
            }
            return;
        }

        const jid = infoTargetJid(ctx, contactDrawer);
        const existing = contactDrawer.querySelector<HTMLElement>(".wf-rail-ignore-slot");
        if (!jid) {
            existing?.remove();
            return;
        }

        const container = infoActionRail(contactDrawer);
        if (!container) {
            existing?.remove();
            ctx.reportFeature?.(
                "Contact ignore control",
                "degraded",
                "The contact action rail is unavailable on this WhatsApp layout."
            );
            return;
        }
        if (existing?.dataset.wfJid === jid && existing.parentElement === container) {
            updateRailIgnoreButton(ctx, existing.querySelector<HTMLElement>(".wf-rail-ignore-btn")!, jid);
            return;
        }
        existing?.remove();

        const template = container.querySelector<HTMLElement>(
            "button:not(.wf-rail-ignore-btn), [role='button']"
        );
        if (!template) return;
        const slot = document.createElement("div");
        const nativeSlot = [...container.children].find(child => child.contains(template));
        slot.className = `${nativeSlot?.className ?? ""} wf-rail-ignore-slot`;
        slot.dataset.wfJid = jid;
        const button = createRailIgnoreButton(ctx, jid, template);
        button.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            if (!contactDrawer.isConnected || infoTargetJid(ctx, contactDrawer) !== jid) return;
            toggleIgnoreUser(ctx, jid);
            updateRailIgnoreButton(ctx, button, jid);
        });
        slot.append(button);
        mounted = true;
        container.append(slot);
        ctx.reportFeature?.(
            "Contact ignore control",
            "ready",
            "Available beside the contact's call and search actions."
        );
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
    ctx.interval(scan, 1500);

    ctx.dispose(() => {
        if (clickTimer !== undefined) {
            clearTimeout(clickTimer);
            clickTimer = undefined;
        }
        for (const r of document.querySelectorAll(".wf-rail-ignore-slot")) {
            r.remove();
        }
    });
}

function personJid(value: string): string {
    return /@(?:c\.us|s\.whatsapp\.net|lid)$/.test(value) ? value : "";
}

/** Never fall back to a group JID: ignore is a person-level feature. */
function infoTargetJid(ctx: PluginContext, surface: HTMLElement): string {
    const surfaceTarget = targetJidFromInfoSurface(surface);
    const me = ctx.alias("meUser") as
        | { getMaybeMePnUser?: () => unknown; getMaybeMeLidUser?: () => unknown }
        | undefined;
    if ([jidOf(me?.getMaybeMePnUser?.()), jidOf(me?.getMaybeMeLidUser?.())].includes(surfaceTarget))
        return "";
    return personJid(surfaceTarget);
}

function createRailIgnoreButton(ctx: PluginContext, jid: string, template: HTMLElement): HTMLElement {
    const btn = nativeActionButton(template, EYE_OFF_SVG, "wf-rail-ignore-btn", "wf-rail-label");
    btn.dataset.wfJid = jid;
    btn.setAttribute("role", "button");
    btn.tabIndex = 0;

    updateRailIgnoreButton(ctx, btn, jid);
    return btn;
}

function updateRailIgnoreButton(ctx: PluginContext, btn: HTMLElement, jid: string): void {
    const ignored = isUserIgnored(ctx, jid);
    btn.classList.toggle("is-ignored", ignored);
    const label = btn.querySelector<HTMLElement>(".wf-rail-label");
    const text = ignored ? "Unignore" : "Ignore";
    if (label && label.textContent !== text) label.textContent = text;
    btn.setAttribute("aria-label", ignored ? "Unignore user" : "Ignore user");
}

interface IgnoreContextTarget {
    jid: string;
    anchor: HTMLElement;
    messageId?: string;
}

function contextTargetFromEvent(ctx: PluginContext, event: MouseEvent): IgnoreContextTarget | undefined {
    const selfJids = currentUserJids(ctx);
    const isSelf = (jid: string) => selfJids.size > 0 && jidMatchesSet(ctx, jid, selfJids);
    const path = (typeof event.composedPath === "function" ? event.composedPath() : [event.target]).filter(
        (value): value is Element => value instanceof Element
    );

    for (const element of path) {
        const bubble = element.closest<HTMLElement>("div[data-id]");
        if (!isMessageBubble(bubble)) continue;
        const dataId = bubble.getAttribute("data-id") || "";
        const model = findMessage(ctx, dataId);
        let jid = senderJid(model);
        if (!jid && dataId) {
            // Fallback for group messages: data-id format is [fromMe]_[remote]_[id]_[participant]
            const parts = dataId.split("_");
            const partJid = parts[3];
            if (parts.length >= 4 && partJid) {
                jid = safeJid(partJid) ?? "";
            }
        }
        if (personJid(jid) && !isSelf(jid)) return { jid, anchor: bubble, messageId: dataId };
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
        if (personJid(jid) && !isSelf(jid) && anchor instanceof HTMLElement) return { jid, anchor };
    }
    for (const element of path) {
        const row = element.closest<HTMLElement>("#pane-side [role='row'], #pane-side [role='listitem']");
        const jid = row && personJid(chatJidFromRow(row));
        if (row && jid && !isSelf(jid)) return { jid, anchor: row };
    }
    return undefined;
}

function hookContextMenuIgnoreToggle(ctx: PluginContext): void {
    let pending: IgnoreContextTarget | undefined;
    let mountedMenu: NativeActionMenu | undefined;
    let removeItem: (() => void) | undefined;
    let menuObserver: MutationObserver | undefined;
    let generation = 0;
    const validTarget = (target: IgnoreContextTarget) => {
        if (!target.anchor.isConnected) return false;
        if (target.messageId) return target.anchor.dataset.id === target.messageId;
        if (target.anchor.matches("#pane-side [role='row'], #pane-side [role='listitem']"))
            return chatJidFromRow(target.anchor) === target.jid;
        return reactTargetJid(target.anchor) === target.jid;
    };

    const stopMenuObserver = () => {
        menuObserver?.disconnect();
        menuObserver = undefined;
    };

    const closeAll = () => {
        stopMenuObserver();
        removeItem?.();
        removeItem = undefined;
        pending = undefined;
        mountedMenu = undefined;
        generation++;
    };

    const mountNative = (): boolean => {
        if (!pending) return false;
        if (!validTarget(pending) || (mountedMenu && !mountedMenu.list.isConnected)) {
            closeAll();
            return false;
        }
        // Once mounted, never migrate this action into a subsequently opened reaction tray.
        const menu = mountedMenu ?? nativeActionMenu();
        if (!menu) return false;
        mountedMenu = menu;
        const existing = menu.list.querySelector<HTMLElement>(".wf-ignore-menu-item");
        if (existing?.dataset.wfJid === pending.jid) {
            updateIgnoreMenuItem(ctx, existing, pending.jid);
            return true;
        }
        removeItem?.();

        const target = pending;
        const item = createIgnoreMenuItem(
            ctx,
            pending.jid,
            menu,
            () => {
                closeAll();
                dismissNativeMenu(menu);
            },
            () => validTarget(target)
        );
        removeItem = appendNativeMenuItem(menu, item);
        ctx.reportFeature?.(
            "Ignore menu control",
            "ready",
            "Available in message and individual chat menus."
        );
        return true;
    };

    const startMenuObserver = () => {
        if (menuObserver || typeof MutationObserver === "undefined") return;
        const root = document.body || document.documentElement;
        if (!root) return;
        menuObserver = new MutationObserver(records => {
            if (!pending) {
                stopMenuObserver();
                return;
            }
            if (
                records.every(record =>
                    (record.target instanceof Element ? record.target : record.target.parentElement)?.closest(
                        ".wf-ignore-menu-item"
                    )
                )
            )
                return;
            mountNative();
        });
        menuObserver.observe(root, { childList: true, subtree: true });
    };

    const selectTarget = (event: Event) => {
        const mouse = event as MouseEvent;
        const target = contextTargetFromEvent(ctx, mouse);
        if (!target) {
            closeAll();
            return;
        }
        closeAll();
        pending = target;
        startMenuObserver();
        const current = generation;
        // Portals mount asynchronously. Do not invent a second popup if none arrives.
        if (!mountNative()) {
            ctx.timeout(() => {
                if (current === generation && pending && validTarget(pending) && !mountNative())
                    ctx.reportFeature?.(
                        "Ignore menu control",
                        "degraded",
                        "Open a message or contact's action menu to ignore that person."
                    );
            }, 250);
        }
    };
    // React stops this event at the message wrapper on current Desktop.
    ctx.listen(document, "contextmenu", selectTarget, { capture: true });
    ctx.listen(
        document,
        "click",
        event => {
            const element = event.target instanceof Element ? event.target : null;
            if (isMessageMenuTrigger(element)) selectTarget(event);
            else if (pending && !mountedMenu?.root.contains(element)) closeAll();
        },
        { capture: true }
    );

    ctx.listen(document, "keydown", event => {
        if ((event as KeyboardEvent).key === "Escape") closeAll();
    });
    ctx.listen(window, "blur", closeAll);

    ctx.dispose(() => {
        closeAll();
    });
}

function createIgnoreMenuItem(
    ctx: PluginContext,
    jid: string,
    menu: NativeActionMenu,
    close: () => void,
    valid: () => boolean
): HTMLElement {
    const item = nativeActionButton(
        menu.template,
        EYE_OFF_SVG,
        "wf-ignore-menu-item",
        "wf-ignore-menu-label"
    );
    item.dataset.wfJid = jid;
    item.setAttribute("role", "menuitem");
    item.tabIndex = 0;
    updateIgnoreMenuItem(ctx, item, jid);
    item.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        if (valid()) toggleIgnoreUser(ctx, jid);
        close();
    });
    item.addEventListener("keydown", event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        item.click();
    });
    return item;
}

function updateIgnoreMenuItem(ctx: PluginContext, item: HTMLElement, jid: string): void {
    const ignored = isUserIgnored(ctx, jid);
    const label = item.querySelector<HTMLElement>(".wf-ignore-menu-label");
    const text = ignored ? "Unignore user" : "Ignore user";
    if (label && label.textContent !== text) label.textContent = text;
    item.setAttribute("aria-label", ignored ? "Unignore user" : "Ignore user");
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-ignored-content[data-wf-ignore-collapsed] > :not(.wf-ignored-bar):not(.wf-ignored-avatar) {
    display: none !important;
}

.wf-ignored-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    box-sizing: border-box;
    min-height: 36px;
    min-width: 190px;
    padding: 6px 10px;
    background: var(--incoming-background, #202c33);
    border-radius: 8px;
    color: var(--secondary, #aebac1);
    font-size: 13px;
}
.wf-ignored-reveal-btn {
    background: transparent;
    border: none;
    color: var(--wf-green, var(--WDS-accent, #00a884));
    font-family: inherit;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: 4px;
}
.wf-revealed .wf-ignored-bar { margin-block-end: 4px; }
.wf-ignored-reveal-btn:hover {
    background: color-mix(in srgb, var(--wf-green, var(--WDS-accent, #00a884)) 15%, transparent);
}

.wf-native-action-fallback {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 42px;
    padding: 8px 16px;
    color: var(--text-primary, #e9edef);
    cursor: pointer;
    user-select: none;
    border: 0;
    background: transparent;
    font: inherit;
    width: 100%;
}
.wf-ignore-menu-item:hover {
    background: var(--background-default-hover, rgba(255, 255, 255, 0.08));
}
.wf-rail-ignore-btn:focus-visible,
.wf-ignore-menu-item:focus-visible,
.wf-ignored-reveal-btn:focus-visible {
    outline: 2px solid var(--wf-green, var(--WDS-accent, #25d366));
    outline-offset: -2px;
}
.wf-rail-ignore-btn:hover svg { opacity: 0.8; }
.wf-rail-ignore-btn:active svg { transform: scale(0.95); }
`);
}

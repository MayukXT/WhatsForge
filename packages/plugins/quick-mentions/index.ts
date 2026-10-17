import { definePlugin, type PluginContext } from "@whatsforge/core";
import { jidOf } from "../shared/safety";

/**
 * Quick Group Mentions Bar.
 *
 * Displays a sleek, collapsible horizontal bar of participant avatar chips above
 * the group message composer. Clicking an avatar chip instantly inserts their
 * @-mention into the composer without having to manually type out names.
 */
export default definePlugin({
    id: "quick-mentions",
    name: "Quick group mentions bar",
    description:
        "Clickable real-member chips above group chats for a best-effort @ mention in WhatsApp's composer.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "productivity",
    tags: ["mentions", "group", "tags", "avatar chips", "composer"],
    searchTerms: ["mentions", "quick mentions", "group tag", "tag member", "avatar bar", "at mention"],
    permissions: ["ui", "chats:read"],
    caveat: "Only participants WhatsApp exposes locally are shown. The native suggestion list may still require one click to create a true mention entity; the fallback inserts visible text only.",

    settings: {
        maxVisible: {
            type: "slider",
            label: "Max member chips displayed",
            default: 8,
            min: 4,
            max: 16,
            step: 1,
            unit: "chips"
        },
        showNames: {
            type: "boolean",
            label: "Show contact names beside avatars",
            default: false
        },
        defaultCollapsed: {
            type: "boolean",
            label: "Start collapsed by default",
            default: false
        }
    },

    start(ctx) {
        hookQuickMentionsBar(ctx);
        injectStyles(ctx);
    }
});

const CHEVRON_DOWN_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41Z"/></svg>`;
const DEFAULT_AVATAR_SVG = `<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4Zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4Z"/></svg>`;

let isCollapsed = false;

function hookQuickMentionsBar(ctx: PluginContext): void {
    isCollapsed = ctx.settings.defaultCollapsed === true;
    let lastDefault = isCollapsed;
    let cancelPicker: (() => void) | undefined;
    let composing = false;
    ctx.listen(
        document,
        "compositionstart",
        () => {
            composing = true;
        },
        { capture: true }
    );
    ctx.listen(
        document,
        "compositionend",
        () => {
            composing = false;
        },
        { capture: true }
    );

    const scan = () => {
        const footer = document.querySelector("#main footer");
        if (!footer) {
            document.querySelector(".wf-mentions-bar")?.remove();
            return;
        }

        // Verify if active chat is a group
        const chats = ctx.alias("chats");
        const chatStore = (chats as Record<string, unknown> | undefined)?.ChatCollection;
        const activeChat = (
            chatStore as { getActive?: () => Record<string, unknown> } | undefined
        )?.getActive?.();
        if (!activeChat) {
            document.querySelector(".wf-mentions-bar")?.remove();
            return;
        }

        const jid = jidOf(activeChat.id) || jidOf(activeChat);
        if (!jid.endsWith("@g.us") && activeChat.isGroup !== true) {
            document.querySelector(".wf-mentions-bar")?.remove();
            return;
        }

        // Retrieve group participants
        const participants = extractParticipants(activeChat);
        const requestedMax = Number(ctx.settings.maxVisible);
        const max = Number.isFinite(requestedMax) ? Math.min(16, Math.max(4, requestedMax)) : 8;
        const pictures = ctx.alias("profilePics")?.ProfilePicThumbCollection as
            | { get?: (id: string) => { img?: string } }
            | undefined;
        const visible = participants.slice(0, max).map(participant => {
            const source = pictures?.get?.(participant.id)?.img;
            return {
                ...participant,
                avatar: typeof source === "string" && /^(https:\/\/|blob:)/.test(source) ? source : ""
            };
        });
        const signature = JSON.stringify([max, ctx.settings.showNames === true, visible]);
        let bar = footer.parentElement?.querySelector<HTMLElement>(".wf-mentions-bar");
        const collapsedDefault = ctx.settings.defaultCollapsed === true;
        if (collapsedDefault !== lastDefault) {
            lastDefault = collapsedDefault;
            isCollapsed = collapsedDefault;
        }
        bar?.classList.toggle("collapsed", isCollapsed);
        if (visible.length === 0) {
            bar?.remove();
            return;
        }
        if (bar && bar.dataset.wfChatJid === jid && bar.dataset.wfConfig === signature) return;
        bar?.remove();

        bar = document.createElement("div");
        bar.className = `wf-mentions-bar${isCollapsed ? " collapsed" : ""}`;
        bar.dataset.wfChatJid = jid;
        bar.dataset.wfConfig = signature;

        bar.innerHTML = `
            <div class="wf-mentions-inner">
                <span class="wf-mentions-label">@Tag:</span>
                <div class="wf-mentions-chips">
                    ${visible
                        .map(
                            p => `
                        <button type="button" class="wf-mention-chip" data-jid="${escapeHtml(p.id)}" data-name="${escapeHtml(p.name)}" title="@${escapeHtml(p.name)}" aria-label="Mention ${escapeHtml(p.name)}">
                            <div class="wf-chip-avatar">${p.avatar ? `<img src="${escapeHtml(p.avatar)}" alt="" width="28" height="28" style="border-radius:50%;object-fit:cover" />` : DEFAULT_AVATAR_SVG}</div>
                            ${ctx.settings.showNames === true ? `<span class="wf-chip-name">${escapeHtml(p.name)}</span>` : ""}
                        </button>
                    `
                        )
                        .join("")}
                </div>
                <button type="button" class="wf-mentions-toggle" aria-label="Toggle mentions bar" title="Toggle mentions bar">
                    ${CHEVRON_DOWN_SVG}
                </button>
            </div>
        `;

        bar.querySelector(".wf-mentions-toggle")?.addEventListener("click", () => {
            isCollapsed = !isCollapsed;
            bar?.classList.toggle("collapsed", isCollapsed);
        });

        bar.querySelectorAll<HTMLButtonElement>(".wf-mention-chip").forEach(btn => {
            btn.addEventListener("mousedown", event => event.preventDefault());
            btn.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                const isCurrent = () => {
                    try {
                        const current = (
                            chatStore as { getActive?: () => Record<string, unknown> } | undefined
                        )?.getActive?.();
                        return footer.isConnected && (jidOf(current?.id) || jidOf(current)) === jid;
                    } catch {
                        return false;
                    }
                };
                if (composing || !isCurrent()) return;
                const name = btn.dataset.name || "user";
                cancelPicker?.();
                cancelPicker = insertMentionIntoComposer(name, btn.dataset.jid || "", isCurrent);
            });
        });

        footer.parentElement?.insertBefore(bar, footer);
    };

    ctx.interval(scan, 1000);

    ctx.dispose(() => {
        cancelPicker?.();
        document.querySelector(".wf-mentions-bar")?.remove();
        isCollapsed = false;
    });
}

function extractParticipants(chat: Record<string, unknown>): Array<{ id: string; name: string }> {
    const list: Array<{ id: string; name: string }> = [];
    const groupMeta = chat.groupMetadata as Record<string, unknown> | undefined;
    const rawParticipants = groupMeta?.participants;
    const participants = (
        Array.isArray(rawParticipants)
            ? rawParticipants
            : rawParticipants &&
                typeof rawParticipants === "object" &&
                Array.isArray((rawParticipants as Record<string, unknown>).models)
              ? (rawParticipants as { models: Array<Record<string, unknown>> }).models
              : undefined
    ) as Array<Record<string, unknown>> | undefined;

    if (Array.isArray(participants)) {
        for (const p of participants) {
            const id = jidOf(p.id) || jidOf(p.contact);
            const contact = p.contact as Record<string, unknown> | undefined;
            const name = String(
                contact?.name || contact?.pushname || contact?.formattedName || (id ? id.split("@")[0] : "")
            );
            if (id && name.trim()) list.push({ id, name: name.replace(/@.+/, "").trim() });
        }
    }

    return list;
}

function insertMentionIntoComposer(
    name: string,
    jid: string,
    isCurrent: () => boolean
): (() => void) | undefined {
    const composer = document.querySelector<HTMLElement>("#main footer div[contenteditable='true']");
    if (!composer) return;

    const selectionBefore = window.getSelection();
    const priorRange = selectionBefore?.rangeCount ? selectionBefore.getRangeAt(0) : undefined;
    const retained =
        priorRange && composer.contains(priorRange.commonAncestorContainer)
            ? priorRange.cloneRange()
            : undefined;
    composer.focus();
    const caret = retained ?? document.createRange();
    if (!retained) {
        caret.selectNodeContents(composer);
        caret.collapse(false);
    }
    const selectionNow = window.getSelection();
    selectionNow?.removeAllRanges();
    selectionNow?.addRange(caret);
    const tagText = `@${name} `;
    let inserted = false;
    try {
        inserted = document.execCommand("insertText", false, tagText);
    } catch {
        inserted = false;
    }
    if (!inserted) {
        const selection = window.getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
        if (range && composer.contains(range.commonAncestorContainer)) {
            range.deleteContents();
            const text = document.createTextNode(tagText);
            range.insertNode(text);
            range.setStartAfter(text);
            range.collapse(true);
            selection?.removeAllRanges();
            selection?.addRange(range);
        } else {
            composer.append(document.createTextNode(tagText));
        }
    }
    if (typeof InputEvent === "function") {
        composer.dispatchEvent(
            new InputEvent("input", { bubbles: true, inputType: "insertText", data: tagText })
        );
    } else {
        composer.dispatchEvent(new Event("input", { bubbles: true }));
    }

    // WhatsApp may open its own mention picker in response to the input event.
    // Selecting it creates the native mention entity; if this build does not
    // expose that picker, the visible text is the safe fallback.
    const draft = composer.textContent;
    let attempts = 0;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const choose = () => {
        if (cancelled) return;
        if (!composer.isConnected || composer.textContent !== draft || !isCurrent()) return;
        const listId = composer.getAttribute("aria-controls") || composer.getAttribute("aria-owns");
        const list = listId ? document.getElementById(listId) : null;
        const options = list
            ? list.querySelectorAll<HTMLElement>("[role='option']")
            : document.querySelectorAll<HTMLElement>(
                  "#main [data-testid*='mention'] [role='option'], #main [data-testid*='mention'][role='option']"
              );
        const option = [...options].find(candidate => {
            const candidateId = candidate.getAttribute("data-id") || candidate.dataset.jid || "";
            return jid && candidateId === jid;
        });
        const byName = [...options].filter(candidate => candidate.textContent?.trim() === name);
        const match = option ?? (byName.length === 1 ? byName[0] : undefined);
        if (match) match.click();
        else if (++attempts < 12) timer = setTimeout(choose, 80);
    };
    timer = setTimeout(choose, 80);
    return () => {
        cancelled = true;
        clearTimeout(timer);
    };
}

function escapeHtml(str: string): string {
    return str.replace(
        /[&<>"']/g,
        c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c
    );
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-mentions-bar {
    display: flex;
    align-items: center;
    background: var(--panel-header-background, #202c33);
    border-top: 1px solid var(--border-subtle, #222e35);
    padding: 6px 14px;
    height: 44px;
    box-sizing: border-box;
    transition: height 160ms cubic-bezier(0.16, 1, 0.3, 1), opacity 160ms cubic-bezier(0.16, 1, 0.3, 1), padding 160ms ease;
    overflow: hidden;
}
.wf-mentions-bar.collapsed {
    height: 18px;
    padding: 0 14px;
    opacity: 0.6;
}
.wf-mentions-bar.collapsed .wf-mentions-chips,
.wf-mentions-bar.collapsed .wf-mentions-label {
    display: none;
}
.wf-mentions-bar.collapsed .wf-mentions-toggle svg {
    transform: rotate(180deg);
}

.wf-mentions-inner {
    display: flex;
    align-items: center;
    width: 100%;
    gap: 8px;
}
.wf-mentions-label {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--text-muted, #667781);
    flex-shrink: 0;
}
.wf-mentions-chips {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    flex: 1;
}
.wf-mentions-chips::-webkit-scrollbar { display: none; }

.wf-mention-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    padding: 0 8px 0 2px;
    border-radius: 9999px;
    border: 1px solid var(--border-subtle, #222e35);
    background: var(--input-background, #2a3942);
    color: var(--text-primary, #e9edef);
    font-size: 12px;
    cursor: pointer;
    flex-shrink: 0;
    transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1), background-color 120ms ease, border-color 120ms ease;
}
.wf-mention-chip:hover {
    background: color-mix(in srgb, var(--primary, #00a884) 18%, var(--input-background, #2a3942));
    border-color: var(--primary, #00a884);
}
.wf-mention-chip:active {
    transform: scale(0.95);
}

.wf-chip-avatar {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--background-default, #111b21);
    color: var(--text-muted, #667781);
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
}
.wf-chip-avatar svg { width: 18px; height: 18px; }

.wf-mentions-toggle {
    width: 24px;
    height: 24px;
    border-radius: 4px;
    border: none;
    background: transparent;
    color: var(--text-muted, #667781);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: color 120ms ease, transform 160ms cubic-bezier(0.16, 1, 0.3, 1);
    flex-shrink: 0;
}
.wf-mentions-toggle:hover { color: var(--text-primary, #e9edef); }
`);
}

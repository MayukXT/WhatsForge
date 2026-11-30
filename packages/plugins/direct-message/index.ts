import { component, definePlugin, h, type PluginContext, react } from "@whatsforge/core";
import { closeDialog, openDialog } from "../shared/dialog";
import { safeJid } from "../shared/safety";

/**
 * Chat with Unsaved Number (Direct Message).
 *
 * Adds a discrete icon button next to WhatsApp's "New Chat" header button,
 * allowing you to immediately open a chat with any international phone number
 * without adding them to your Windows or phone contacts.
 */
export default definePlugin({
    id: "direct-message",
    name: "Chat with unsaved number",
    description: "Start a conversation with any phone number without saving it to your contacts.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "productivity",
    tags: ["direct", "unsaved", "phone", "number", "contacts", "quick chat"],
    searchTerms: ["direct message", "unsaved number", "phone number", "new chat", "open chat", "quick dial"],
    permissions: ["ui", "chats:read"],

    settings: {
        defaultCountryCode: {
            type: "string",
            label: "Default country code",
            hint: "Used when typing a number without a leading '+' prefix (e.g. +1, +44, +91).",
            default: "+1",
            validate: value =>
                /^\+?\d{1,3}$/.test(value.trim())
                    ? true
                    : "Use a country code with 1–3 digits, such as +1, +44, or +91."
        }
    },

    start(ctx) {
        injectDirectChatButton(ctx);
        injectStyles(ctx);
    }
});

function DialIcon(): unknown {
    return h(
        "svg",
        { viewBox: "0 0 24 24", width: 20, height: 20, fill: "currentColor", "aria-hidden": true },
        h("path", {
            d: "M20 15.5c-1.25 0-2.45-.2-3.57-.57a1.02 1.02 0 0 0-1.02.24l-2.2 2.2a15.045 15.045 0 0 1-6.59-6.59l2.2-2.21a.96.96 0 0 0 .25-1A11.36 11.36 0 0 1 8.5 4c0-.55-.45-1-1-1H4c-.55 0-1 .45-1 1 0 9.39 7.61 17 17 17 .55 0 1-.45 1-1v-3.5c0-.55-.45-1-1-1ZM19 12h2a9 9 0 0 0-9-9v2a7 7 0 0 1 7 7Zm-4 0h2a5 5 0 0 0-5-5v2a3 3 0 0 1 3 3Z"
        })
    );
}
const CLOSE_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z"/></svg>`;

function escapeHtml(str: string): string {
    return str.replace(
        /[&<>"']/g,
        c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c
    );
}

let activeModal: HTMLElement | null = null;

function closeModal(): void {
    if (!activeModal) return;
    closeDialog(activeModal);
    activeModal = null;
}

function injectDirectChatButton(ctx: PluginContext): void {
    let stopped = false;
    ctx.reportFeature("Native chat action", "waiting", "Waiting for WhatsApp's new-chat component.");
    ctx.onModule("WAWebNewChatMenuBarItem.react", exports => {
        const host = react();
        const Item = component("WDSMenuBarItem.react");
        if (!host || !Item || typeof exports.default !== "function") {
            ctx.reportFeature(
                "Native chat action",
                "unsupported",
                "The native new-chat component is unavailable."
            );
            return;
        }
        const installed = ctx.wrap(
            exports,
            "default",
            (original, ...args) => {
                const native = original(...args);
                try {
                    const props = args[0] as { disabled?: boolean } | undefined;
                    const order = ctx.module("WAWebTabOrder")?.TAB_ORDER as
                        | { CHATLIST_HEADER?: unknown }
                        | undefined;
                    return h(
                        host.Fragment,
                        null,
                        native,
                        h(Item, {
                            key: "whatsforge-direct-message",
                            title: "Chat with unsaved number",
                            icon: DialIcon,
                            disabled: props?.disabled === true,
                            tabOrder: order?.CHATLIST_HEADER,
                            onClick: () => {
                                if (!stopped) openDirectChatModal(ctx);
                            }
                        })
                    );
                } catch {
                    ctx.reportFeature(
                        "Native chat action",
                        "degraded",
                        "The native chat action could not render."
                    );
                    return native;
                }
            },
            "Native new-chat action"
        );
        if (installed === false) {
            ctx.reportFeature(
                "Native chat action",
                "unsupported",
                "WhatsApp refused the native component hook."
            );
            return;
        }
        ctx.reportFeature(
            "Native chat action",
            "ready",
            "Attached beside WhatsApp's native new-chat button."
        );
    });

    ctx.dispose(() => {
        stopped = true;
        closeModal();
    });
}

function openDirectChatModal(ctx: PluginContext): void {
    closeModal();

    const backdrop = document.createElement("div");
    backdrop.className = "wf-direct-backdrop";

    const modal = document.createElement("div");
    modal.className = "wf-direct-modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-label", "Chat with unsaved number");

    const rawDefault = String(ctx.settings.defaultCountryCode || "+1").trim();
    const defaultDigits = rawDefault.replace(/\D/g, "");
    const normalizedDefaultCode = /^\d{1,3}$/.test(defaultDigits) ? `+${defaultDigits}` : "+1";
    const displayDefaultCode = escapeHtml(normalizedDefaultCode.slice(0, 8));

    modal.innerHTML = `
        <div class="wf-direct-header">
            <h3>Start Chat with Number</h3>
            <button type="button" class="wf-direct-close" aria-label="Close">${CLOSE_SVG}</button>
        </div>
        <form class="wf-direct-form">
            <div class="wf-direct-field">
                <label for="wf-phone-input">Phone Number (with country code)</label>
                <input id="wf-phone-input" type="tel" class="wf-direct-input" placeholder="${displayDefaultCode} local number" value="${displayDefaultCode} " autofocus />
                <span class="wf-direct-hint">Include country code (e.g. +1, +44, +91). Contact is not saved to address book.</span>
            </div>
            <div class="wf-direct-actions">
                <button type="button" class="wf-direct-cancel">Cancel</button>
                <button type="submit" class="wf-direct-submit">Open Chat</button>
            </div>
        </form>
    `;

    backdrop.appendChild(modal);
    openDialog(
        backdrop,
        "Chat with unsaved number",
        () => {
            if (activeModal === backdrop) activeModal = null;
        },
        "#wf-phone-input"
    );
    activeModal = backdrop;

    const input = modal.querySelector<HTMLInputElement>("#wf-phone-input");
    input?.setSelectionRange(input.value.length, input.value.length);

    backdrop.addEventListener("click", event => {
        if (event.target === backdrop) closeModal();
    });

    modal.querySelector(".wf-direct-close")?.addEventListener("click", closeModal);
    modal.querySelector(".wf-direct-cancel")?.addEventListener("click", closeModal);

    const submit = modal.querySelector<HTMLButtonElement>(".wf-direct-submit");
    input?.addEventListener("input", () => input.setCustomValidity(""));
    modal.querySelector("form")?.addEventListener("submit", async event => {
        event.preventDefault();
        if (submit?.disabled) return;
        const raw = input?.value || "";
        input?.setCustomValidity("");
        const defaultCode = String(ctx.settings.defaultCountryCode || "+1").trim();
        const normalizedDefault = defaultCode.replace(/[^\d]/g, "");
        const hasPlus = /^\s*\+/.test(raw);
        const digits = raw.replace(/\D/g, "");
        const validDefault = /^\d{1,3}$/.test(normalizedDefault);
        const cleaned = hasPlus ? digits : `${normalizedDefault}${digits}`;
        const jid = safeJid(`${cleaned}@c.us`);
        if (
            !/^[+\d\s().-]+$/.test(raw) ||
            (raw.match(/\+/g)?.length ?? 0) > 1 ||
            (!hasPlus && !validDefault) ||
            !jid ||
            !/^[1-9]\d{6,14}@c\.us$/.test(jid)
        ) {
            if (input) {
                input.style.borderColor = "var(--wds-cool-gray-negative, #ea4335)";
                input.setCustomValidity("Enter 7–15 digits, including a valid country code.");
                input.reportValidity();
            }
            return;
        }
        if (input) input.style.borderColor = "";

        // Open chat via WhatsApp Web command or link route
        const cmd = ctx.alias("cmd")?.Cmd as { openChatAt?: (params: unknown) => unknown } | undefined;
        const createWid = ctx.module("WAWebWidFactory")?.createWid as ((jid: string) => unknown) | undefined;
        const findChat = ctx.module("WAWebFindChatAction")?.findOrCreateLatestChat as
            | ((wid: unknown, source: string) => Promise<{ chat?: unknown }>)
            | undefined;
        if (
            typeof cmd?.openChatAt === "function" &&
            typeof createWid === "function" &&
            typeof findChat === "function"
        ) {
            if (submit) submit.disabled = true;
            try {
                const found = await findChat(createWid(jid), "whatsforgeDirectMessage");
                if (activeModal !== backdrop) return;
                if (!found?.chat) throw Error("Chat unavailable");
                const entryPoints = ctx.module("WAWebChatEntryPoint")?.ChatEntryPoint as
                    | Record<string, unknown>
                    | undefined;
                await cmd.openChatAt({
                    chat: found.chat,
                    msgContext: null,
                    chatEntryPoint: entryPoints?.NewChat ?? "NewChat"
                });
            } catch {
                if (input && activeModal === backdrop) {
                    input.setCustomValidity("WhatsApp could not open that chat in this version.");
                    input.reportValidity();
                }
                return;
            } finally {
                if (submit) submit.disabled = false;
            }
        } else {
            const a = document.createElement("a");
            a.href = `https://wa.me/${cleaned}`;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            a.style.display = "none";
            document.body.append(a);
            a.click();
            a.remove();
        }

        if (activeModal === backdrop) closeModal();
    });
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-direct-backdrop {
    position: fixed;
    inset: 0;
    z-index: 10005;
    background: rgba(0, 0, 0, 0.65);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    animation: wf-fade-in 160ms cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes wf-fade-in {
    from { opacity: 0; }
    to { opacity: 1; }
}

.wf-direct-modal {
    width: 420px;
    max-width: 100%;
    background: var(--background-default, #111b21);
    border: 1px solid var(--border-subtle, #222e35);
    border-radius: 12px;
    box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45);
    color: var(--text-primary, #e9edef);
    font-family: inherit;
    overflow: hidden;
    animation: wf-modal-in 180ms cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes wf-modal-in {
    from { opacity: 0; transform: scale(0.95); }
    to { opacity: 1; transform: scale(1); }
}

.wf-direct-header {
    height: 56px;
    padding: 0 18px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--panel-header-background, #202c33);
    border-bottom: 1px solid var(--border-subtle, #222e35);
}
.wf-direct-header h3 { margin: 0; font-size: 15px; font-weight: 600; }
.wf-direct-close {
    width: 32px;
    height: 32px;
    border-radius: 50%;
    border: none;
    background: transparent;
    color: var(--text-secondary, #8696a0);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
}
.wf-direct-close:hover { color: var(--text-primary, #e9edef); background: var(--background-default-hover, rgba(255,255,255,0.06)); }

.wf-direct-form { padding: 18px; display: flex; flex-direction: column; gap: 16px; }
.wf-direct-field { display: flex; flex-direction: column; gap: 6px; }
.wf-direct-field label { font-size: 12.5px; font-weight: 500; color: var(--text-secondary, #8696a0); }
.wf-direct-input {
    height: 40px;
    padding: 0 12px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle, #222e35);
    background: var(--input-background, #2a3942);
    color: var(--text-primary, #e9edef);
    font-size: 14px;
    outline: none;
    transition: border-color 120ms ease;
}
.wf-direct-input:focus { border-color: var(--wf-green, var(--WDS-accent, #00a884)); }
.wf-direct-hint { font-size: 11.5px; color: var(--text-muted, #667781); line-height: 1.4; }

.wf-direct-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
.wf-direct-cancel {
    height: 36px;
    padding: 0 16px;
    border-radius: 8px;
    border: 1px solid var(--border-subtle, #222e35);
    background: transparent;
    color: var(--text-primary, #e9edef);
    font-size: 13px;
    font-weight: 500;
    cursor: pointer;
    transition: transform 120ms ease, background-color 120ms ease;
}
.wf-direct-cancel:hover { background: var(--background-default-hover, rgba(255, 255, 255, 0.06)); }
.wf-direct-cancel:active { transform: scale(0.96); }

.wf-direct-submit {
    height: 36px;
    padding: 0 18px;
    border-radius: 8px;
    border: none;
    background: var(--wf-green, var(--WDS-accent, #00a884));
    color: #111b21;
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    transition: transform 120ms ease, filter 120ms ease;
}
.wf-direct-submit:hover { filter: brightness(1.08); }
.wf-direct-submit:active { transform: scale(0.96); }
`);
}

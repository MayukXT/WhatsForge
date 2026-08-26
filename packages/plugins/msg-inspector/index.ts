import { definePlugin, type PluginContext } from "@whatsforge/core";
import { copyText, isMessageBubble } from "../shared/safety";

/**
 * Message JSON & Protobuf Inspector.
 *
 * Adds an "Inspect Message Payload" action to message bubbles, allowing developers
 * and power users to inspect raw Protobuf attributes, headers, timestamps,
 * encryption markers, and internal JSON state.
 */
export default definePlugin({
    id: "msg-inspector",
    name: "Message payload inspector",
    description: "Inspect raw Protobuf, JSON attributes, and metadata for any message.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "developer",
    tags: ["inspector", "debug", "developer", "json", "protobuf", "raw"],
    searchTerms: ["inspect message", "json", "protobuf", "debug message", "payload", "raw message"],
    permissions: ["ui", "messages:read"],

    settings: {
        prettyPrint: {
            type: "boolean",
            label: "Pretty-print JSON formatting",
            default: true
        },
        includeInternalKeys: {
            type: "boolean",
            label: "Include internal React/DOM keys",
            default: false
        }
    },

    start(ctx) {
        hookMessageInspector(ctx);
        injectStyles(ctx);
    }
});

const CODE_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="m9.4 16.6 4.6-4.6-4.6-4.6L8 8.8l3.2 3.2L8 15.2l1.4 1.4Zm5.2 0 4.6-4.6-4.6-4.6-1.4 1.4 3.2 3.2-3.2 3.2 1.4 1.4ZM6 18h12V6H6v12Z"/></svg>`;
const COPY_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M16 1H6a2 2 0 0 0-2 2v12h2V3h10V1Zm3 4H10a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16h-9V7h9v14Z"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z"/></svg>`;

let activeModal: HTMLElement | null = null;

function closeModal(): void {
    if (!activeModal) return;
    activeModal.remove();
    activeModal = null;
}

function hookMessageInspector(ctx: PluginContext): void {
    const scan = () => {
        const main = document.querySelector("#main");
        if (!main) return;

        const bubbles = main.querySelectorAll<HTMLElement>("div[data-id]");
        for (const bubble of bubbles) {
            if (!isMessageBubble(bubble)) continue;
            if (bubble.dataset.wfInspectDecorated === "true") continue;
            const messageId = bubble.getAttribute("data-id");
            if (!messageId) continue;

            bubble.dataset.wfInspectDecorated = "true";

            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "wf-inspect-btn";
            btn.setAttribute("aria-label", "Inspect Message JSON");
            btn.setAttribute("title", "Inspect Message Payload");
            btn.innerHTML = CODE_ICON_SVG;

            btn.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                openInspectorModal(ctx, messageId, bubble);
            });

            const meta = bubble.querySelector("[data-testid*='msg-meta'], div[class*='meta']");
            if (meta) {
                meta.appendChild(btn);
            } else {
                bubble.appendChild(btn);
            }
        }
    };

    ctx.interval(scan, 1000);

    ctx.listen(document, "keydown", event => {
        if ((event as KeyboardEvent).key === "Escape" && activeModal) {
            closeModal();
        }
    });

    ctx.dispose(() => {
        closeModal();
        for (const b of document.querySelectorAll(".wf-inspect-btn")) {
            b.remove();
        }
    });
}

function openInspectorModal(ctx: PluginContext, messageId: string, bubble: HTMLElement): void {
    closeModal();

    const payload = extractMessagePayload(ctx, messageId, bubble);
    const space = ctx.settings.prettyPrint === true ? 2 : 0;
    const jsonStr = JSON.stringify(payload, null, space);

    const backdrop = document.createElement("div");
    backdrop.className = "wf-inspect-backdrop";

    backdrop.innerHTML = `
        <div class="wf-inspect-modal">
            <div class="wf-inspect-header">
                <div class="wf-inspect-title">
                    <h3>Message Payload Inspector</h3>
                    <span>ID: ${escapeHtml(messageId.slice(0, 32))}…</span>
                </div>
                <div class="wf-inspect-header-actions">
                    <button type="button" class="wf-inspect-copy-btn">${COPY_SVG} Copy JSON</button>
                    <button type="button" class="wf-inspect-close">✕</button>
                </div>
            </div>
            <div class="wf-inspect-body">
                <pre><code>${escapeHtml(jsonStr)}</code></pre>
            </div>
        </div>
    `;

    document.body.appendChild(backdrop);
    activeModal = backdrop;

    backdrop.addEventListener("click", e => {
        if (e.target === backdrop) closeModal();
    });
    backdrop.querySelector(".wf-inspect-close")?.addEventListener("click", closeModal);

    const copyBtn = backdrop.querySelector<HTMLButtonElement>(".wf-inspect-copy-btn");
    copyBtn?.addEventListener("click", () => {
        void copyText(jsonStr).then(ok => {
            copyBtn.innerHTML = ok ? `${CHECK_SVG} Copied` : `${COPY_SVG} Copy failed`;
            setTimeout(() => {
                copyBtn.innerHTML = `${COPY_SVG} Copy JSON`;
            }, 1500);
        });
    });
}

function extractMessagePayload(
    ctx: PluginContext,
    messageId: string,
    bubble: HTMLElement
): Record<string, unknown> {
    const msgsModule = ctx.alias("messages");
    const msgCollection = (msgsModule as Record<string, unknown> | undefined)?.MsgCollection;
    const model = (msgCollection as { get?: (id: string) => Record<string, unknown> } | undefined)?.get?.(
        messageId
    );

    if (model) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(model)) {
            if (!ctx.settings.includeInternalKeys && (k.startsWith("__") || typeof v === "function"))
                continue;
            try {
                JSON.stringify(v); // test serializability
                out[k] = v;
            } catch {
                out[k] = String(v);
            }
        }
        return out;
    }

    // Fallback payload from DOM attributes
    return {
        id: messageId,
        text: bubble.textContent || "",
        attributes: Array.from(bubble.attributes).reduce(
            (acc, a) => {
                acc[a.name] = a.value;
                return acc;
            },
            {} as Record<string, string>
        ),
        capturedAt: new Date().toISOString()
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
.wf-inspect-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 4px;
    border: none;
    background: transparent;
    color: var(--text-muted, #667781);
    cursor: pointer;
    margin-left: 4px;
    transition: color 120ms ease, transform 120ms ease;
    opacity: 0.6;
}
.wf-inspect-btn:hover {
    color: var(--primary, #00a884);
    opacity: 1;
    transform: scale(1.1);
}
.wf-inspect-btn:active { transform: scale(0.95); }

.wf-inspect-backdrop {
    position: fixed;
    inset: 0;
    z-index: 10007;
    background: rgba(0, 0, 0, 0.7);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 24px;
}
.wf-inspect-modal {
    width: 680px;
    max-width: 95vw;
    height: 520px;
    max-height: 90vh;
    background: var(--background-default, #111b21);
    border: 1px solid var(--border-subtle, #222e35);
    border-radius: 12px;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.5);
    color: var(--text-primary, #e9edef);
    display: flex;
    flex-direction: column;
    overflow: hidden;
    animation: wf-modal-in 180ms cubic-bezier(0.16, 1, 0.3, 1);
}
.wf-inspect-header {
    height: 56px;
    padding: 0 18px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--panel-header-background, #202c33);
    border-bottom: 1px solid var(--border-subtle, #222e35);
}
.wf-inspect-title h3 { margin: 0; font-size: 15px; font-weight: 600; }
.wf-inspect-title span { font-size: 11px; color: var(--text-muted, #667781); font-family: monospace; }
.wf-inspect-header-actions { display: flex; align-items: center; gap: 10px; }
.wf-inspect-copy-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 12px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle, #222e35);
    background: var(--input-background, #2a3942);
    color: var(--text-primary, #e9edef);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
}
.wf-inspect-copy-btn:hover { border-color: var(--primary, #00a884); color: var(--primary, #00a884); }
.wf-inspect-close { background: transparent; border: none; color: var(--text-secondary, #8696a0); cursor: pointer; font-size: 16px; }

.wf-inspect-body {
    flex: 1;
    overflow: auto;
    padding: 16px;
    background: #0b141a;
}
.wf-inspect-body pre {
    margin: 0;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
    font-size: 12.5px;
    line-height: 1.5;
    color: #4ade80;
}
`);
}

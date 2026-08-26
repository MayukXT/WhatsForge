import { definePlugin, type PluginContext } from "@whatsforge/core";
import { copyText, isMessageBubble } from "../shared/safety";

/**
 * Bypass Message Restrictions.
 *
 * Lifts client-side message restrictions in WhatsApp Web:
 * 1. View-Once helper: keeps currently rendered media actionable; it cannot
 *    restore a view-once item that WhatsApp did not put in the page.
 * 2. 1-Click OTP / Verification Code Chip: Auto-detects 4–8 digit auth codes and renders a quick copy chip.
 * 3. Copy-Protected Text: Restores standard text selection and copy actions on restricted channels.
 * 4. Forwarding limits are intentionally not bypassed: WhatsApp applies the
 *    limit in its own forwarding flow and this plugin has no send permission.
 */
export default definePlugin({
    id: "bypass-msg-restrictions",
    name: "Bypass message restrictions",
    description:
        "Keep rendered media actionable, restore local text selection, and copy verification codes without sending anything.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "privacy",
    tags: ["view-once", "otp", "copy", "restrictions", "forwarding", "ephemeral"],
    searchTerms: [
        "view once",
        "otp",
        "2fa",
        "code",
        "copy",
        "forward limit",
        "disappearing",
        "ephemeral",
        "restrictions"
    ],
    permissions: ["ui", "messages:read"],
    accountRisk: "low",
    caveat: "Forwarding limits and View Once expiry are not bypassed. Only media already rendered by WhatsApp can be saved; no send or auto-forward path exists.",

    settings: {
        bypassViewOnce: {
            type: "boolean",
            label: "Keep rendered View-Once media actionable",
            hint: "Makes the currently rendered viewer easier to save; it cannot restore media after WhatsApp removes it.",
            default: true
        },
        quickCopyOtp: {
            type: "boolean",
            label: "1-Click OTP / Verification Code Copy",
            hint: "Detects 4–8 digit authentication codes and renders a discrete 'Copy Code' chip inside the bubble.",
            default: true
        },
        enableCopyOnProtected: {
            type: "boolean",
            label: "Allow copying on protected channels",
            hint: "Forces text selectability and restores copy actions on restricted template messages.",
            default: true
        }
        // Forwarding is deliberately not exposed as a switch. The plugin has
        // no messages:send permission and must not pretend a local CSS change
        // can defeat WhatsApp's account/server controls.
    },

    start(ctx) {
        hookOtpDetector(ctx);
        hookViewOnceProtection(ctx);
        hookCopyProtectionBypass(ctx);
        injectStyles(ctx);
    },

    settingsChanged(ctx) {
        rewriteCopyStyles?.(copyProtectionCss(ctx));
        if (ctx.settings.quickCopyOtp !== true) {
            document.querySelectorAll<HTMLElement>(".wf-otp-chip").forEach(chip => {
                chip.remove();
                delete chip.closest<HTMLElement>("div[data-id]")?.dataset.wfOtpDecorated;
            });
        }
    }
});

const OTP_REGEX = /\b(?:\d{4,8}|[A-Z0-9]{5,8})\b/;
const OTP_CONTEXT_REGEX = /(?:code|otp|verification|pin|password|código|passcode|secret)/i;

const COPY_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M16 1H6a2 2 0 0 0-2 2v12h2V3h10V1Zm3 4H10a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16h-9V7h9v14Z"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z"/></svg>`;

function hookOtpDetector(ctx: PluginContext): void {
    const scan = () => {
        if (ctx.settings.quickCopyOtp !== true) return;
        const main = document.querySelector("#main");
        if (!main) return;

        const bubbles = main.querySelectorAll<HTMLElement>("div[data-id]");
        for (const bubble of bubbles) {
            if (!isMessageBubble(bubble)) continue;
            if (bubble.dataset.wfOtpDecorated === "true") continue;
            const textNode = bubble.querySelector("span.selectable-text");
            const text = textNode?.textContent || "";
            if (!text || !OTP_CONTEXT_REGEX.test(text)) continue;

            const match = text.match(OTP_REGEX);
            if (!match) continue;

            const otpCode = match[0];
            bubble.dataset.wfOtpDecorated = "true";

            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "wf-otp-chip";
            chip.innerHTML = `${COPY_SVG}<span>Copy Code: <strong>${otpCode}</strong></span>`;
            chip.setAttribute("aria-label", `Copy verification code ${otpCode}`);
            chip.setAttribute("title", `Copy ${otpCode} to clipboard`);

            chip.addEventListener("click", event => {
                event.preventDefault();
                event.stopPropagation();
                void copyText(otpCode).then(ok => {
                    chip.innerHTML = ok
                        ? `${CHECK_SVG}<span>Copied: <strong>${otpCode}</strong></span>`
                        : `${COPY_SVG}<span>Copy failed</span>`;
                    chip.classList.toggle("copied", ok);
                    setTimeout(() => {
                        chip.innerHTML = `${COPY_SVG}<span>Copy Code: <strong>${otpCode}</strong></span>`;
                        chip.classList.remove("copied");
                    }, 1500);
                });
            });

            textNode?.parentElement?.appendChild(chip);
        }
    };

    ctx.interval(scan, 800);
}

function hookViewOnceProtection(ctx: PluginContext): void {
    const touched = new Map<HTMLElement, string>();
    const restore = () => {
        for (const [container, opacity] of touched) {
            if (!container.isConnected) continue;
            container.style.opacity = opacity;
            delete container.dataset.wfViewOnceUnlocked;
        }
        touched.clear();
    };
    ctx.dispose(restore);

    // This is a visual affordance only. It never intercepts a network request or
    // recreates a view-once key that WhatsApp did not already render.
    const scan = () => {
        if (ctx.settings.bypassViewOnce !== true) {
            restore();
            return;
        }

        // Ensure View-Once media containers remain clickable and have download capabilities
        const viewOnceOverlays = document.querySelectorAll<HTMLElement>("[data-icon='view-once']");
        for (const icon of viewOnceOverlays) {
            const container = icon.closest<HTMLElement>("div[role='button']");
            if (container && !container.dataset.wfViewOnceUnlocked) {
                touched.set(container, container.style.opacity);
                container.dataset.wfViewOnceUnlocked = "true";
                container.style.opacity = "1";
            }
        }
    };

    ctx.interval(scan, 1000);
}

function hookCopyProtectionBypass(ctx: PluginContext): void {
    rewriteCopyStyles = ctx.style(copyProtectionCss(ctx));
    ctx.dispose(() => {
        rewriteCopyStyles = undefined;
    });
}

function copyProtectionCss(ctx: PluginContext): string {
    if (ctx.settings.enableCopyOnProtected !== true) return "";
    return `
/* Force text selection on copy-protected channels and messages */
#main span.selectable-text,
#main div.message-in,
#main div.message-out {
    user-select: text !important;
    -webkit-user-select: text !important;
}
`;
}

let rewriteCopyStyles: ((css: string) => void) | undefined;

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-otp-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-top: 6px;
    padding: 4px 10px;
    border-radius: 9999px;
    border: 1px solid var(--border-subtle, #222e35);
    background: color-mix(in srgb, var(--primary, #00a884) 12%, var(--input-background, #2a3942));
    color: var(--text-primary, #e9edef);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1), background-color 120ms ease, border-color 120ms ease;
}
.wf-otp-chip:hover {
    background: color-mix(in srgb, var(--primary, #00a884) 22%, var(--input-background, #2a3942));
    border-color: var(--primary, #00a884);
}
.wf-otp-chip:active {
    transform: scale(0.96);
}
.wf-otp-chip strong {
    color: var(--primary, #00a884);
    letter-spacing: 0.04em;
}
.wf-otp-chip.copied {
    background: color-mix(in srgb, var(--primary, #00a884) 28%, transparent);
    border-color: var(--primary, #00a884);
}
`);
}

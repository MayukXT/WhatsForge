import { definePlugin, type PluginContext } from "@whatsforge/core";
import { copyText, isMessageBubble } from "../shared/safety";

/**
 * Bypass Message Restrictions.
 *
 * Lifts client-side message restrictions in WhatsApp Web:
 * 1. 1-Click OTP / Verification Code Chip: Auto-detects 4–8 digit auth codes and renders a quick copy chip.
 * 2. Copy-Protected Text: Restores standard text selection and copy actions on restricted channels.
 * 3. Forwarding limits are intentionally not bypassed: WhatsApp applies the
 *    limit in its own forwarding flow and this plugin has no send permission.
 */
export default definePlugin({
    id: "bypass-msg-restrictions",
    name: "Copy tools & verification codes",
    description: "Restore local text selection and copy verification codes from messages.",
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
        ctx.reportFeature?.(
            "Unavailable View Once media",
            "unsupported",
            "This plugin cannot recover hidden or expired media. Media downloads can save an already rendered viewer."
        );
        hookCopyProtectionBypass(ctx);
        injectStyles(ctx);
    },

    settingsChanged(ctx) {
        rewriteCopyStyles?.(copyProtectionCss(ctx));
        if (ctx.settings.quickCopyOtp !== true) clearOtpChips();
    }
});

const OTP_REGEX = /\b(?:\d{3}-\d{3}|\d{4,8}|(?=[A-Z0-9]*\d)[A-Z0-9]{5,8})\b/;
const OTP_CONTEXT_REGEX = /(?:code|otp|verification|pin|password|código|passcode|secret)/i;

const COPY_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M16 1H6a2 2 0 0 0-2 2v12h2V3h10V1Zm3 4H10a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16h-9V7h9v14Z"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M9 16.17 4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z"/></svg>`;

function clearOtpChips(): void {
    document.querySelectorAll<HTMLElement>(".wf-otp-chip").forEach(chip => {
        delete chip.closest<HTMLElement>("div[data-id]")?.dataset.wfOtpDecorated;
        chip.remove();
    });
}

function hookOtpDetector(ctx: PluginContext): void {
    const scannedText = new WeakMap<HTMLElement, string>();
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
        }, 150);
    };

    const bindMainObserver = (main: Element) => {
        if (main === observedMain && mainObserver) return;
        mainObserver?.disconnect();
        observedMain = main;
        if (typeof MutationObserver === "undefined") return;
        mainObserver = new MutationObserver(records => {
            const relevant = records.some(record => {
                const el = record.target instanceof Element ? record.target : record.target.parentElement;
                return !el?.closest("#main footer, #whatsforge-panel-mount, .wf-otp-chip");
            });
            if (relevant) scheduleScan();
        });
        mainObserver.observe(main, { childList: true, subtree: true });
    };

    ctx.dispose(() => {
        clearTimer();
        mainObserver?.disconnect();
        mainObserver = undefined;
        observedMain = null;
        clearOtpChips();
    });

    const scan = () => {
        if (ctx.settings.quickCopyOtp !== true) {
            clearOtpChips();
            return;
        }
        const main = document.querySelector("#main");
        if (!main) {
            mainObserver?.disconnect();
            mainObserver = undefined;
            observedMain = null;
            return;
        }
        bindMainObserver(main);

        const bubbles = main.querySelectorAll<HTMLElement>("div[data-id]");
        for (const bubble of bubbles) {
            if (!isMessageBubble(bubble)) continue;
            const textNode = bubble.querySelector("span.selectable-text");
            const text = textNode?.textContent || "";
            const prev = scannedText.get(bubble);
            const existing = bubble.querySelector(".wf-otp-chip");
            if (prev === text && (!bubble.dataset.wfOtpDecorated || existing)) continue;
            scannedText.set(bubble, text);

            const otpCode = OTP_CONTEXT_REGEX.test(text) ? text.match(OTP_REGEX)?.[0] : undefined;
            if (otpCode && bubble.dataset.wfOtpDecorated === otpCode && existing) continue;
            existing?.remove();
            delete bubble.dataset.wfOtpDecorated;
            if (!otpCode) continue;
            bubble.dataset.wfOtpDecorated = otpCode;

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

    ctx.interval(scan, 2000);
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
    background: color-mix(in srgb, var(--wf-green, var(--WDS-accent, #00a884)) 12%, var(--input-background, #2a3942));
    color: var(--text-primary, #e9edef);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    transition: transform 120ms cubic-bezier(0.16, 1, 0.3, 1), background-color 120ms ease, border-color 120ms ease;
}
.wf-otp-chip:hover {
    background: color-mix(in srgb, var(--wf-green, var(--WDS-accent, #00a884)) 22%, var(--input-background, #2a3942));
    border-color: var(--wf-green, var(--WDS-accent, #00a884));
}
.wf-otp-chip:active {
    transform: scale(0.96);
}
.wf-otp-chip strong {
    color: var(--wf-green, var(--WDS-accent, #00a884));
    letter-spacing: 0.04em;
}
.wf-otp-chip.copied {
    background: color-mix(in srgb, var(--wf-green, var(--WDS-accent, #00a884)) 28%, transparent);
    border-color: var(--wf-green, var(--WDS-accent, #00a884));
}
`);
}

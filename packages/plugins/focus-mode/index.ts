import { definePlugin, type PluginContext } from "@whatsforge/core";
import { isMessageBubble } from "../shared/safety";

/**
 * Focus Mode (Do Not Disturb).
 *
 * Silences all incoming message alerts, notification chimes, and incoming call
 * popups for distraction-free work sessions.
 */
export default definePlugin({
    id: "focus-mode",
    name: "Focus mode",
    description: "Silence incoming message sounds and call popups for distraction-free focus.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "productivity",
    tags: ["focus", "dnd", "do not disturb", "mute", "quiet", "notifications"],
    searchTerms: [
        "focus mode",
        "do not disturb",
        "dnd",
        "mute calls",
        "mute notifications",
        "silence",
        "quiet mode"
    ],
    permissions: ["ui"],

    settings: {
        muteCalls: {
            type: "boolean",
            label: "Mute incoming calls & popups",
            default: true
        },
        muteMessages: {
            type: "boolean",
            label: "Mute message notification chimes",
            default: true
        },
        showIndicator: {
            type: "boolean",
            label: "Show Focus indicator on sidebar",
            default: true
        }
    },

    start(ctx) {
        hookNotificationAudio(ctx);
        hookCallPopups(ctx);
        injectSidebarIndicator(ctx);
        injectStyles(ctx);
    },

    settingsChanged(ctx) {
        if (ctx.settings.muteMessages !== true) restoreFocusAudio?.();
        rewriteCallStyle?.(callPopupCss(ctx));
    }
});

const MOON_ICON_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12.3 2a10 10 0 0 0-1.9 20 10 10 0 0 0 9.8-7.7 7.5 7.5 0 0 1-7.9-12.3Z"/></svg>`;

function hookNotificationAudio(ctx: PluginContext): void {
    const silenced = new Map<HTMLAudioElement, { muted: boolean }>();
    restoreFocusAudio = () => {
        for (const [audio, state] of silenced) {
            if (!audio.isConnected) continue;
            audio.muted = state.muted;
        }
        silenced.clear();
    };
    ctx.dispose(() => {
        restoreFocusAudio?.();
        restoreFocusAudio = undefined;
    });

    // Silence HTMLAudioElement notifications
    ctx.listen(
        document,
        "play",
        event => {
            const audio = event.target;
            if (audio instanceof HTMLAudioElement) {
                if (
                    ctx.settings.muteMessages !== true ||
                    audio.closest("#main") ||
                    isMessageBubble(audio.closest("div[data-id]"))
                )
                    return;
                // Check if this is a short notification sound rather than a voice note
                if (audio.duration && audio.duration < 3) {
                    if (!silenced.has(audio)) silenced.set(audio, { muted: audio.muted });
                    audio.muted = true;
                    audio.pause();
                }
            }
        },
        { capture: true }
    );
}

function hookCallPopups(ctx: PluginContext): void {
    rewriteCallStyle = ctx.style(callPopupCss(ctx));
    ctx.dispose(() => {
        rewriteCallStyle = undefined;
    });
}

function callPopupCss(ctx: PluginContext): string {
    if (ctx.settings.muteCalls !== true) return "";
    // Suppress call modal overlays
    return `
div[data-testid="incoming-call-modal"],
div[data-testid="call-modal"],
div[role="dialog"]:has([data-icon="phone"]) {
    display: none !important;
}
`;
}

let restoreFocusAudio: (() => void) | undefined;
let rewriteCallStyle: ((css: string) => void) | undefined;

function injectSidebarIndicator(ctx: PluginContext): void {
    const scan = () => {
        if (ctx.settings.showIndicator !== true) {
            document.querySelector(".wf-focus-indicator")?.remove();
            return;
        }

        const header = document.querySelector("#side header");
        if (!header || header.querySelector(".wf-focus-indicator")) return;

        const badge = document.createElement("div");
        badge.className = "wf-focus-indicator";
        badge.setAttribute("title", "Focus Mode is Active (Calls and notifications muted)");
        badge.innerHTML = `${MOON_ICON_SVG}<span>Focus</span>`;

        header.querySelector("div:first-child")?.appendChild(badge);
    };

    ctx.interval(scan, 1000);

    ctx.dispose(() => {
        document.querySelector(".wf-focus-indicator")?.remove();
    });
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-focus-indicator {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    margin-left: 10px;
    border-radius: 9999px;
    background: color-mix(in srgb, var(--primary, #00a884) 16%, transparent);
    border: 1px solid var(--primary, #00a884);
    color: var(--primary, #00a884);
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.02em;
    user-select: none;
    animation: wf-focus-pulse 3s infinite ease-in-out;
}
@keyframes wf-focus-pulse {
    0%, 100% { opacity: 0.9; }
    50% { opacity: 0.6; }
}
`);
}

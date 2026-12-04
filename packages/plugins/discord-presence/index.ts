import { definePlugin, type PluginContext, readHostBinding, requestHost } from "@whatsforge/core";
import { safeChatTitle } from "../shared/identity";

/**
 * Default WhatsForge public Discord Application ID is compiled securely into
 * the Windows loader from a private build-time value rather than stored as
 * plaintext in extracted JS plugin files. When `customAppId` is empty (`""`),
 * the loader fills in the compiled built-in ID automatically.
 */
const DISCORD_PRESENCE_BINDING = "__whatsforge_discord_presence";

interface ActiveChatSummary {
    name: string;
    isGroup: boolean;
}

function getActiveChatSummary(ctx: PluginContext): ActiveChatSummary | null {
    const active = (
        ctx.alias("chats") as { ChatCollection?: { getActive?: () => Record<string, unknown> } } | undefined
    )?.ChatCollection?.getActive?.();
    if (!active) return null;
    const isGroup =
        active.isGroup === true ||
        String(
            (active.id as { _serialized?: string; toString?: () => string } | undefined)?._serialized ??
                active.id ??
                ""
        ).endsWith("@g.us");
    const rawTitle = String(active.formattedTitle || active.name || "");
    return {
        name: safeChatTitle(rawTitle),
        isGroup
    };
}

interface PresenceOutcome {
    ok?: boolean;
    status?: string;
    error?: string;
}

function sendPresenceCommand(payload: Record<string, unknown>): Promise<PresenceOutcome> | null {
    const fn = readHostBinding(DISCORD_PRESENCE_BINDING);
    if (!fn) return null;
    try {
        return requestHost(fn, payload, 5_000, "Discord IPC timed out") as Promise<PresenceOutcome>;
    } catch {
        return null;
    }
}

let syncPresenceHandle: (() => void) | undefined;

export default definePlugin({
    id: "discord-presence",
    name: "Discord Presence",
    description:
        "Show your active WhatsApp Desktop status on Discord with full privacy controls and automatic hide when unfocused.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "utility",
    tags: ["discord", "rpc", "presence", "status", "privacy"],
    searchTerms: ["discord presence", "rich presence", "discord status", "playing whatsapp"],
    permissions: ["ui", "chats:read", "native"],
    caveat: "Talks directly to the Discord desktop app running on your PC. Phone numbers are never shared.",

    settings: {
        showActivity: {
            type: "boolean",
            label: "Show WhatsApp activity on Discord",
            hint: "Main toggle for displaying your WhatsApp session in Discord.",
            default: true
        },
        showGroupChatName: {
            type: "boolean",
            label: "Show group chat name",
            hint: "Shows the name of the active group (for example, Reading Design Team).",
            default: true
        },
        showPersonalChatName: {
            type: "boolean",
            label: "Show personal chat name",
            hint: "Shows contact names for 1-on-1 chats. Unsaved phone numbers are always hidden.",
            default: false
        },
        showReadingState: {
            type: "boolean",
            label: "Show whether you’re reading a chat",
            hint: "Displays “Reading <chat>” instead of only “Active on WhatsApp”.",
            default: true
        },
        hideWhenUnfocused: {
            type: "boolean",
            label: "Hide status when WhatsApp isn’t focused",
            hint: "Removes WhatsApp from Discord when you switch windows or minimize, while keeping your session timer running.",
            default: true
        },
        unfocusGraceSeconds: {
            type: "slider",
            label: "Delay before hiding when switching apps",
            hint: "Short wait so quick Alt-Tab switches don’t flicker your status.",
            parent: "hideWhenUnfocused",
            when: v => v.hideWhenUnfocused !== false,
            default: 5,
            min: 0,
            max: 60,
            step: 1,
            unit: "s"
        },
        showElapsedTimer: {
            type: "boolean",
            label: "Show elapsed session timer",
            hint: "Counts total session time continuously even across unfocused pauses.",
            default: true
        },
        customAppId: {
            type: "string",
            label: "Custom Discord App ID (optional)",
            hint: "Leave blank to use the built-in WhatsApp presence ID.",
            placeholder: "Default built-in",
            default: "",
            validate: val =>
                !val || /^\d{17,22}$/.test(val.trim())
                    ? true
                    : "Enter a valid Discord Application ID or leave blank."
        }
    },

    start(ctx) {
        const sessionStartedAt = Math.floor(Date.now() / 1000);
        let stopped = false;
        let isHiddenOrBlurred = false;
        let hideTimer: ReturnType<typeof setTimeout> | undefined;
        let pushTimer: ReturnType<typeof setTimeout> | undefined;
        let lastSentSignature = "";

        const clientId = () => String(ctx.settings.customAppId || "").trim();

        const reportOutcome = (res: PresenceOutcome) => {
            if (stopped) return;
            if (res.ok) {
                ctx.reportFeature("Discord IPC", "ready", "Connected to Discord desktop Rich Presence.");
                return;
            }
            if (res.status === "not-running") {
                ctx.reportFeature(
                    "Discord IPC",
                    "waiting",
                    "Discord desktop app is not running. Waiting to connect…"
                );
            } else if (res.status === "invalid-client-id" || res.status === "missing-client-id") {
                ctx.reportFeature(
                    "Discord IPC",
                    "degraded",
                    res.error || "Invalid or missing Discord Application ID."
                );
            } else if (res.error && res.error !== "Discord IPC timed out") {
                ctx.reportFeature("Discord IPC", "degraded", res.error);
            }
        };

        const clearPresence = () => {
            if (lastSentSignature === "cleared") return;
            lastSentSignature = "cleared";
            void sendPresenceCommand({ action: "clear", clientId: clientId() });
        };

        const syncNow = () => {
            if (stopped) return;
            if (
                ctx.settings.showActivity === false ||
                (ctx.settings.hideWhenUnfocused !== false && isHiddenOrBlurred)
            ) {
                clearPresence();
                return;
            }
            const chat = getActiveChatSummary(ctx);
            const canShowTitle =
                Boolean(chat) &&
                (chat!.isGroup
                    ? ctx.settings.showGroupChatName !== false
                    : ctx.settings.showPersonalChatName === true);
            const details =
                ctx.settings.showReadingState !== false && canShowTitle && chat
                    ? `Reading ${chat.name}`
                    : "Active on WhatsApp Desktop";
            const state =
                ctx.settings.showReadingState !== false && chat && !canShowTitle
                    ? "In a private chat"
                    : undefined;
            const startTimestamp = ctx.settings.showElapsedTimer !== false ? sessionStartedAt : undefined;
            const payload = {
                action: "set",
                clientId: clientId(),
                details,
                ...(state ? { state } : {}),
                ...(startTimestamp ? { startTimestamp } : {})
            };
            const sig = JSON.stringify(payload);
            if (sig === lastSentSignature) return;
            lastSentSignature = sig;
            const pending = sendPresenceCommand(payload);
            if (!pending) {
                lastSentSignature = "";
                ctx.reportFeature(
                    "Discord IPC",
                    "waiting",
                    "Waiting for the WhatsForge tray bridge to connect."
                );
                return;
            }
            void pending.then(res => {
                if (stopped) return;
                if (res && res.ok === false && res.error !== "Discord IPC timed out") {
                    if (lastSentSignature === sig) lastSentSignature = "";
                }
                reportOutcome(res);
            });
        };

        const scheduleSync = (delayMs = 800) => {
            if (stopped) return;
            clearTimeout(pushTimer);
            pushTimer = setTimeout(syncNow, delayMs);
        };

        const onFocusChange = () => {
            const focused =
                (typeof document === "undefined" || document.visibilityState === "visible") &&
                (typeof document === "undefined" ||
                    typeof document.hasFocus !== "function" ||
                    document.hasFocus());
            if (focused) {
                clearTimeout(hideTimer);
                hideTimer = undefined;
                isHiddenOrBlurred = false;
                scheduleSync(150);
            } else {
                const rawGrace = Number(ctx.settings.unfocusGraceSeconds);
                const graceMs = Math.max(0, Number.isFinite(rawGrace) ? rawGrace : 5) * 1000;
                clearTimeout(hideTimer);
                hideTimer = setTimeout(() => {
                    isHiddenOrBlurred = true;
                    syncNow();
                }, graceMs);
            }
        };

        if (typeof document !== "undefined") ctx.listen(document, "visibilitychange", onFocusChange);
        if (typeof window !== "undefined") {
            ctx.listen(window, "focus", onFocusChange);
            ctx.listen(window, "blur", onFocusChange);
            ctx.listen(window, "beforeunload", clearPresence);
        }

        ctx.interval(() => syncNow(), 5000);
        syncNow();

        syncPresenceHandle = () => {
            lastSentSignature = "";
            syncNow();
        };

        ctx.dispose(() => {
            stopped = true;
            syncPresenceHandle = undefined;
            clearTimeout(hideTimer);
            clearTimeout(pushTimer);
            clearPresence();
        });
    },

    settingsChanged() {
        syncPresenceHandle?.();
    }
});

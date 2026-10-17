import {
    blockNotifications,
    definePlugin,
    type PluginContext,
    refreshNotificationPolicy
} from "@whatsforge/core";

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
    caveat: "Uses the current WhatsApp notification and call UI hooks. Check feature status after a WhatsApp update; alerts already displayed may remain.",

    settings: {
        muteCalls: {
            type: "boolean",
            label: "Mute incoming calls & popups",
            default: true
        },
        muteMessages: {
            type: "boolean",
            label: "Mute message sounds and notifications",
            default: true
        },
        showIndicator: {
            type: "boolean",
            label: "Show Focus indicator on sidebar",
            default: true
        }
    },

    start(ctx) {
        ctx.dispose(blockNotifications(() => ctx.settings.muteMessages === true));
        hookNativeNotifications(ctx);
        hookDesktopNotifications(ctx);
        hookCallPopups(ctx);
        injectSidebarIndicator(ctx);
        injectStyles(ctx);
    },

    settingsChanged(ctx) {
        refreshNotificationPolicy();
        rewriteCallStyle?.(callPopupCss(ctx));
    }
});

/** These contracts were checked in the Windows hybrid client's loaded factories. */
function hookNativeNotifications(ctx: PluginContext): void {
    const bindings = new WeakMap<object, Set<string>>();
    const install = (
        target: Record<string, unknown> | undefined,
        method: string,
        mute: () => boolean,
        result: () => unknown
    ): boolean => {
        if (!target || typeof target[method] !== "function") return false;
        const descriptor = Object.getOwnPropertyDescriptor(target, method);
        if (descriptor && !descriptor.writable && !descriptor.configurable) return false;
        const bound = bindings.get(target) ?? new Set<string>();
        bindings.set(target, bound);
        if (!bound.has(method)) {
            ctx.wrap(
                target,
                method,
                (original, ...args) => (mute() ? result() : original(...args)),
                `Focus ${method}`
            );
            bound.add(method);
        }
        return true;
    };
    const messages = () => ctx.settings.muteMessages === true;
    const calls = () => ctx.settings.muteCalls === true;
    const scan = () => {
        const windows = ctx.module?.("WAWebWindowsNotificationHelpers");
        const banner = install(windows, "showMessageNotification", messages, () => undefined);
        install(windows, "playTone", messages, () => undefined);
        const backend = ctx.module?.("WAWebNotificationBackend");
        let messageHooks = 0;
        for (const method of [
            "showMsgNotification",
            "showReactionNotification",
            "showCommentNotification",
            "showPollVoteNotification",
            "showStatusNotification"
        ]) {
            if (install(backend, method, messages, () => Promise.resolve())) messageHooks++;
        }
        const notification = ctx.module?.("WAWebNotificationsCallNotification");
        install(notification, "showCallNotification", calls, () => Promise.resolve());
        install(notification, "showMissedCallNotification", calls, () => Promise.resolve());
        const ringtone = ctx.module?.("WAWebCallRingtone");
        const ring = install(ringtone, "playCallRingtone", calls, () => undefined);
        const mutes = ctx.alias("mutes")?.MuteCollection as Record<string, unknown> | undefined;
        const callBanner = install(mutes, "getGlobalCallNotifications", calls, () => false);
        install(mutes, "getGlobalCallRingtone", calls, () => false);
        const gating = ctx.module?.("WAWebVoipGatingUtils");
        // The host's incoming-call path checks this gate and the call-banner
        // preference separately. Both are needed to suppress its automatic popout.
        const popout = install(gating, "isWinHybridPlusIncomingPopoutEnabled", calls, () => false);
        ctx.reportFeature?.(
            "Message alerts",
            !messages() ? "inactive" : banner && messageHooks ? "ready" : "waiting",
            banner && messageHooks
                ? "Windows notification bridge and message alerts are intercepted."
                : "Waiting for WhatsApp's native notification modules."
        );
        ctx.reportFeature?.(
            "Incoming call alerts",
            !calls() ? "inactive" : ring && callBanner && popout ? "ready" : "waiting",
            ring && callBanner && popout
                ? "Incoming ringing and automatic call popouts are intercepted; active calls are unchanged."
                : "Waiting for WhatsApp's call sound and popout modules."
        );
    };
    scan();
    ctx.interval(scan, 1000);
}

const MOON_ICON_SVG = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12.3 2a10 10 0 0 0-1.9 20 10 10 0 0 0 9.8-7.7 7.5 7.5 0 0 1-7.9-12.3Z"/></svg>`;

function hookDesktopNotifications(ctx: PluginContext): void {
    if (typeof window === "undefined") return;
    const original = window.Notification;
    if (original) {
        const proxy = new Proxy(original, {
            construct(target, args) {
                if (ctx.settings.muteMessages !== true) return Reflect.construct(target, args);
                // The host still owns the notification lifecycle, even when no
                // toast is displayed. A bare EventTarget has no close() method.
                const notification = new EventTarget();
                const options = (args[1] ?? {}) as NotificationOptions;
                return Object.assign(notification, {
                    title: String(args[0] ?? ""),
                    body: options.body ?? "",
                    tag: options.tag ?? "",
                    data: options.data ?? null,
                    onclick: null,
                    onclose: null,
                    onerror: null,
                    onshow: null,
                    close() {
                        /* No native toast was created. */
                    }
                });
            },
            get(target, key) {
                if (key === "requestPermission") return target.requestPermission.bind(target);
                return Reflect.get(target, key, target);
            }
        });
        try {
            window.Notification = proxy;
            ctx.dispose(() => {
                if (window.Notification === proxy) window.Notification = original;
            });
        } catch (err) {
            ctx.log.warn("desktop notifications cannot be intercepted in this build", err);
        }
    }

    if (typeof ServiceWorkerRegistration !== "undefined") {
        const prototype = ServiceWorkerRegistration.prototype;
        if (typeof prototype.showNotification === "function") {
            ctx.wrap(
                prototype as unknown as Record<string, unknown>,
                "showNotification",
                (original, ...args) =>
                    ctx.settings.muteMessages === true ? Promise.resolve() : original(...args)
            );
        }
    }
}

function hookCallPopups(ctx: PluginContext): void {
    rewriteCallStyle = ctx.style(callPopupCss(ctx));
    ctx.dispose(() => {
        rewriteCallStyle = undefined;
    });
}

function callPopupCss(ctx: PluginContext): string {
    if (ctx.settings.muteCalls !== true) return "";
    // Suppress incoming call modal overlays and banners
    return `
div[data-testid="incoming-call"], div[data-testid="incoming-call-banner"] {
    display: none !important;
}
`;
}

let rewriteCallStyle: ((css: string) => void) | undefined;

function injectSidebarIndicator(ctx: PluginContext): void {
    const scan = () => {
        if (ctx.settings.showIndicator !== true) {
            document.querySelector(".wf-focus-indicator")?.remove();
            return;
        }

        const header = document.querySelector("#side header");
        if (!header) return;
        const title = `Focus: message alerts ${ctx.settings.muteMessages === true ? "muted" : "allowed"}; call alerts ${ctx.settings.muteCalls === true ? "muted" : "allowed"}. Check plugin feature status for host support.`;
        const existing = header.querySelector<HTMLElement>(".wf-focus-indicator");
        if (existing) {
            existing.title = title;
            return;
        }

        const badge = document.createElement("div");
        badge.className = "wf-focus-indicator";
        badge.setAttribute("title", title);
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
}
`);
}

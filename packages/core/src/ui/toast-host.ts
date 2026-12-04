/**
 * Quiet floating toast cards for WhatsForge notifications outside the panel.
 * Styled to `design.md` (flat elevated surface, 1px hairline, pill actions).
 */
import { dismissToast, getAlerts, subscribeAlerts, type WhatsForgeAlert } from "../notifications";

const HOST_ID = "whatsforge-toast-host";
const STYLE_ID = "whatsforge-toast-styles";

const TOAST_CSS = `
#${HOST_ID} {
    position: fixed;
    right: 20px;
    bottom: 20px;
    z-index: 9998;
    display: flex;
    flex-direction: column;
    gap: 10px;
    max-width: min(360px, calc(100vw - 40px));
    pointer-events: none;
    font-family: "WhatsApp Sans Var", "WhatsApp Sans", "Segoe UI", system-ui, sans-serif;
}
.wf-toast-card {
    pointer-events: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px 16px;
    border-radius: 18px;
    background: #1b1e20;
    color: #f5f2ec;
    border: 1px solid rgb(255 255 255 / 14%);
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.38);
    animation: wf-toast-enter 160ms cubic-bezier(0.16, 1, 0.3, 1);
}
.wf-toast-card[data-severity="warning"] { border-color: color-mix(in srgb, #f5a623 50%, rgb(255 255 255 / 14%)); }
.wf-toast-card[data-severity="error"] { border-color: color-mix(in srgb, #e53935 55%, rgb(255 255 255 / 14%)); }
.wf-toast-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.wf-toast-title { font-size: 13.5px; font-weight: 600; line-height: 1.3; margin: 0; }
.wf-toast-close {
    flex: none;
    width: 24px;
    height: 24px;
    border-radius: 999px;
    border: 0;
    background: transparent;
    color: #b9b4ac;
    cursor: pointer;
    font-size: 15px;
    line-height: 1;
}
.wf-toast-close:hover { background: rgb(255 255 255 / 10%); color: #f5f2ec; }
.wf-toast-msg { font-size: 12.5px; line-height: 1.4; color: #b9b4ac; margin: 0; }
.wf-toast-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 2px; }
.wf-toast-btn {
    padding: 6px 12px;
    border-radius: 999px;
    border: 1px solid rgb(255 255 255 / 18%);
    background: transparent;
    color: #f5f2ec;
    font: inherit;
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
}
.wf-toast-btn.primary {
    background: #25d366;
    border-color: #25d366;
    color: #0b141a;
}
.wf-toast-btn:hover { filter: brightness(1.06); }
@keyframes wf-toast-enter {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
}
@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
    .wf-toast-card button { transition: transform 120ms cubic-bezier(0.23, 1, 0.32, 1); }
    .wf-toast-card button:not(:focus-visible):active { transform: scale(0.97); transition-duration: 75ms; }
}
@media (prefers-reduced-motion: reduce) { .wf-toast-card { animation: none; } }
`;

let unsubscribe: (() => void) | undefined;

function renderToasts(host: HTMLElement): void {
    const visible = getAlerts()
        .filter(a => !a.dismissedToast)
        .slice(0, 2);
    if (!visible.length) {
        host.replaceChildren();
        return;
    }

    const cards = visible.map((alert: WhatsForgeAlert) => {
        const card = document.createElement("div");
        card.className = "wf-toast-card";
        card.dataset.severity = alert.severity;
        card.setAttribute("role", "status");

        const head = document.createElement("div");
        head.className = "wf-toast-head";
        const title = document.createElement("p");
        title.className = "wf-toast-title";
        title.textContent = alert.title;
        const close = document.createElement("button");
        close.type = "button";
        close.className = "wf-toast-close";
        close.textContent = "×";
        close.setAttribute("aria-label", "Dismiss notification");
        close.addEventListener("click", () => dismissToast(alert.id));
        head.append(title, close);

        const msg = document.createElement("p");
        msg.className = "wf-toast-msg";
        msg.textContent = alert.message;
        card.append(head, msg);

        if (alert.actions.length > 0) {
            const actions = document.createElement("div");
            actions.className = "wf-toast-actions";
            for (const act of alert.actions) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = `wf-toast-btn${act.primary ? " primary" : ""}`;
                btn.textContent = act.label;
                btn.addEventListener("click", () => {
                    dismissToast(alert.id);
                    void act.onClick();
                });
                actions.append(btn);
            }
            card.append(actions);
        }
        return card;
    });

    host.replaceChildren(...cards);
}

export function mountToastHost(): () => void {
    if (typeof document === "undefined") return () => undefined;
    let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
    if (!style) {
        const styleTarget = document.head ?? document.documentElement;
        if (styleTarget) {
            style = document.createElement("style");
            style.id = STYLE_ID;
            style.textContent = TOAST_CSS;
            styleTarget.append(style);
        }
    }

    const ensureHost = (): HTMLElement | null => {
        if (!document.body) return null;
        if (!style && (document.head ?? document.documentElement)) {
            style = document.createElement("style");
            style.id = STYLE_ID;
            style.textContent = TOAST_CSS;
            (document.head ?? document.documentElement).append(style);
        }
        let host = document.getElementById(HOST_ID);
        if (!host) {
            host = document.createElement("div");
            host.id = HOST_ID;
            document.body.append(host);
        }
        return host;
    };

    const sync = () => {
        const host = ensureHost();
        if (host) renderToasts(host);
    };

    let onReady: (() => void) | undefined;
    if (!document.body && typeof document.addEventListener === "function") {
        onReady = () => {
            onReady = undefined;
            sync();
        };
        document.addEventListener("DOMContentLoaded", onReady, { once: true });
    }

    unsubscribe?.();
    unsubscribe = subscribeAlerts(sync);
    sync();

    return () => {
        if (onReady && typeof document.removeEventListener === "function") {
            document.removeEventListener("DOMContentLoaded", onReady);
        }
        unsubscribe?.();
        unsubscribe = undefined;
        document.getElementById(HOST_ID)?.remove();
    };
}

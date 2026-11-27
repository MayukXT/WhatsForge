import type { FocusSessionRecord, PluginContext } from "@whatsforge/core";
import type { FocusEngine, FocusEngineSnapshot } from "./engine";

export const BLACKOUT_ID = "wf-focus-blackout";
export const BREAK_PILL_ID = "wf-focus-break-pill";
export const PRELOCK_TOAST_ID = "wf-focus-prelock-toast";

const RING_RADIUS = 96;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export const BLACKOUT_CSS = `
#${BLACKOUT_ID} {
    position: fixed;
    inset: 0;
    z-index: 2147483640;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px;
    background: var(--WDS-background-elevated-wash-plain, #1d1f1f);
    color: var(--wf-ink, #f5f2ec);
    font-family: "WhatsApp Sans Var", "WhatsApp Sans", "Segoe UI Variable", -apple-system,
        BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-weight: 400;
    user-select: none;
    box-sizing: border-box;
}
#${BLACKOUT_ID} .wf-focus-stage {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 18px;
    max-width: 440px;
    width: 100%;
}
#${BLACKOUT_ID} .wf-focus-eyebrow {
    font-size: 13px;
    line-height: 18px;
    letter-spacing: 0.04em;
    color: var(--wf-muted, #b9b4ac);
    margin: 0;
}
#${BLACKOUT_ID} .wf-focus-ring-wrap {
    position: relative;
    width: 220px;
    height: 220px;
    display: flex;
    align-items: center;
    justify-content: center;
}
#${BLACKOUT_ID} .wf-focus-ring-svg {
    position: absolute;
    inset: 0;
    width: 220px;
    height: 220px;
    transform: rotate(-90deg);
}
#${BLACKOUT_ID} .wf-focus-ring-track {
    fill: none;
    stroke: rgba(255, 255, 255, 0.09);
    stroke-width: 4;
}
#${BLACKOUT_ID} .wf-focus-ring-arc {
    fill: none;
    stroke: var(--wf-accent, #25d366);
    stroke-width: 4;
    stroke-linecap: butt;
    transition: stroke-dashoffset 260ms linear;
}
#${BLACKOUT_ID} .wf-focus-countdown {
    position: relative;
    font-size: 43px;
    line-height: 45px;
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    letter-spacing: -0.02em;
    color: var(--wf-ink, #f5f2ec);
}
#${BLACKOUT_ID} .wf-focus-goal {
    margin: 0;
    font-size: 15px;
    line-height: 22px;
    color: var(--wf-ink, #f5f2ec);
    max-width: 36ch;
    overflow-wrap: anywhere;
}
#${BLACKOUT_ID} .wf-focus-unlock-at {
    margin: 0;
    font-size: 13px;
    line-height: 18px;
    font-variant-numeric: tabular-nums;
    color: var(--wf-muted, #b9b4ac);
}
#${BLACKOUT_ID} .wf-focus-footer {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 10px;
    margin-top: 8px;
}
#${BLACKOUT_ID} .wf-focus-note {
    margin: 0;
    font-size: 12px;
    line-height: 18px;
    color: var(--wf-faint, #918c84);
}
#${BLACKOUT_ID} .wf-focus-pill-btn,
#${BREAK_PILL_ID} .wf-focus-pill-btn,
#${PRELOCK_TOAST_ID} .wf-focus-pill-btn {
    appearance: none;
    background: transparent;
    color: var(--wf-ink, #f5f2ec);
    border: 1px solid rgba(255, 255, 255, 0.28);
    border-radius: 9999px;
    padding: 8px 18px;
    font: inherit;
    font-size: 13px;
    font-weight: 400;
    line-height: 18px;
    cursor: pointer;
    transition: background-color 140ms ease, border-color 140ms ease;
}
#${BLACKOUT_ID} .wf-focus-pill-btn:hover,
#${BREAK_PILL_ID} .wf-focus-pill-btn:hover,
#${PRELOCK_TOAST_ID} .wf-focus-pill-btn:hover {
    background: rgba(255, 255, 255, 0.08);
    border-color: rgba(255, 255, 255, 0.45);
}
#${BLACKOUT_ID} .wf-focus-pill-btn:focus-visible,
#${BREAK_PILL_ID} .wf-focus-pill-btn:focus-visible,
#${PRELOCK_TOAST_ID} .wf-focus-pill-btn:focus-visible {
    outline: 2px solid var(--wf-ink, #f5f2ec);
    outline-offset: 2px;
}
#${BREAK_PILL_ID},
#${PRELOCK_TOAST_ID} {
    position: fixed;
    left: calc(var(--wf-rail-width, 64px) + 16px);
    bottom: 16px;
    z-index: 2147483635;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 14px 10px 18px;
    border-radius: 9999px;
    background: var(--wf-surface, #1b1e20);
    color: var(--wf-ink, #f5f2ec);
    border: 1px solid rgba(255, 255, 255, 0.14);
    font-family: "WhatsApp Sans Var", "WhatsApp Sans", "Segoe UI Variable", -apple-system,
        BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
}
#${PRELOCK_TOAST_ID} {
    border-color: var(--wf-warning-ink, #f4c34e);
}
#${BREAK_PILL_ID} .wf-focus-pill-btn,
#${PRELOCK_TOAST_ID} .wf-focus-pill-btn {
    padding: 5px 12px;
    font-size: 12px;
}
@media (prefers-reduced-motion: reduce) {
    #${BLACKOUT_ID} .wf-focus-ring-arc,
    #${BLACKOUT_ID} .wf-focus-pill-btn {
        transition: none;
    }
}
`;

export function formatCountdown(remainingMs: number): string {
    const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
    const hours = Math.floor(totalSec / 3600);
    const minutes = Math.floor((totalSec % 3600) / 60);
    const seconds = totalSec % 60;
    if (hours > 0) {
        return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    }
    return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function formatClockTime(timestampMs: number): string {
    const date = new Date(timestampMs);
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

function eyebrowFor(session: FocusSessionRecord): string {
    if (session.mode === "pomodoro") {
        if (session.phase === "short_break") return "SHORT BREAK";
        if (session.phase === "long_break") return "LONG BREAK";
        return `POMODORO · CYCLE ${session.cycleIndex} OF ${session.totalCycles}`;
    }
    if (session.mode === "schedule") return "SCHEDULED FOCUS";
    return "FOCUS SESSION";
}

function footerSpecFor(session: FocusSessionRecord): {
    note: string;
    key: string;
    action?: { id: "end-session" | "unlock-break"; label: string };
} {
    if (session.mode === "pomodoro" && session.phase !== "focus") {
        if (session.breakPolicy === "strict-break") {
            return { note: "Strict lock · Stay off WhatsApp during breaks", key: "strict-break" };
        }
        return {
            note: "You can unlock WhatsApp now, or drink water or do light exercise.",
            key: "prompt-break",
            action: { id: "unlock-break", label: "Unlock for this break" }
        };
    }

    if (session.strict) {
        return { note: "Strict lock active · Quit WhatsForge from tray to stop early", key: "strict" };
    }
    return {
        note: "",
        key: "flexible",
        action: { id: "end-session", label: "End session" }
    };
}

interface OverlayElements {
    root: HTMLElement;
    eyebrow: HTMLElement;
    arc: SVGCircleElement;
    countdown: HTMLElement;
    goal: HTMLElement;
    unlockAt: HTMLElement;
    footer: HTMLElement;
}

function buildBlackoutOverlay(): OverlayElements {
    document.getElementById(BLACKOUT_ID)?.remove();

    const root = document.createElement("div");
    root.id = BLACKOUT_ID;
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Focus session active");

    const stage = document.createElement("div");
    stage.className = "wf-focus-stage";

    const eyebrow = document.createElement("p");
    eyebrow.className = "wf-focus-eyebrow";

    const ringWrap = document.createElement("div");
    ringWrap.className = "wf-focus-ring-wrap";

    const svgNs = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNs, "svg");
    svg.setAttribute("class", "wf-focus-ring-svg");
    svg.setAttribute("viewBox", "0 0 220 220");
    svg.setAttribute("aria-hidden", "true");

    const track = document.createElementNS(svgNs, "circle");
    track.setAttribute("class", "wf-focus-ring-track");
    track.setAttribute("cx", "110");
    track.setAttribute("cy", "110");
    track.setAttribute("r", String(RING_RADIUS));

    const arc = document.createElementNS(svgNs, "circle");
    arc.setAttribute("class", "wf-focus-ring-arc");
    arc.setAttribute("cx", "110");
    arc.setAttribute("cy", "110");
    arc.setAttribute("r", String(RING_RADIUS));
    arc.setAttribute("stroke-dasharray", RING_CIRCUMFERENCE.toFixed(2));
    arc.setAttribute("stroke-dashoffset", "0");

    svg.append(track, arc);

    const countdown = document.createElement("div");
    countdown.className = "wf-focus-countdown";

    ringWrap.append(svg, countdown);

    const goal = document.createElement("p");
    goal.className = "wf-focus-goal";
    goal.hidden = true;

    const unlockAt = document.createElement("p");
    unlockAt.className = "wf-focus-unlock-at";

    const footer = document.createElement("div");
    footer.className = "wf-focus-footer";

    stage.append(eyebrow, ringWrap, goal, unlockAt, footer);
    root.append(stage);

    const host = document.documentElement ?? document.body;
    host?.append(root);

    return { root, eyebrow, arc, countdown, goal, unlockAt, footer };
}

function createStatusBanner(
    id: string,
    actionId: string,
    buttonLabel: string,
    onAction: () => void
): { element: HTMLElement; textNode: HTMLElement } {
    document.getElementById(id)?.remove();
    const element = document.createElement("div");
    element.id = id;
    element.setAttribute("role", "status");
    const textNode = document.createElement("span");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "wf-focus-pill-btn";
    button.dataset.wfFocusAction = actionId;
    button.textContent = buttonLabel;
    button.addEventListener("click", onAction);
    element.append(textNode, button);
    (document.body ?? document.documentElement)?.append(element);
    return { element, textNode };
}

export interface FocusBlackoutController {
    render: (snapshot: FocusEngineSnapshot) => void;
    dispose: () => void;
}

export function createFocusBlackout(ctx: PluginContext, engine: FocusEngine): FocusBlackoutController {
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
        return {
            render: () => undefined,
            dispose: () => undefined
        };
    }

    ctx.style(BLACKOUT_CSS);
    const rewriteAppHide = ctx.style("");

    let currentSnapshot: FocusEngineSnapshot = engine.getSnapshot();
    let overlay: OverlayElements | null = null;
    let lastFooterKey = "";
    let breakPill: { element: HTMLElement; textNode: HTMLElement } | null = null;
    let prelockToast: { element: HTMLElement; textNode: HTMLElement } | null = null;

    let watchdog: MutationObserver | undefined;
    let reconciling = false;
    let keydownAttached = false;
    let appHidden = false;
    let prevAppAriaHidden: string | null = null;
    let prevAppInert = false;

    const appElement = (): HTMLElement | null => {
        try {
            return document.querySelector<HTMLElement>("#app");
        } catch {
            return null;
        }
    };

    const setAppInert = (hide: boolean) => {
        const app = appElement();
        if (hide) {
            if (!appHidden) {
                rewriteAppHide("#app { visibility: hidden !important; pointer-events: none !important; }");
                if (app) {
                    prevAppAriaHidden = app.getAttribute("aria-hidden");
                    prevAppInert = Boolean((app as HTMLElement & { inert?: boolean }).inert);
                }
                appHidden = true;
            }
            if (app) {
                app.setAttribute("aria-hidden", "true");
                const el = app as HTMLElement & { inert?: boolean };
                if ("inert" in el) el.inert = true;
                else (app as Element).setAttribute("inert", "");
            }
            return;
        }

        if (!appHidden) return;
        appHidden = false;
        rewriteAppHide("");
        if (app) {
            if (prevAppAriaHidden === null) app.removeAttribute("aria-hidden");
            else app.setAttribute("aria-hidden", prevAppAriaHidden);
            const el = app as HTMLElement & { inert?: boolean };
            if ("inert" in el) el.inert = prevAppInert;
            else if (!prevAppInert) (app as Element).removeAttribute("inert");
        }
    };

    const onKeyDownCapture = (event: Event) => {
        if (!currentSnapshot.blackoutActive) return;
        const ke = event as KeyboardEvent;
        const target = ke.target instanceof HTMLElement ? ke.target : null;
        const insideOverlay = Boolean(overlay && target && overlay.root.contains(target));

        if (ke.key === "Escape") {
            ke.preventDefault();
            ke.stopImmediatePropagation();
            return;
        }

        if (ke.key === "Tab") {
            const buttons = overlay
                ? Array.from(overlay.root.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"))
                : [];
            if (buttons.length === 0) {
                ke.preventDefault();
                ke.stopImmediatePropagation();
                return;
            }
            const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const nextIdx =
                idx < 0
                    ? 0
                    : ke.shiftKey
                      ? (idx - 1 + buttons.length) % buttons.length
                      : (idx + 1) % buttons.length;
            ke.preventDefault();
            ke.stopImmediatePropagation();
            buttons[nextIdx]?.focus();
            return;
        }

        if (ke.ctrlKey || ke.metaKey || ke.altKey) {
            ke.preventDefault();
            ke.stopImmediatePropagation();
            return;
        }

        if (insideOverlay && (ke.key === "Enter" || ke.key === " ")) {
            return;
        }

        if (!insideOverlay) {
            ke.preventDefault();
            ke.stopImmediatePropagation();
        }
    };

    const attachKeyBlocker = () => {
        if (keydownAttached) return;
        if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
            window.addEventListener("keydown", onKeyDownCapture, true);
            keydownAttached = true;
        } else if (typeof document.addEventListener === "function") {
            document.addEventListener("keydown", onKeyDownCapture, true);
            keydownAttached = true;
        }
    };

    const detachKeyBlocker = () => {
        if (!keydownAttached) return;
        keydownAttached = false;
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
            window.removeEventListener("keydown", onKeyDownCapture, true);
        } else if (typeof document.removeEventListener === "function") {
            document.removeEventListener("keydown", onKeyDownCapture, true);
        }
    };

    const ensureOverlayDOM = () => {
        if (overlay?.root.isConnected && overlay.root.parentElement === document.documentElement) {
            overlay.root.hidden = false;
            overlay.root.style.display = "flex";
            overlay.root.style.visibility = "visible";
            overlay.root.style.opacity = "1";
            return;
        }
        overlay = buildBlackoutOverlay();
        lastFooterKey = "";
    };

    const removeOverlayDOM = () => {
        overlay?.root.remove();
        overlay = null;
        lastFooterKey = "";
    };

    const startWatchdog = () => {
        if (watchdog || typeof MutationObserver === "undefined" || !document.documentElement) return;
        try {
            watchdog = new MutationObserver(() => {
                if (reconciling || !currentSnapshot.blackoutActive) return;
                const root = overlay?.root;
                const tampered =
                    !root?.isConnected ||
                    root.hidden ||
                    root.style.display === "none" ||
                    root.style.visibility === "hidden" ||
                    root.style.opacity === "0";
                const app = appElement();
                const appTampered = Boolean(app && app.getAttribute("aria-hidden") !== "true");
                if (tampered || appTampered) {
                    reconciling = true;
                    try {
                        render(currentSnapshot);
                    } finally {
                        reconciling = false;
                    }
                }
            });
            watchdog.observe(document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ["style", "class", "hidden", "aria-hidden", "inert"]
            });
        } catch {
            watchdog = undefined;
        }
    };

    const stopWatchdog = () => {
        watchdog?.disconnect();
        watchdog = undefined;
    };

    const updateOverlayContent = (session: FocusSessionRecord, snapshot: FocusEngineSnapshot) => {
        if (!overlay) return;
        overlay.eyebrow.textContent = eyebrowFor(session);
        overlay.countdown.textContent = formatCountdown(snapshot.remainingMs);

        const ratio = Math.max(0, Math.min(1, snapshot.remainingMs / Math.max(1, snapshot.totalMs)));
        const offset = RING_CIRCUMFERENCE * (1 - ratio);
        overlay.arc.setAttribute("stroke-dashoffset", offset.toFixed(2));

        if (session.label.trim().length > 0) {
            overlay.goal.textContent = session.label;
            overlay.goal.hidden = false;
        } else {
            overlay.goal.textContent = "";
            overlay.goal.hidden = true;
        }
        overlay.unlockAt.textContent = `Unlocks at ${formatClockTime(session.endsAt)}`;

        const spec = footerSpecFor(session);
        if (spec.key !== lastFooterKey) {
            lastFooterKey = spec.key;
            overlay.footer.replaceChildren();
            if (spec.note) {
                const note = document.createElement("p");
                note.className = "wf-focus-note";
                note.textContent = spec.note;
                overlay.footer.append(note);
            }
            if (spec.action) {
                const actionId = spec.action.id;
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "wf-focus-pill-btn";
                btn.dataset.wfFocusAction = actionId;
                btn.textContent = spec.action.label;
                btn.addEventListener("click", () => {
                    if (actionId === "unlock-break") engine.unlockForBreak();
                    else if (actionId === "end-session") engine.stopSession(false);
                });
                overlay.footer.append(btn);
            }
        }
    };

    const syncBreakPill = (snapshot: FocusEngineSnapshot) => {
        if (!snapshot.sessionRunning || snapshot.blackoutActive || !snapshot.session) {
            breakPill?.element.remove();
            breakPill = null;
            return;
        }
        if (!breakPill?.element.isConnected) {
            breakPill = createStatusBanner(BREAK_PILL_ID, "relock-break", "Re-lock", () => {
                engine.relockBreak();
            });
        }
        breakPill.textNode.textContent = `Break · ${formatCountdown(snapshot.remainingMs)}`;
    };

    const syncPrelockToast = (snapshot: FocusEngineSnapshot) => {
        const warning = snapshot.pendingScheduleWarning;
        if (!warning || snapshot.blackoutActive) {
            prelockToast?.element.remove();
            prelockToast = null;
            return;
        }
        if (!prelockToast?.element.isConnected) {
            prelockToast = createStatusBanner(PRELOCK_TOAST_ID, "skip-schedule-today", "Skip today", () => {
                if (currentSnapshot.pendingScheduleWarning) {
                    engine.skipScheduleToday(currentSnapshot.pendingScheduleWarning.scheduleId);
                }
            });
        }
        prelockToast.textNode.textContent = `Focus schedule starts in ${warning.secondsRemaining}s — ${warning.label}`;
    };

    const render = (snapshot: FocusEngineSnapshot) => {
        currentSnapshot = snapshot;

        if (snapshot.blackoutActive && snapshot.session) {
            reconciling = true;
            try {
                setAppInert(true);
                ensureOverlayDOM();
                attachKeyBlocker();
                startWatchdog();
                updateOverlayContent(snapshot.session, snapshot);
            } finally {
                reconciling = false;
            }
        } else {
            stopWatchdog();
            detachKeyBlocker();
            setAppInert(false);
            removeOverlayDOM();
        }

        syncBreakPill(snapshot);
        syncPrelockToast(snapshot);
    };

    const dispose = () => {
        stopWatchdog();
        detachKeyBlocker();
        setAppInert(false);
        removeOverlayDOM();
        breakPill?.element.remove();
        breakPill = null;
        prelockToast?.element.remove();
        prelockToast = null;
    };

    return { render, dispose };
}

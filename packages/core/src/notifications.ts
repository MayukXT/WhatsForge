/**
 * Central in-page notification and warning feed for WhatsForge.
 *
 * Powers the numbered red indicator on the WhatsForge sidebar button, quiet
 * floating toast cards, and the alert banner inside the settings panel so
 * important events (storage warnings, available updates, failed saves, broken
 * custom plugins) never happen silently.
 */
import { log } from "./log";

export type AlertSeverity = "info" | "warning" | "error";

export interface AlertAction {
    readonly id: string;
    readonly label: string;
    readonly primary?: boolean;
    readonly onClick: () => void | Promise<void>;
}

export interface AlertInput {
    readonly id: string;
    readonly severity?: AlertSeverity;
    readonly title: string;
    readonly message: string;
    readonly actions?: readonly AlertAction[];
    readonly toast?: boolean;
}

export interface WhatsForgeAlert {
    readonly id: string;
    readonly severity: AlertSeverity;
    readonly title: string;
    readonly message: string;
    readonly actions: readonly AlertAction[];
    readonly createdAt: number;
    readonly dismissedToast: boolean;
}

const HOST_ALERT_SYMBOL = Symbol.for("whatsforge.alert");

const alerts = new Map<string, WhatsForgeAlert>();
const listeners = new Set<() => void>();
let bridgeInstalled = false;

function notify(): void {
    for (const listener of listeners) {
        try {
            listener();
        } catch (err) {
            log.error("alerts", "alert listener failed", err);
        }
    }
}

export function pushAlert(input: AlertInput): void {
    if (!input.id || !input.title) return;
    const prev = alerts.get(input.id);
    const sameCopy = prev && prev.title === input.title && prev.message === input.message;
    alerts.set(input.id, {
        id: input.id,
        severity: input.severity ?? "info",
        title: input.title,
        message: input.message,
        actions: input.actions ?? [],
        createdAt: prev?.createdAt ?? Date.now(),
        dismissedToast: sameCopy ? prev.dismissedToast : input.toast === false
    });
    notify();
}

export function dismissToast(id: string): void {
    const existing = alerts.get(id);
    if (!existing || existing.dismissedToast) return;
    alerts.set(id, { ...existing, dismissedToast: true });
    notify();
}

export function clearAlert(id: string): void {
    if (alerts.delete(id)) {
        notify();
    }
}

export function getAlerts(): WhatsForgeAlert[] {
    return [...alerts.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export function getActiveAlertCount(): number {
    return alerts.size;
}

export function getWarningAlertCount(): number {
    let count = 0;
    for (const alert of alerts.values()) {
        if (alert.severity === "warning" || alert.severity === "error") {
            count++;
        }
    }
    return count;
}

export function subscribeAlerts(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function initAlertBridge(): void {
    if (bridgeInstalled) return;
    bridgeInstalled = true;
    const g = globalThis as Record<PropertyKey, unknown>;
    g[HOST_ALERT_SYMBOL] = (raw: unknown) => {
        if (!raw || typeof raw !== "object") return;
        const item = raw as { id?: unknown; severity?: unknown; title?: unknown; message?: unknown };
        if (typeof item.title !== "string" || typeof item.message !== "string") return;
        const severity: AlertSeverity =
            item.severity === "error" || item.severity === "warning" ? item.severity : "info";
        pushAlert({
            id: typeof item.id === "string" && item.id ? item.id : `host-${Date.now()}`,
            severity,
            title: item.title,
            message: item.message,
            toast: true
        });
    };
}

/** Test-only helper. */
export function resetAlertsForTests(): void {
    alerts.clear();
    listeners.clear();
    bridgeInstalled = false;
}

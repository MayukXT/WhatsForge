/** Shared message-alert policy; preview/user-initiated media is deliberately separate. */
const blockers = new Set<() => boolean>();
const listeners = new Set<() => void>();

export function notificationsBlocked(): boolean {
    for (const blocked of blockers) {
        try {
            if (blocked()) return true;
        } catch {
            // Isolate faulty blockers so one bad check doesn't silence every plugin notification.
        }
    }
    return false;
}

export function refreshNotificationPolicy(): void {
    for (const listener of listeners) {
        try {
            listener();
        } catch {
            /* Subscribers are isolated. */
        }
    }
}

export function blockNotifications(blocked: () => boolean): () => void {
    blockers.add(blocked);
    refreshNotificationPolicy();
    return () => {
        blockers.delete(blocked);
        refreshNotificationPolicy();
    };
}

export function onNotificationPolicyChange(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function isRecentIncoming(
    message: Record<string, unknown>,
    enabledAt: number,
    now = Date.now()
): boolean {
    if (message.isNewMsg === false) return false;
    const time = Number(message.t ?? message.timestamp);
    if (Number.isFinite(time) && time > 0) {
        const timestamp = time < 1e12 ? time * 1000 : time;
        return timestamp >= enabledAt - 5000 && timestamp >= now - 300_000 && timestamp <= now + 300_000;
    }
    return message.isNewMsg === true;
}

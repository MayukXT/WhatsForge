export const DEV = __WF_DEV__;

/** Replaced by build.mjs with a hash of the built bundle. */
export const BUILD_ID = "__WF_BUILD_ID__";

const PREFIX = "%c WhatsForge ";
const STYLE = "background:#1b1e20;color:#25d366;border-radius:999px;font-weight:600";

export type LogLevel = "info" | "warn" | "error" | "debug";

export interface LogEntry {
    readonly id: number;
    readonly time: number;
    readonly level: LogLevel;
    readonly scope: string;
    readonly message: string;
}

export const LOG_HISTORY_LIMIT = 80;
const history: LogEntry[] = [];
let nextId = 0;
const listeners = new Set<() => void>();

export function subscribeLogs(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

const con = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console)
};

function printable(value: unknown): string {
    if (value instanceof Error) return value.message || value.name;
    if (typeof value === "string") return value;
    if (value === undefined) return "undefined";
    if (value === null) return "null";
    try {
        const json = JSON.stringify(value);
        return json === undefined ? String(value) : json;
    } catch {
        return String(value);
    }
}

function emit(level: LogLevel, scope: string, args: unknown[]) {
    history.push({
        id: ++nextId,
        time: Date.now(),
        level,
        scope,
        message: args.map(printable).join(" ").slice(0, 320)
    });
    if (history.length > LOG_HISTORY_LIMIT) history.splice(0, history.length - LOG_HISTORY_LIMIT);
    for (const listener of [...listeners]) {
        try {
            listener();
        } catch {
            // Keep UI log subscribers isolated from application execution.
        }
    }

    // Console access goes through a saved reference: plugins and WhatsApp both
    // touch console, and a broken console must not take core down with it.
    try {
        con[level === "info" || level === "debug" ? "log" : level](
            `${PREFIX}%c${scope}`,
            STYLE,
            "color:#8696a0",
            ...args
        );
    } catch {
        // Nothing sensible left to do if console itself is gone.
    }
}

export function recentLogs(limit = 40): readonly LogEntry[] {
    const safeLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 40;
    return history.slice(Math.max(0, history.length - safeLimit));
}

export const log = {
    info: (scope: string, ...args: unknown[]) => emit("info", scope, args),
    warn: (scope: string, ...args: unknown[]) => emit("warn", scope, args),
    error: (scope: string, ...args: unknown[]) => emit("error", scope, args),
    /** Noisy detail that only helps while developing. */
    debug: (scope: string, ...args: unknown[]) => {
        if (DEV) emit("debug", scope, args);
    }
};

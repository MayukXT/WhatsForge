declare const __WF_DEV__: boolean;

export const DEV = __WF_DEV__;

/** Replaced by build.mjs with a hash of the built bundle. */
export const BUILD_ID = "__WF_BUILD_ID__";

const PREFIX = "%c WhatsForge ";
const STYLE = "background:#00a884;color:#fff;border-radius:3px;font-weight:600";

const con = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console)
};

function emit(method: "log" | "warn" | "error", scope: string, args: unknown[]) {
    // Console access goes through a saved reference: plugins and WhatsApp both
    // touch console, and a broken console must not take core down with it.
    try {
        con[method](`${PREFIX}%c${scope}`, STYLE, "color:#8696a0", ...args);
    } catch {
        // Nothing sensible left to do if console itself is gone.
    }
}

export const log = {
    info: (scope: string, ...args: unknown[]) => emit("log", scope, args),
    warn: (scope: string, ...args: unknown[]) => emit("warn", scope, args),
    error: (scope: string, ...args: unknown[]) => emit("error", scope, args),
    /** Noisy detail that only helps while developing. */
    debug: (scope: string, ...args: unknown[]) => {
        if (DEV) emit("log", scope, args);
    }
};

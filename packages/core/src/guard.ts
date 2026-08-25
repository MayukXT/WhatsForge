import { DEV, log } from "./log";

/**
 * Runs `fn` and never lets it throw outward.
 *
 * This is not defensive politeness. WhatsApp Web wraps its own code in Meta's
 * ErrorGuard and reports what it catches upstream, so an exception escaping our
 * code both breaks whatever WhatsApp was doing and generates telemetry on
 * Meta's side attributed to a module name. Every boundary where our code is
 * entered from WhatsApp's goes through here.
 *
 * In development it re-throws after logging, because a swallowed bug during
 * development is a bug you ship.
 */
export function guarded<A extends unknown[], R>(
    scope: string,
    fn: (...args: A) => R,
    fallback?: (...args: A) => R
): (...args: A) => R | undefined {
    return function (this: unknown, ...args: A) {
        try {
            return fn.apply(this, args);
        } catch (err) {
            log.error(scope, err);
            if (DEV) throw err;
            return fallback ? fallback.apply(this, args) : undefined;
        }
    };
}

/** One-shot variant for boot steps: reports and returns whether it worked. */
export function attempt(scope: string, fn: () => void): boolean {
    try {
        fn();
        return true;
    } catch (err) {
        log.error(scope, err);
        if (DEV) throw err;
        return false;
    }
}

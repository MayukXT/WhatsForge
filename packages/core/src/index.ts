/**
 * Entry point. This runs at document_start, before WhatsApp's own bundle, and
 * the first thing that matters is taking ownership of `__d`. Being even one
 * module late means that module is invisible to us for the life of the page.
 */
import { attempt } from "./guard";
import { activeHooks, hookCount, unhookAll, wrap } from "./hooks/engine";
import { BUILD_ID, DEV, log } from "./log";
import { ALIASES } from "./modules/aliases";
import { describe, type Find, lazy, resolve } from "./modules/find";
import { allRecords, install, isInstalled, moduleCount, onDefine } from "./modules/registry";
import { react } from "./ui/host";
import { mount, mounted, unmount } from "./ui/rail";

/**
 * Re-injection guard.
 *
 * The loader re-sends the bundle on every navigation, and a stale reconnect can
 * deliver it twice to the same document. Installing twice would double every
 * listener, which is exactly how the predecessor project ended up logging each
 * message two or three times. A registered symbol is used instead of a named
 * property so we do not show up in `Object.keys(window)`.
 */
const INSTALLED = Symbol.for("whatsforge.core");

type Global = Record<PropertyKey, unknown>;

function boot(): void {
    const global = window as unknown as Global;
    if (global[INSTALLED]) {
        log.warn("core", "already installed in this document — ignoring the second copy");
        return;
    }
    global[INSTALLED] = BUILD_ID;

    install();
    log.info("core", `${BUILD_ID}${DEV ? " (dev)" : ""} attached`);

    // The rail entry waits for its anchor module, so this returns immediately and
    // the button appears when WhatsApp gets round to building the sidebar.
    mount();

    if (!DEV) return;

    // Only in development. A named global is a fingerprint WhatsApp's own code
    // could read, and there is no reason for a shipped build to carry one.
    global.__whatsforge = {
        buildId: BUILD_ID,
        isInstalled,
        moduleCount,
        onDefine,
        aliases: ALIASES,
        find: (find: Find) => resolve(find),
        describe,
        lazy,
        names: (pattern?: string) => {
            const test = pattern ? new RegExp(pattern, "i") : undefined;
            const out: string[] = [];
            for (const record of allRecords()) {
                if (!test || test.test(record.name)) out.push(record.name);
            }
            return out.sort();
        },
        source: (name: string) => {
            for (const record of allRecords()) {
                if (record.name === name) return record.source;
            }
            return undefined;
        },
        hooks: { wrap, unhookAll, activeHooks, hookCount },
        ui: { react, rail: { mount, unmount, mounted } }
    };
}

attempt("boot", boot);

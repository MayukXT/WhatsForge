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
import { initAlertBridge } from "./notifications";
import { all, get, initPlugins, isRunning, riskOf, toggle } from "./plugins";
import { flushHostStateSync, hydrateFromHostState } from "./state/host-bridge";
import { settingsStore } from "./state/settings";
import { react, reactDom } from "./ui/host";
import { mount, mounted, syncPanelMount, unmount } from "./ui/rail";
import { applyTheme, initTheme } from "./ui/theme";
import { mountToastHost } from "./ui/toast-host";
import { initUpdaterUi, refreshUpdateInfo } from "./updater";

/**
 * Re-injection guard.
 *
 * The loader re-sends the bundle on every navigation, and a stale reconnect can
 * deliver it twice to the same document. Installing twice would double every
 * listener and fire each handler multiple times. A registered symbol is used instead of a named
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
    try {
        install();
        log.info("core", `${BUILD_ID}${DEV ? " (dev)" : ""} attached`);
    } catch (err) {
        log.error("core.install", err);
    }

    // Hydrate from the native host vault before plugins or themes boot so
    // post-logout restores and strict Focus Lock engage prior to first paint.
    try {
        const res = hydrateFromHostState();
        if (res.hydrated) settingsStore.reloadFromStorage();
        else if (res.needsInitialUpload) flushHostStateSync(settingsStore.get());
    } catch (err) {
        log.error("core.hostHydrate", err);
    }

    // Before mount(): the panel reads the registry to build its plugin list, and a
    // plugin that contributes to the rail needs to have registered by then.
    try {
        initPlugins();
    } catch (err) {
        log.error("core.initPlugins", err);
    }

    // Theme variables go on before WhatsApp paints, so a non-default preset does
    // not flash the stock colours first.
    try {
        initTheme();
    } catch (err) {
        log.error("core.initTheme", err);
    }

    // The rail entry waits for its anchor module, so this returns immediately and
    // the button appears when WhatsApp gets round to building the sidebar.
    try {
        mount();
    } catch (err) {
        log.error("core.mount", err);
    }

    // Picks up whatever the loader left on `window` about a newer release. Core
    // never asks GitHub itself — the page's connect-src refuses it, and the
    // refusal is reported into WhatsApp's own error channel. See updater.ts.
    try {
        initAlertBridge();
        initUpdaterUi();
        refreshUpdateInfo();
        mountToastHost();
    } catch (err) {
        log.error("core.refreshUpdateInfo", err);
    }
    const diagnostics = {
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
        plugins: { all, get, isRunning, toggle, riskOf },
        settings: settingsStore,
        ui: {
            react,
            reactDom,
            rail: { mount, unmount, mounted, syncPanelMount },
            applyTheme
        }
    };
    const syncDiagnostics = () => {
        if (DEV || settingsStore.getGeneral().developerMode) global.__whatsforge = diagnostics;
        else if (global.__whatsforge === diagnostics) delete global.__whatsforge;
    };
    syncDiagnostics();
    settingsStore.subscribe(syncDiagnostics);
}

attempt("boot", boot);

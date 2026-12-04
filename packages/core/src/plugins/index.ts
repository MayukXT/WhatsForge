/**
 * Registers the compiled-in plugins and honours the master switch.
 *
 * The plugin list is generated at build time from the folders under
 * `packages/plugins/` — there is no hand-maintained array to forget
 * to update.
 */
import discovered from "virtual:whatsforge-plugins";
import { log } from "../log";
import { settingsStore } from "../state/settings";
import { initDiskPlugins, isDiskPluginsManaged } from "./disk";
import { all, isEnabled, isRunning, optionsChanged, register, start, stop, stopAll } from "./manager";
import type { PluginDef } from "./types";

let subscribed = false;
let previous = new Map<
    string,
    { enabled: boolean; wasRunning: boolean; options: Record<string, unknown>; def: PluginDef }
>();

function reconcile(): void {
    const master = settingsStore.getGeneral().enabled;
    const next = new Map(
        all().map(({ def }) => [
            def.id,
            {
                enabled: master && isEnabled(def.id),
                wasRunning: isRunning(def.id),
                def,
                options: JSON.parse(JSON.stringify(settingsStore.getPluginOptions(def.id))) as Record<
                    string,
                    unknown
                >
            }
        ])
    );
    const before = previous;
    previous = next;
    if (!master) {
        stopAll();
        return;
    }
    for (const [id, state] of next) {
        if (!state.enabled && before.get(id)?.enabled) stop(id);
    }
    for (const [id, state] of next) {
        if (!state.enabled) continue;
        const old = before.get(id);
        if (!old?.enabled || old.def !== state.def || (old.wasRunning && !isRunning(id))) start(id);
        else {
            const keys = new Set([...Object.keys(old.options), ...Object.keys(state.options)]);
            const changed = [...keys].filter(
                key => JSON.stringify(old.options[key]) !== JSON.stringify(state.options[key])
            );
            if (changed.length) optionsChanged(id, changed);
        }
    }
}

export function initPlugins(): void {
    if (subscribed) return;
    subscribed = true;
    initDiskPlugins(reconcile);
    if (!isDiskPluginsManaged()) {
        for (const def of discovered) register(def, { origin: "builtin" });
    }
    log.info("plugin", `${all().length} plugins registered`);

    reconcile();
    settingsStore.subscribe(reconcile);
}

/** For the developer panel: start a plugin without changing the saved choice. */
export function startWithoutSaving(id: string): void {
    if (!isEnabled(id)) start(id);
}

export {
    getDiskPluginErrors,
    getOpenPluginsBridge,
    getRefreshPluginsBridge,
    initDiskPlugins,
    isDiskPluginsManaged,
    resetDiskPluginState,
    syncDiskPlugins
} from "./disk";
export * from "./manager";
export * from "./permissions";
export * from "./types";

/**
 * Registers the compiled-in plugins and honours the master switch.
 *
 * The plugin list is generated at build time from the folders under
 * `packages/plugins/` (ADR 0003) — there is no hand-maintained array to forget
 * to update.
 */
import discovered from "virtual:whatsforge-plugins";
import { log } from "../log";
import { settingsStore } from "../state/settings";
import { all, isEnabled, register, start, startEnabled, stopAll } from "./manager";

let masterWasOn: boolean | undefined;

export function initPlugins(): void {
    for (const def of discovered) register(def);
    log.info("plugin", `${all().length} plugins registered`);

    masterWasOn = settingsStore.getGeneral().enabled;
    startEnabled();

    // The store notifies on every change, including plugin toggles, so this acts
    // on the transition rather than the value — otherwise switching one plugin on
    // would restart every other plugin with it.
    settingsStore.subscribe(config => {
        const on = config.general.enabled;
        if (on === masterWasOn) return;
        masterWasOn = on;
        if (on) startEnabled();
        else stopAll();
        log.info("plugin", on ? "master switch on" : "master switch off — everything stopped");
    });
}

/** For the developer panel: start a plugin without changing the saved choice. */
export function startWithoutSaving(id: string): void {
    if (!isEnabled(id)) start(id);
}

export * from "./manager";
export * from "./permissions";
export * from "./types";

/** General settings and the Windows startup handoff. */
import { readHostBinding } from "../../../state/host-bridge";
import { settingsStore } from "../../../state/settings";
import { h, type Node } from "../../host";
import { ResetSettings, SettingRow, SettingsHeader } from "./SettingsSections";

export interface GeneralViewProps {
    onUpdate?: (() => void) | undefined;
}

const STARTUP_GLOBAL_KEY = Symbol.for("whatsforge.startup");
const STARTUP_UPDATED_KEY = Symbol.for("whatsforge.startup.updated");
const SET_MANAGED_STARTUP_BINDING = "__whatsforge_set_managed_startup";

interface LoaderStartupState {
    managed?: boolean;
    autostart?: boolean;
    whatsappAutostart?: string;
    error?: string | null;
}

function getStartupState(): LoaderStartupState | undefined {
    const raw = (globalThis as Record<symbol, unknown>)[STARTUP_GLOBAL_KEY];
    return raw && typeof raw === "object" ? (raw as LoaderStartupState) : undefined;
}

function SwitchRow(
    id: string,
    title: string,
    description: Node,
    checked: boolean,
    change: (on: boolean) => void,
    disabled = false
): Node {
    return SettingRow(
        title,
        description,
        h(
            "label",
            { className: `wf-switch${disabled ? " is-disabled" : ""}` },
            h("input", {
                id,
                type: "checkbox",
                "aria-label": title,
                "aria-describedby": `${id}-hint`,
                checked,
                disabled,
                onChange: (e: { target: { checked: boolean } }) => change(e.target.checked)
            }),
            h("span", { className: "wf-slider" })
        ),
        id
    );
}

export function GeneralView(props?: GeneralViewProps): Node {
    const general = settingsStore.getGeneral();
    const update = () => props?.onUpdate?.();
    const startupState = getStartupState();
    const setManaged = readHostBinding(SET_MANAGED_STARTUP_BINDING);
    (globalThis as Record<symbol, unknown>)[STARTUP_UPDATED_KEY] = update;

    return h(
        "div",
        { className: "wf-general-view wf-settings-view" },
        SettingsHeader("General", "Choose when WhatsForge runs and how it starts."),
        h(
            "div",
            { className: "wf-group-card wf-master-setting" },
            SwitchRow(
                "wf-general-enabled",
                "Enable WhatsForge",
                "Run your enabled plugins. You can still use settings and Appearance while paused.",
                general.enabled,
                enabled => {
                    settingsStore.updateGeneral({ enabled });
                    update();
                }
            )
        ),
        h(
            "section",
            null,
            h("h3", { className: "wf-settings-heading" }, "Windows startup"),
            h(
                "div",
                { className: "wf-group-card" },
                SwitchRow(
                    "wf-general-startup",
                    "Manage WhatsApp startup at sign-in",
                    h(
                        "span",
                        null,
                        h("span", { className: "wf-setting-vital" }, "Please keep this enabled"),
                        " Start WhatsForge first, then open WhatsApp. Disables WhatsApp’s own startup and background wakeups so your plugins load cleanly every time.",
                        !setManaged
                            ? h(
                                  "span",
                                  { className: "wf-setting-note" },
                                  "Requires the installed WhatsForge loader."
                              )
                            : null,
                        startupState?.error
                            ? h(
                                  "span",
                                  { className: "wf-setting-error", role: "alert" },
                                  `Could not update startup. ${startupState.error}`
                              )
                            : null
                    ),
                    Boolean(startupState?.managed),
                    checked => {
                        if (!setManaged) return;
                        const current = getStartupState() ?? {};
                        current.managed = checked;
                        current.error = null;
                        (globalThis as Record<symbol, unknown>)[STARTUP_GLOBAL_KEY] = current;
                        setManaged(checked ? "true" : "false");
                        update();
                    },
                    !setManaged
                )
            )
        ),
        h(
            "section",
            null,
            h("h3", { className: "wf-settings-heading" }, "Developer tools"),
            h(
                "div",
                { className: "wf-group-card" },
                SwitchRow(
                    "wf-general-developer",
                    "Developer mode",
                    h(
                        "span",
                        null,
                        "Inspect the module registry in the console with ",
                        h("code", null, "__whatsforge"),
                        "."
                    ),
                    general.developerMode,
                    developerMode => {
                        settingsStore.updateGeneral({ developerMode });
                        update();
                    }
                )
            )
        ),
        ResetSettings(update)
    );
}

/**
 * General: platform switches and the factory reset.
 */
import { settingsStore } from "../../../state/settings";
import { h, type Node } from "../../host";

export interface GeneralViewProps {
    onUpdate?: (() => void) | undefined;
}

function SwitchRow(props: {
    title: string;
    description: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
    titleClass?: string | undefined;
}): Node {
    return h(
        "div",
        { className: "wf-group-row wf-opt-row" },
        h(
            "div",
            { className: "wf-opt-text" },
            h(
                "span",
                { className: `wf-plugin-name${props.titleClass ? ` ${props.titleClass}` : ""}` },
                props.title
            ),
            h("p", { className: "wf-plugin-desc" }, props.description)
        ),
        h(
            "label",
            { className: "wf-switch" },
            h("input", {
                type: "checkbox",
                "aria-label": props.title,
                checked: props.checked,
                onChange: (e: { target: { checked: boolean } }) => props.onChange(e.target.checked)
            }),
            h("span", { className: "wf-slider" })
        )
    );
}

export function GeneralView(props?: GeneralViewProps): Node {
    const general = settingsStore.getGeneral();
    const update = () => props?.onUpdate?.();

    return h(
        "div",
        { className: "wf-general-view" },
        h(
            "div",
            { className: "wf-content-header" },
            h(
                "div",
                null,
                h("h2", null, "General"),
                h("p", null, "Platform behaviour, privacy guards, and navigation.")
            )
        ),

        h("h3", { className: "wf-section-title" }, "Platform"),
        h(
            "div",
            { className: "wf-group-card wf-stagger" },
            SwitchRow({
                title: "Enable WhatsForge",
                description:
                    "Switch all plugins on or off. Appearance and the settings panel remain available.",
                checked: general.enabled,
                onChange: checked => {
                    settingsStore.updateGeneral({ enabled: checked });
                    update();
                }
            }),
            SwitchRow({
                title: "Developer mode",
                description: "Exposes __whatsforge in the console and enables module registry inspection.",
                checked: general.developerMode,
                onChange: checked => {
                    settingsStore.updateGeneral({ developerMode: checked });
                    update();
                }
            })
        ),

        h("h3", { className: "wf-section-title" }, "Danger zone"),
        h(
            "p",
            { className: "wf-section-hint" },
            "Resets settings, themes, per-chat wallpapers, sound selections, and ignored contacts. Message history, uploaded audio, and local reading progress are kept."
        ),
        h(
            "div",
            { className: "wf-group-card danger" },
            h(
                "div",
                { className: "wf-group-row wf-opt-row" },
                h(
                    "div",
                    { className: "wf-opt-text" },
                    h(
                        "span",
                        { className: "wf-plugin-name", style: { color: "var(--wf-danger-ink)" } },
                        "Factory reset"
                    ),
                    h(
                        "p",
                        { className: "wf-plugin-desc" },
                        "Reverts WhatsForge to its out-of-the-box defaults."
                    )
                ),
                h(
                    "button",
                    {
                        type: "button",
                        className: "wf-btn-danger",
                        onClick: () => {
                            // A genuinely destructive, irreversible action earns
                            // one confirmation. Nothing else in the panel does.
                            if (
                                confirm("Reset all WhatsForge settings to defaults? This cannot be undone.")
                            ) {
                                if (!settingsStore.reset())
                                    alert("Could not reset preferences. Your existing settings were kept.");
                                update();
                            }
                        }
                    },
                    "Reset"
                )
            )
        )
    );
}

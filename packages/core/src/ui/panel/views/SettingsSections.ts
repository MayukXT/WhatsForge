import { settingsStore } from "../../../state/settings";
import { h, type Node } from "../../host";
import { ChevronIcon } from "../../icons";

export function SettingsHeader(title: string, description?: string): Node {
    return h(
        "header",
        { className: "wf-content-header" },
        h("h2", null, title),
        description ? h("p", null, description) : null
    );
}

export function SettingRow(title: string, description: Node, control: Node, inputId?: string): Node {
    return h(
        "div",
        { className: "wf-setting-row" },
        h(
            "div",
            { className: "wf-setting-copy" },
            h(inputId ? "label" : "span", { className: "wf-setting-label", htmlFor: inputId }, title),
            h("p", { className: "wf-setting-hint", id: inputId ? `${inputId}-hint` : undefined }, description)
        ),
        control
    );
}

export function SettingsDisclosure(title: string, content: Node): Node {
    return h(
        "details",
        { className: "wf-settings-disclosure" },
        h("summary", null, title, ChevronIcon({ size: 16, className: "wf-disclosure-chevron" })),
        content
    );
}

export function ResetSettings(onUpdate?: (() => void) | undefined): Node {
    return h(
        "section",
        { className: "wf-reset-section", "aria-label": "Factory reset" },
        h(
            "div",
            { className: "wf-setting-copy" },
            h("h3", { className: "wf-settings-heading" }, "Factory reset"),
            h(
                "p",
                { className: "wf-setting-hint" },
                "Reset settings, themes, sound selections and ignored contacts. Message history, uploaded audio and local reading progress stay on this device."
            )
        ),
        h(
            "button",
            {
                type: "button",
                className: "wf-btn-danger",
                onClick: () => {
                    if (!confirm("Reset all WhatsForge settings to defaults? This cannot be undone.")) return;
                    if (!settingsStore.reset())
                        alert("Could not reset preferences. Your existing settings were kept.");
                    onUpdate?.();
                }
            },
            "Reset settings"
        )
    );
}

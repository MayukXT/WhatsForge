/**
 * Backup: JSON export and import.
 */
import { settingsStore } from "../../../state/settings";
import { h, type Node } from "../../host";
import { ArrowUpRightIcon } from "../../icons";

const OPEN_CONFIG_BINDING = "__whatsforge_open_config";

export interface BackupViewProps {
    onUpdate?: (() => void) | undefined;
}

export function BackupView(props?: BackupViewProps): Node {
    const jsonString = settingsStore.exportJson();
    const canOpenInEditor = typeof getOpenConfigBridge() === "function";

    const handleExport = () => {
        try {
            const blob = new Blob([jsonString], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `whatsforge-config-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            URL.revokeObjectURL(url);
        } catch (err) {
            console.error("Export failed", err);
        }
    };

    const handleOpenInEditor = () => {
        const bridge = getOpenConfigBridge();
        if (!bridge) {
            alert("Open in editor is available when the WhatsForge loader is attached.");
            return;
        }

        try {
            bridge(jsonString);
        } catch (err) {
            console.error("Could not open the configuration editor", err);
            alert("WhatsForge could not open the configuration in your default editor.");
        }
    };

    const handleFileInput = (e: { target: { files?: FileList | null } }) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = event => {
            const content = event.target?.result as string;
            if (content && settingsStore.importJson(content)) {
                props?.onUpdate?.();
            } else {
                alert("That file could not be read as a WhatsForge backup.");
            }
        };
        reader.readAsText(file);
    };

    return h(
        "div",
        { className: "wf-backup-view" },
        h(
            "p",
            { className: "wf-section-hint" },
            "Includes settings, wallpapers, sound selections and ignored contacts. Captured messages, uploaded audio and local reading progress stay on this device."
        ),
        ...(JSON.parse(jsonString).preferences?.warnings ?? []).map((warning: string) =>
            h("p", { role: "alert", className: "wf-section-hint" }, warning)
        ),
        h(
            "div",
            { className: "wf-content-header" },
            h(
                "div",
                null,
                h("h2", null, "Backup & restore"),
                h("p", null, "Move your setup between machines as one JSON file.")
            )
        ),

        h(
            "div",
            { className: "wf-group-card wf-stagger" },
            h(
                "div",
                { className: "wf-group-row wf-opt-row" },
                h(
                    "div",
                    { className: "wf-opt-text" },
                    h("span", { className: "wf-plugin-name" }, "Export"),
                    h(
                        "p",
                        { className: "wf-plugin-desc" },
                        "Downloads every enabled plugin, theme preference, and custom CSS as one file."
                    )
                ),
                h(
                    "button",
                    { type: "button", className: "wf-btn-secondary wf-backup-export", onClick: handleExport },
                    "Export JSON"
                )
            ),
            h(
                "div",
                { className: "wf-group-row wf-opt-row" },
                h(
                    "div",
                    { className: "wf-opt-text" },
                    h("span", { className: "wf-plugin-name" }, "Import"),
                    h(
                        "p",
                        { className: "wf-plugin-desc" },
                        "Restores settings and per-chat preferences. Older backups leave per-chat preferences unchanged."
                    )
                ),
                h(
                    "label",
                    { className: "wf-btn-secondary", style: { cursor: "pointer" } },
                    "Choose file",
                    h("input", {
                        type: "file",
                        "aria-label": "Choose WhatsForge backup file",
                        accept: ".json,application/json",
                        style: { display: "none" },
                        onChange: handleFileInput
                    })
                )
            )
        ),

        h(
            "div",
            { className: "wf-section-title-row" },
            h("h3", { className: "wf-section-title" }, "Configuration preview"),
            h(
                "button",
                {
                    type: "button",
                    className: "wf-text-link wf-config-open-link",
                    disabled: !canOpenInEditor,
                    title: canOpenInEditor
                        ? "Open the current configuration in your default editor"
                        : "The installed WhatsForge loader is required",
                    onClick: handleOpenInEditor
                },
                "Open file",
                ArrowUpRightIcon({ size: 15 })
            )
        ),
        h(
            "p",
            { className: "wf-section-hint" },
            canOpenInEditor
                ? "A read-only view of the live store. Open file writes this same snapshot to your local backup and opens it in the default editor."
                : "A read-only view of the live store. Open file becomes available when the installed loader is attached."
        ),
        h(
            "pre",
            {
                className: "wf-code-preview",
                tabIndex: 0,
                "aria-label": "WhatsForge configuration preview"
            },
            jsonString
        )
    );
}

function getOpenConfigBridge(): ((json: string) => void) | undefined {
    const candidate = (globalThis as unknown as Record<string, unknown>)[OPEN_CONFIG_BINDING];
    return typeof candidate === "function" ? (candidate as (json: string) => void) : undefined;
}

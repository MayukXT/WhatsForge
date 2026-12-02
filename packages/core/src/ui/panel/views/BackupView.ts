/** Portable configuration and local storage. */
import { isHostVaultConnected, readHostBinding } from "../../../state/host-bridge";
import { settingsStore } from "../../../state/settings";
import { h, type Node, react } from "../../host";
import { ArrowUpRightIcon, DownloadIcon, UploadIcon } from "../../icons";
import { ResetSettings, SettingRow, SettingsDisclosure, SettingsHeader } from "./SettingsSections";

const OPEN_CONFIG_BINDING = "__whatsforge_open_config";

export interface BackupViewProps {
    onUpdate?: (() => void) | undefined;
}

function readPreferenceWarnings(jsonString: string): string[] {
    try {
        const parsed = JSON.parse(jsonString) as { preferences?: { warnings?: unknown } };
        return Array.isArray(parsed.preferences?.warnings)
            ? parsed.preferences.warnings.filter((w): w is string => typeof w === "string")
            : [];
    } catch {
        return [];
    }
}

export function BackupView(props?: BackupViewProps): Node {
    const jsonString = settingsStore.exportJson();
    const openInEditor = readHostBinding(OPEN_CONFIG_BINDING);
    const vaultConnected = isHostVaultConnected();
    const warnings = readPreferenceWarnings(jsonString);
    const host = react();
    const feedback = host?.useState?.<{ message: string; error: boolean } | null>(null);
    const importing = host?.useState?.(false);
    const notice = feedback?.[0];
    let fileInput: HTMLInputElement | null = null;

    const report = (message: string, error = false) => {
        if (feedback) feedback[1]({ message, error });
        else if (error) alert(message);
    };

    const handleExport = () => {
        try {
            const blob = new Blob([jsonString], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `whatsforge-config-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(a);
            try {
                a.click();
            } finally {
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 0);
            }
            report("Backup download started.");
        } catch {
            report("Could not download the backup. Try exporting it again.", true);
        }
    };

    const handleImport = async (event: { currentTarget: HTMLInputElement }) => {
        const input = event.currentTarget;
        const file = input.files?.[0];
        if (!file || input.disabled) return;
        input.value = "";
        input.disabled = true;
        importing?.[1](true);
        report("Restoring settings…");
        try {
            const contents = await file.text();
            if (!settingsStore.importJson(contents)) {
                report("Could not restore this file. Choose a valid WhatsForge JSON backup.", true);
                return;
            }
            report(`Restored settings from ${file.name}.`);
            props?.onUpdate?.();
        } catch {
            report("Could not read the file. Choose it again and retry.", true);
        } finally {
            input.disabled = false;
            importing?.[1](false);
        }
    };

    return h(
        "div",
        { className: "wf-backup-view wf-settings-view" },
        SettingsHeader("Backup & restore", "Move your WhatsForge setup between devices with a JSON backup."),
        h(
            "section",
            { className: "wf-group-card wf-transfer", "aria-label": "Transfer settings" },
            SettingRow(
                "Create a backup",
                "Save your current settings and plugin choices to a file.",
                h(
                    "button",
                    {
                        type: "button",
                        className: "wf-btn-secondary wf-transfer-button",
                        onClick: handleExport
                    },
                    DownloadIcon({ size: 18 }),
                    "Export JSON"
                )
            ),
            SettingRow(
                "Restore a backup",
                "Apply the settings from a previously exported file.",
                h(
                    "button",
                    {
                        type: "button",
                        className: "wf-btn-secondary wf-transfer-button",
                        disabled: importing?.[0],
                        onClick: () => fileInput?.click()
                    },
                    UploadIcon({ size: 18 }),
                    "Import JSON"
                )
            ),
            h("input", {
                type: "file",
                disabled: importing?.[0],
                hidden: true,
                accept: ".json,application/json",
                "aria-label": "Choose WhatsForge backup file",
                ref: (node: HTMLInputElement | null) => {
                    fileInput = node;
                },
                onChange: handleImport
            }),
            h(
                "div",
                { role: "status", className: `wf-transfer-feedback${notice?.error ? " is-error" : ""}` },
                notice?.message
            ),
            ...warnings.map(warning =>
                h("p", { key: warning, className: "wf-transfer-warning", role: "alert" }, warning)
            ),
            SettingsDisclosure(
                "What’s in the backup?",
                h(
                    "dl",
                    { className: "wf-backup-contents" },
                    h("dt", null, "Included"),
                    h(
                        "dd",
                        null,
                        "Plugin settings, themes, custom CSS, sound selections and ignored contacts."
                    ),
                    h("dt", null, "Kept on this device"),
                    h("dd", null, "Captured messages, uploaded audio and local reading progress."),
                    h("dt", null, "Older backups"),
                    h("dd", null, "Per-chat preferences stay as they are if the backup doesn’t include them.")
                )
            )
        ),
        h(
            "section",
            null,
            h("h3", { className: "wf-settings-heading" }, "On this device"),
            h(
                "div",
                { className: "wf-group-card" },
                SettingRow(
                    vaultConnected ? "Permanent Windows vault" : "Browser storage",
                    vaultConnected
                        ? "Stored in Windows AppData. Your setup survives WhatsApp logouts and updates."
                        : "Settings are stored in this browser profile while the Windows vault is disconnected.",
                    h(
                        "span",
                        { className: `wf-storage-state${vaultConnected ? " connected" : ""}` },
                        vaultConnected ? "Connected" : "Local only"
                    )
                ),
                SettingsDisclosure(
                    "Configuration preview",
                    h(
                        "div",
                        { className: "wf-config-detail" },
                        h(
                            "div",
                            { className: "wf-config-tools" },
                            h(
                                "span",
                                { className: "wf-setting-hint" },
                                openInEditor
                                    ? "Read-only copy of your current settings."
                                    : "Opening a file in an editor requires the Windows loader."
                            ),
                            h(
                                "button",
                                {
                                    type: "button",
                                    className: "wf-text-link",
                                    disabled: !openInEditor,
                                    onClick: () => {
                                        try {
                                            openInEditor?.(jsonString);
                                        } catch {
                                            alert(
                                                "WhatsForge could not open the configuration in your default editor."
                                            );
                                        }
                                    }
                                },
                                "Open in editor",
                                ArrowUpRightIcon({ size: 15 })
                            )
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
                    )
                )
            )
        ),
        ResetSettings(props?.onUpdate)
    );
}

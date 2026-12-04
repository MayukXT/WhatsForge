/**
 * Storage & backup controls rendered inside the Anti-Revoke (Rewind) plugin card.
 * Plain consumer-facing language — no internal database or media terminology.
 */
import {
    exportRewindHistory,
    formatStorageBytes,
    getCachedRewindStats,
    getRewindStatsResult,
    importRewindHistory,
    isRewindVaultAvailable,
    REWIND_LIMIT_OPTIONS,
    type RewindConfigPatch,
    type RewindMediaMode,
    type RewindVaultStats,
    updateRewindConfigResult
} from "../../../state/rewind-bridge";
import { h, type Node } from "../../host";
import { SelectControl } from "./SelectControl";

let statsInFlight = false;
let statsAttempted = false;
let statsError: string | undefined;
let actionInFlight = false;
let busyStatus: string | undefined;
let busyIsError = false;

export function resetRewindStorageUiState(): void {
    statsInFlight = false;
    statsAttempted = false;
    statsError = undefined;
    actionInFlight = false;
    busyStatus = undefined;
    busyIsError = false;
}

export function RewindStorageSection(onUpdate?: () => void): Node {
    if (!isRewindVaultAvailable()) return null;

    const loadStats = () => {
        if (statsInFlight) return;
        statsInFlight = true;
        statsAttempted = true;
        statsError = undefined;
        void getRewindStatsResult()
            .then(res => {
                if (!res.ok) statsError = res.error ?? "Could not load Rewind storage details.";
            })
            .catch(() => {
                statsError = "Could not load Rewind storage details.";
            })
            .finally(() => {
                statsInFlight = false;
                onUpdate?.();
            });
    };

    const stats: RewindVaultStats | null = getCachedRewindStats();
    if (!stats && !statsInFlight && !statsAttempted) {
        loadStats();
    }

    const usedText = stats ? formatStorageBytes(stats.usedBytes) : "Calculating…";
    const limitText = !stats
        ? ""
        : stats.limitBytes === 0
          ? "Unlimited"
          : formatStorageBytes(stats.limitBytes);
    const pct =
        stats && stats.limitBytes > 0
            ? Math.min(100, Math.round((stats.usedBytes / stats.limitBytes) * 100))
            : 0;

    const summaryLine = stats
        ? stats.limitBytes === 0
            ? `${usedText} used (Unlimited) · ${stats.messageCount} messages · ${stats.protectedCount} deleted/edited saved`
            : `${usedText} of ${limitText} used · ${stats.messageCount} messages · ${stats.protectedCount} deleted/edited saved`
        : statsError
          ? statsError
          : "Checking your saved Rewind storage…";

    const currentLimit = stats ? String(stats.limitBytes) : REWIND_LIMIT_OPTIONS[3]!.value;
    const currentMode: RewindMediaMode = stats?.mediaMode ?? "smart";
    const protectSaved = stats?.neverAutoDeleteProtected !== false;
    const isBusy = actionInFlight;

    const runAction = async (label: string, work: () => Promise<{ ok: boolean; error?: string }>) => {
        if (actionInFlight) return;
        actionInFlight = true;
        busyStatus = label;
        busyIsError = false;
        onUpdate?.();
        try {
            const res = await work();
            if (!res.ok && res.error) {
                busyStatus = res.error;
                busyIsError = true;
            } else {
                busyStatus = undefined;
                busyIsError = false;
            }
        } finally {
            actionInFlight = false;
            if (busyStatus === label) busyStatus = undefined;
            onUpdate?.();
        }
    };

    const applyConfigPatch = (patch: RewindConfigPatch) => {
        if (actionInFlight) return;
        actionInFlight = true;
        busyStatus = undefined;
        busyIsError = false;
        onUpdate?.();
        void updateRewindConfigResult(patch)
            .then(res => {
                if (!res.ok) {
                    busyStatus = res.error ?? "Could not save storage settings.";
                    busyIsError = true;
                }
            })
            .catch(() => {
                busyStatus = "Could not save storage settings.";
                busyIsError = true;
            })
            .finally(() => {
                actionInFlight = false;
                onUpdate?.();
            });
    };

    return h(
        "div",
        { className: "wf-rewind-storage-card" },
        h("h4", { className: "wf-rewind-storage-heading" }, "Saved history storage & backup"),
        h(
            "p",
            {
                className: `wf-rewind-storage-summary${statsError && !stats ? " wf-transfer-feedback is-error" : ""}`
            },
            summaryLine
        ),
        !stats && statsError
            ? h(
                  "div",
                  { className: "wf-rewind-backup-actions" },
                  h(
                      "button",
                      {
                          type: "button",
                          className: "wf-btn-secondary",
                          disabled: statsInFlight,
                          onClick: () => {
                              loadStats();
                              onUpdate?.();
                          }
                      },
                      statsInFlight ? "Retrying…" : "Retry"
                  )
              )
            : null,
        stats && stats.limitBytes > 0
            ? h(
                  "div",
                  {
                      className: `wf-storage-meter${stats.warningLevel !== "none" ? " is-warn" : ""}`,
                      role: "progressbar",
                      "aria-valuenow": pct,
                      "aria-valuemin": 0,
                      "aria-valuemax": 100
                  },
                  h("span", {
                      className: "wf-storage-meter-fill",
                      style: { transform: `scaleX(${pct / 100})` }
                  })
              )
            : null,

        h(
            "div",
            { className: "wf-opt-list" },
            h(
                "div",
                { className: "wf-opt-row" },
                h(
                    "div",
                    { className: "wf-opt-copy" },
                    h("label", { className: "wf-opt-label", htmlFor: "wf-rw-limit" }, "Storage limit"),
                    h(
                        "p",
                        { className: "wf-opt-hint" },
                        "How much space Rewind can use on your PC (8 GB default)."
                    )
                ),
                h(
                    "div",
                    { className: "wf-opt-control" },
                    h(SelectControl, {
                        id: "wf-rw-limit",
                        ariaLabel: "Storage limit",
                        value: currentLimit,
                        disabled: isBusy,
                        choices: REWIND_LIMIT_OPTIONS.map(opt => ({
                            value: String(opt.value),
                            label: opt.label
                        })),
                        onChange: (next: string) => {
                            applyConfigPatch({ limitBytes: Number(next) });
                        }
                    })
                )
            ),
            h(
                "div",
                { className: "wf-opt-row" },
                h(
                    "div",
                    { className: "wf-opt-copy" },
                    h(
                        "label",
                        { className: "wf-opt-label", htmlFor: "wf-rw-media-mode" },
                        "Media saving mode"
                    ),
                    h(
                        "p",
                        { className: "wf-opt-hint" },
                        "Smart avoids storing duplicate copies of old videos after WhatsApp’s 3-day delete window, while keeping deleted media forever."
                    )
                ),
                h(
                    "div",
                    { className: "wf-opt-control" },
                    h(SelectControl, {
                        id: "wf-rw-media-mode",
                        ariaLabel: "Media saving mode",
                        value: currentMode,
                        disabled: isBusy,
                        choices: [
                            { value: "smart", label: "Smart (Recommended)" },
                            { value: "full", label: "Full local copy" }
                        ],
                        onChange: (next: string) => {
                            const mode = next === "full" ? "full" : "smart";
                            applyConfigPatch({ mediaMode: mode });
                        }
                    })
                )
            ),
            h(
                "div",
                { className: "wf-opt-row" },
                h(
                    "div",
                    { className: "wf-opt-copy" },
                    h(
                        "label",
                        { className: "wf-opt-label", htmlFor: "wf-rw-protect" },
                        "Warn before removing saved deleted messages"
                    ),
                    h(
                        "p",
                        { className: "wf-opt-hint" },
                        "Shows a warning on the WhatsForge sidebar icon instead of quietly deleting old Rewind history when storage is full."
                    )
                ),
                h(
                    "div",
                    { className: "wf-opt-control" },
                    h(
                        "label",
                        { className: "wf-switch" },
                        h("input", {
                            id: "wf-rw-protect",
                            type: "checkbox",
                            checked: protectSaved,
                            disabled: isBusy,
                            onChange: (e: { target: { checked: boolean } }) => {
                                applyConfigPatch({
                                    neverAutoDeleteProtected: e.target.checked
                                });
                            }
                        }),
                        h("span", { className: "wf-slider" })
                    )
                )
            )
        ),

        busyStatus
            ? h(
                  "p",
                  {
                      role: "status",
                      className: busyIsError ? "wf-transfer-feedback is-error" : "wf-setting-note"
                  },
                  busyStatus
              )
            : null,

        h(
            "div",
            { className: "wf-rewind-backup-actions" },
            h(
                "button",
                {
                    type: "button",
                    className: "wf-btn-secondary",
                    disabled: isBusy,
                    onClick: () => runAction("Saving messages backup…", () => exportRewindHistory(false))
                },
                "Back up messages only"
            ),
            h(
                "button",
                {
                    type: "button",
                    className: "wf-btn-secondary",
                    disabled: isBusy,
                    onClick: () => runAction("Saving full backup…", () => exportRewindHistory(true))
                },
                "Back up with media"
            ),
            h(
                "button",
                {
                    type: "button",
                    className: "wf-btn-secondary",
                    disabled: isBusy,
                    onClick: () => runAction("Restoring backup…", () => importRewindHistory())
                },
                "Restore backup"
            )
        )
    );
}

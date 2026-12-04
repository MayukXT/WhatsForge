/**
 * Storage & backup controls rendered inside the Anti-Revoke (Rewind) plugin card.
 * Plain consumer-facing language — no internal database or media terminology.
 */
import {
    exportRewindHistory,
    formatStorageBytes,
    getCachedRewindStats,
    getRewindStats,
    importRewindHistory,
    isRewindVaultAvailable,
    REWIND_LIMIT_OPTIONS,
    type RewindMediaMode,
    type RewindVaultStats,
    updateRewindConfig
} from "../../../state/rewind-bridge";
import { h, type Node } from "../../host";

let statsInFlight = false;
let busyStatus: string | undefined;

export function RewindStorageSection(onUpdate?: () => void): Node {
    if (!isRewindVaultAvailable()) return null;

    const stats: RewindVaultStats | null = getCachedRewindStats();
    if (!stats && !statsInFlight) {
        statsInFlight = true;
        void getRewindStats()
            .catch(() => null)
            .finally(() => {
                statsInFlight = false;
                onUpdate?.();
            });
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
        : "Checking your saved Rewind storage…";

    const currentLimit = stats ? String(stats.limitBytes) : REWIND_LIMIT_OPTIONS[3]!.value;
    const currentMode: RewindMediaMode = stats?.mediaMode ?? "smart";
    const protectSaved = stats?.neverAutoDeleteProtected !== false;

    const runAction = async (label: string, work: () => Promise<{ ok: boolean; error?: string }>) => {
        busyStatus = label;
        onUpdate?.();
        try {
            const res = await work();
            if (!res.ok && res.error) busyStatus = res.error;
            else busyStatus = undefined;
        } finally {
            if (busyStatus === label) busyStatus = undefined;
            onUpdate?.();
        }
    };

    return h(
        "div",
        { className: "wf-rewind-storage-card" },
        h("h4", { className: "wf-rewind-storage-heading" }, "Saved history storage & backup"),
        h("p", { className: "wf-rewind-storage-summary" }, summaryLine),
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
                    h(
                        "select",
                        {
                            id: "wf-rw-limit",
                            className: "wf-opt-select",
                            value: currentLimit,
                            onChange: (e: { target: { value: string } }) => {
                                void updateRewindConfig({ limitBytes: Number(e.target.value) }).then(() =>
                                    onUpdate?.()
                                );
                            }
                        },
                        REWIND_LIMIT_OPTIONS.map(opt =>
                            h("option", { key: opt.value, value: opt.value }, opt.label)
                        )
                    )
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
                    h(
                        "select",
                        {
                            id: "wf-rw-media-mode",
                            className: "wf-opt-select",
                            value: currentMode,
                            onChange: (e: { target: { value: string } }) => {
                                const mode = e.target.value === "full" ? "full" : "smart";
                                void updateRewindConfig({ mediaMode: mode }).then(() => onUpdate?.());
                            }
                        },
                        h("option", { value: "smart" }, "Smart (Recommended)"),
                        h("option", { value: "full" }, "Full local copy")
                    )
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
                            onChange: (e: { target: { checked: boolean } }) => {
                                void updateRewindConfig({
                                    neverAutoDeleteProtected: e.target.checked
                                }).then(() => onUpdate?.());
                            }
                        }),
                        h("span", { className: "wf-slider" })
                    )
                )
            )
        ),

        busyStatus ? h("p", { className: "wf-setting-note" }, busyStatus) : null,

        h(
            "div",
            { className: "wf-rewind-backup-actions" },
            h(
                "button",
                {
                    type: "button",
                    className: "wf-btn-secondary",
                    onClick: () => runAction("Saving messages backup…", () => exportRewindHistory(false))
                },
                "Back up messages only"
            ),
            h(
                "button",
                {
                    type: "button",
                    className: "wf-btn-secondary",
                    onClick: () => runAction("Saving full backup…", () => exportRewindHistory(true))
                },
                "Back up with media"
            ),
            h(
                "button",
                {
                    type: "button",
                    className: "wf-btn-secondary",
                    onClick: () => runAction("Restoring backup…", () => importRewindHistory())
                },
                "Restore backup"
            )
        )
    );
}

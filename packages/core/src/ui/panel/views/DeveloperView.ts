/**
 * Diagnostics: what core can see about the runtime.
 *
 * The page is intentionally a report, not a dashboard of decorative tiles:
 * every value below comes from the live registry, hook engine, or local log.
 */
import { activeHooks, hookCount, performanceSnapshot } from "../../../hooks/engine";
import { BUILD_ID, type LogEntry, recentLogs } from "../../../log";
import { moduleCount } from "../../../modules/registry";
import { all, featuresOf, isEnabled, isRunning } from "../../../plugins/manager";
import { h, type Node } from "../../host";

export function DeveloperView(): Node {
    const modules = moduleCount();
    const hooks = hookCount();
    const active = activeHooks();
    const logs = recentLogs(36);
    const pluginEntries = all().filter(entry => !entry.def.required);
    const enabledPlugins = pluginEntries.filter(entry => isEnabled(entry.def.id)).length;
    const runningPlugins = pluginEntries.filter(entry => isRunning(entry.def.id)).length;
    const performance = performanceSnapshot();
    const errors = logs.filter(entry => entry.level === "error").length;
    const featureIssues = pluginEntries
        .flatMap(entry => featuresOf(entry.def.id))
        .filter(feature => feature.state === "degraded" || feature.state === "unsupported").length;

    return h(
        "div",
        { className: "wf-developer-view" },
        h(
            "div",
            { className: "wf-content-header" },
            h(
                "div",
                null,
                h("h2", null, "Diagnostics"),
                h("p", null, "Module registry, active hooks, and runtime health.")
            )
        ),

        h("h3", { className: "wf-section-title" }, "Runtime snapshot"),
        h(
            "div",
            { className: "wf-diagnostics-summary" },
            h(
                "div",
                { className: "wf-diagnostics-summary-copy" },
                h("span", { className: "wf-eyebrow" }, "Session health"),
                h(
                    "p",
                    { className: "wf-diagnostics-summary-title" },
                    featureIssues > 0
                        ? "Some features need attention"
                        : errors > 0
                          ? "Review recent errors"
                          : "No recent core errors"
                ),
                h(
                    "p",
                    { className: "wf-diagnostics-summary-hint" },
                    errors > 0
                        ? `${errors} error${errors === 1 ? "" : "s"} in the visible log window.`
                        : `${featureIssues} reported feature issues. A clear log does not verify plugin behavior.`
                )
            ),
            h(
                "span",
                { className: `wf-health-state${errors > 0 ? " review" : ""}` },
                errors > 0 || featureIssues > 0 ? "Needs review" : "Log clear"
            )
        ),
        h(
            "div",
            { className: "wf-metrics-table" },
            MetricRow("Modules defined", String(modules), "Records currently known to the module registry."),
            MetricRow("Active hooks", String(hooks), "Hook wrappers installed in the live page."),
            MetricRow(
                "Active plugins",
                String(runningPlugins),
                `${enabledPlugins} enabled · ${pluginEntries.length} available`
            ),
            MetricRow(
                "Hook dispatch p95",
                performance.samples > 0 ? formatMilliseconds(performance.p95Ms) : "No samples yet",
                performance.samples > 0
                    ? `${performance.samples} samples · p50 ${formatMilliseconds(performance.p50Ms)} · max ${formatMilliseconds(performance.maxMs)}`
                    : "Measured after a hooked call; this is not a claim about total WhatsApp slowdown."
            ),
            MetricRow("Build id", BUILD_ID, "The bundle currently running in this page.")
        ),

        h("h3", { className: "wf-section-title" }, "Active hooks"),
        active.length > 0
            ? h(
                  "div",
                  { className: "wf-plugin-list wf-stagger" },
                  active.map((hook, index) =>
                      h(
                          "div",
                          {
                              key: `${hook.owner}-${hook.key}-${index}`,
                              className: "wf-plugin-card",
                              style: { "--i": String(index) } as Record<string, string>
                          },
                          h(
                              "div",
                              { className: "wf-hook-row" },
                              h(
                                  "div",
                                  { className: "wf-hook-copy" },
                                  h("span", { className: "wf-plugin-name" }, hook.label),
                                  h(
                                      "p",
                                      { className: "wf-plugin-meta", style: { marginTop: "2px" } },
                                      `Owner: ${hook.owner} · Target: ${hook.key}`
                                  )
                              ),
                              h("span", { className: "wf-risk-chip safe" }, "Active")
                          )
                      )
                  )
              )
            : h(
                  "div",
                  { className: "wf-empty-state" },
                  h("span", { className: "wf-empty-state-title" }, "No hooks registered"),
                  h(
                      "span",
                      { className: "wf-empty-state-hint" },
                      "Hooks appear here once plugins start wrapping WhatsApp modules."
                  )
              ),

        h("h3", { className: "wf-section-title" }, "Recent logs"),
        h(
            "div",
            { className: "wf-log-panel" },
            h(
                "div",
                { className: "wf-log-header" },
                h(
                    "div",
                    null,
                    h("div", { className: "wf-log-title" }, "Runtime activity"),
                    h("p", { className: "wf-log-hint" }, "A short, local snapshot of core and plugin events.")
                ),
                h(
                    "span",
                    { className: "wf-log-count" },
                    `${logs.length} ${logs.length === 1 ? "entry" : "entries"}`
                )
            ),
            logs.length > 0
                ? h(
                      "div",
                      { className: "wf-log-list", role: "log", "aria-label": "Recent WhatsForge logs" },
                      logs.map(entry => LogRow(entry))
                  )
                : h(
                      "div",
                      { className: "wf-empty-state" },
                      h("span", { className: "wf-empty-state-title" }, "No recent events"),
                      h(
                          "span",
                          { className: "wf-empty-state-hint" },
                          "Core events will appear here as WhatsForge starts modules and plugins."
                      )
                  )
        )
    );
}

function MetricRow(label: string, value: string, hint: string): Node {
    return h(
        "div",
        { className: "wf-metric-row" },
        h(
            "div",
            { className: "wf-metric-copy" },
            h("span", { className: "wf-metric-label" }, label),
            h("span", { className: "wf-metric-hint" }, hint)
        ),
        h("span", { className: "wf-metric-value" }, value)
    );
}

function formatMilliseconds(value: number): string {
    if (value < 0.01) return "<0.01 ms";
    if (value < 1) return `${value.toFixed(2)} ms`;
    return `${value.toFixed(1)} ms`;
}

function LogRow(entry: LogEntry): Node {
    const timestamp = new Date(entry.time);
    return h(
        "div",
        {
            key: `${entry.time}-${entry.scope}-${entry.message}`,
            className: `wf-log-row wf-log-${entry.level}`
        },
        h(
            "time",
            { className: "wf-log-time", dateTime: timestamp.toISOString() },
            timestamp.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
        ),
        h("span", { className: "wf-log-level" }, entry.level),
        h("span", { className: "wf-log-scope", title: entry.scope }, entry.scope),
        h("span", { className: "wf-log-message", title: entry.message }, entry.message)
    );
}

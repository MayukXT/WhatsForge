/** Current plugin problems, recent activity and the underlying runtime snapshot. */
import { activeHooks, performanceSnapshot } from "../../../hooks/engine";
import { BUILD_ID } from "../../../log";
import { moduleCount } from "../../../modules/registry";
import { all, type Entry, featuresOf, isEnabled } from "../../../plugins/manager";
import { settingsStore } from "../../../state/settings";
import { h, type Node } from "../../host";
import { CheckIcon, InfoIcon } from "../../icons";
import { ActivityLog } from "./ActivityLog";
import { SettingsDisclosure, SettingsHeader } from "./SettingsSections";

interface PluginIssue {
    id: string;
    plugin: string;
    state: string;
    detail: string;
    feature?: string;
}

function issuesFor({ def, failure, live }: Entry): PluginIssue[] {
    if (!live) {
        return [
            {
                id: def.id,
                plugin: def.name,
                state: failure ? "Couldn’t start" : "Not running",
                detail: failure || "Enabled, but no startup result has been reported yet."
            }
        ];
    }
    return featuresOf(def.id)
        .filter(feature => feature.state === "degraded" || feature.state === "unsupported")
        .map(feature => ({
            id: def.id,
            plugin: def.name,
            state: feature.state === "unsupported" ? "Unavailable" : "Limited",
            feature: feature.name,
            detail: feature.detail
        }));
}

function IssueRow(issue: PluginIssue): Node {
    return h(
        "li",
        { key: `${issue.id}/${issue.feature ?? ""}`, className: "wf-issue-row" },
        h(
            "div",
            { className: "wf-issue-heading" },
            h("span", { className: "wf-setting-label" }, issue.plugin),
            h("span", { className: "wf-issue-state" }, issue.state)
        ),
        h(
            "p",
            { className: "wf-setting-hint" },
            issue.feature ? h("strong", null, `${issue.feature}. `) : null,
            issue.detail
        )
    );
}

export function DeveloperView(): Node {
    const entries = all().filter(entry => !entry.def.required);
    const enabled = entries.filter(entry => isEnabled(entry.def.id));
    const running = entries.filter(entry => entry.live);
    const paused = !settingsStore.getGeneral().enabled;
    const problems = paused ? [] : [...enabled.filter(entry => !entry.live), ...running].flatMap(issuesFor);
    const affected = new Set(problems.map(issue => issue.id)).size;
    const title = paused
        ? "Plugins are paused"
        : affected
          ? `${affected} ${affected === 1 ? "plugin needs" : "plugins need"} attention`
          : enabled.length || running.length
            ? "No plugin issues reported"
            : "No plugins enabled";
    const summary = paused
        ? "Enable WhatsForge in General to resume your plugins."
        : `${running.length} running · ${enabled.length} enabled · ${entries.length} available`;

    return h(
        "div",
        { className: "wf-developer-view wf-settings-view" },
        SettingsHeader("Diagnostics", "See which plugins need attention and what happened in this session."),
        h(
            "section",
            { className: "wf-group-card wf-plugin-health", "aria-label": "Current plugin status" },
            h(
                "div",
                { className: "wf-health-heading" },
                h(
                    "span",
                    {
                        className: `wf-health-icon${affected ? " has-issues" : running.length && !paused ? " is-running" : ""}`
                    },
                    affected || paused || !running.length ? InfoIcon({ size: 22 }) : CheckIcon({ size: 22 })
                ),
                h(
                    "div",
                    { className: "wf-setting-copy" },
                    h("h3", { className: "wf-health-title" }, title),
                    h("p", { className: "wf-setting-hint" }, summary)
                )
            ),
            problems.length
                ? h("ul", { className: "wf-issue-list" }, problems.slice(0, 2).map(IssueRow))
                : null,
            problems.length > 2
                ? SettingsDisclosure(
                      `${problems.length - 2} more ${problems.length === 3 ? "issue" : "issues"}`,
                      h("ul", { className: "wf-issue-list" }, problems.slice(2).map(IssueRow))
                  )
                : null,
            running.length && !paused
                ? SettingsDisclosure(
                      "Running plugins",
                      h(
                          "ul",
                          { className: "wf-running-list" },
                          running.map(({ def }) => h("li", { key: def.id }, def.name))
                      )
                  )
                : null
        ),
        h(ActivityLog),
        h("div", { className: "wf-group-card" }, SettingsDisclosure("Technical details", h(RuntimeDetails)))
    );
}

function RuntimeDetails(): Node {
    const hooks = activeHooks();
    const performance = performanceSnapshot();
    const latency = performance.samples ? formatMilliseconds(performance.p95Ms) : "No samples yet";
    return h(
        "div",
        { className: "wf-runtime-detail" },
        h(
            "dl",
            { className: "wf-runtime-facts" },
            h("dt", null, "Modules defined"),
            h("dd", null, moduleCount()),
            h("dt", null, "Active hooks"),
            h("dd", null, hooks.length),
            h("dt", null, "Hook dispatch p95"),
            h(
                "dd",
                null,
                latency,
                performance.samples
                    ? h(
                          "small",
                          null,
                          `${performance.samples} samples · p50 ${formatMilliseconds(performance.p50Ms)} · max ${formatMilliseconds(performance.maxMs)}`
                      )
                    : null
            ),
            h("dt", null, "Build ID"),
            h("dd", null, h("code", null, BUILD_ID))
        ),
        h("h4", { className: "wf-runtime-heading" }, "Active hooks"),
        hooks.length
            ? h(
                  "div",
                  {
                      className: "wf-hooks-table-wrap",
                      tabIndex: 0,
                      role: "region",
                      "aria-label": "Active hooks table"
                  },
                  h(
                      "table",
                      { className: "wf-hooks-table", "aria-label": "Active hooks" },
                      h(
                          "thead",
                          null,
                          h(
                              "tr",
                              null,
                              ["Module", "Export", "Owner", "Status"].map(name =>
                                  h(
                                      "th",
                                      {
                                          key: name,
                                          scope: "col",
                                          className: name === "Status" ? "wf-hooks-status-col" : undefined
                                      },
                                      name
                                  )
                              )
                          )
                      ),
                      h(
                          "tbody",
                          null,
                          hooks.map((hook, index) =>
                              h(
                                  "tr",
                                  { key: `${hook.owner}-${hook.key}-${index}` },
                                  h("td", { className: "wf-hooks-mono", title: hook.label }, hook.label),
                                  h("td", { className: "wf-hooks-mono", title: hook.key }, hook.key),
                                  h("td", { className: "wf-hooks-owner", title: hook.owner }, hook.owner),
                                  h(
                                      "td",
                                      { className: "wf-hooks-status-col" },
                                      h(
                                          "span",
                                          { className: "wf-hook-status" },
                                          h("span", { className: "wf-hook-dot", "aria-hidden": true }),
                                          "Active"
                                      )
                                  )
                              )
                          )
                      )
                  )
              )
            : h("p", { className: "wf-detail-empty" }, "No hooks registered in this session.")
    );
}

function formatMilliseconds(value: number): string {
    if (value < 0.01) return "<0.01 ms";
    if (value < 1) return `${value.toFixed(2)} ms`;
    return `${value.toFixed(1)} ms`;
}

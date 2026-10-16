/**
 * The plugin list.
 *
 * One row per plugin: what it is, whether it is risky, a switch, and a chevron
 * that opens its settings. Nothing here is plugin-specific — the row comes from
 * the manifest and the settings come from the schema, so adding a plugin adds a
 * row with no changes to this file.
 */
import {
    CATEGORIES,
    type Entry,
    explain,
    matches,
    type Permission,
    type PluginAccountRisk,
    type PluginCategory,
    riskOf,
    toggle
} from "../../../plugins";
import { failureOf, featuresOf, isEnabled, isRunning } from "../../../plugins/manager";
import { h, type Node } from "../../host";
import { ChevronIcon, CloseIcon, PluginIcon, SearchIcon } from "../../icons";
import { OptionRows } from "./OptionRows";

export interface PluginsViewProps {
    entries: readonly Entry[];
    searchQuery?: string | undefined;
    category?: PluginCategory | "all" | undefined;
    expanded?: string | undefined;
    onCategory?: ((category: PluginCategory | "all") => void) | undefined;
    onSearch?: ((query: string) => void) | undefined;
    onExpand?: ((id: string | undefined) => void) | undefined;
    onUpdate?: (() => void) | undefined;
}

const RISK_LABEL = { safe: "", caution: "Caution", risky: "High risk" } as const;

function riskLabel(risk: Entry["risk"], accountRisk?: PluginAccountRisk): string {
    return risk === "risky" && accountRisk === "critical" ? "Critical" : RISK_LABEL[risk];
}

function riskTooltip(
    risk: Entry["risk"],
    permissions: readonly Permission[],
    accountRisk?: PluginAccountRisk
): string {
    const reasons = permissions
        .filter(permission => riskOf([permission]) === risk)
        .flatMap(permission => explain([permission]))
        .join("; ");
    if (accountRisk === "critical") {
        return `Critical: this may result in account restrictions or a ban (low but non-zero risk). ${reasons}`.trim();
    }
    return `${RISK_LABEL[risk]}: ${reasons || "This plugin requests additional access."}`;
}

/** Keep the user's search visible in the result instead of making them hunt for it. */
function highlightMatches(text: string, query: string): Node {
    const tokens = [...new Set(query.toLocaleLowerCase().split(/\s+/).filter(Boolean))];
    if (tokens.length === 0) return text;

    const lower = text.toLocaleLowerCase();
    const ranges: Array<[number, number]> = [];
    for (const token of tokens) {
        let from = 0;
        while (from < lower.length) {
            const start = lower.indexOf(token, from);
            if (start < 0) break;
            ranges.push([start, start + token.length]);
            from = start + token.length;
        }
    }
    if (ranges.length === 0) return text;

    ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const merged: Array<[number, number]> = [];
    for (const [start, end] of ranges) {
        const previous = merged[merged.length - 1];
        if (previous && start <= previous[1]) previous[1] = Math.max(previous[1], end);
        else merged.push([start, end]);
    }

    const parts: Node[] = [];
    let cursor = 0;
    for (const [start, end] of merged) {
        if (start > cursor) parts.push(text.slice(cursor, start));
        parts.push(
            h("mark", { className: "wf-search-highlight", key: `match-${start}` }, text.slice(start, end))
        );
        cursor = end;
    }
    if (cursor < text.length) parts.push(text.slice(cursor));
    return parts;
}

export function PluginsView(props: PluginsViewProps): Node {
    const query = (props.searchQuery ?? "").trim();
    const category = props.category ?? "all";

    const visible = props.entries.filter(
        entry =>
            (category === "all" || entry.def.category === category) &&
            matches(entry.def, query) &&
            // A plugin core cannot switch off is not a choice, so it is not listed.
            !entry.def.required
    );

    // Only categories that have something in them, and only counted against the
    // current search — an empty pill is a dead end.
    const populated = CATEGORIES.filter(c =>
        props.entries.some(e => e.def.category === c.id && matches(e.def, query) && !e.def.required)
    );
    const enabledCount = visible.filter(e => isEnabled(e.def.id)).length;
    const scopeLabel =
        query || category !== "all" ? `${visible.length} shown` : `${visible.length} available`;

    return h(
        "div",
        { className: "wf-plugins-view" },
        h(
            "div",
            { className: "wf-content-header wf-content-header--with-search" },
            h(
                "div",
                { className: "wf-content-header-copy" },
                h("h2", null, "Plugins"),
                h("p", null, `${enabledCount} enabled · ${scopeLabel}`)
            ),
            h(
                "div",
                { className: "wf-content-search" },
                h(
                    "div",
                    { className: "wf-search-box" },
                    SearchIcon({ size: 16, className: "wf-search-icon" }),
                    h("input", {
                        type: "text",
                        className: "wf-search-input",
                        placeholder: "Search plugins",
                        "aria-label": "Search plugins",
                        value: props.searchQuery ?? "",
                        onChange: (e: { target: { value: string } }) => {
                            props.onSearch?.(e.target.value);
                            props.onUpdate?.();
                        }
                    }),
                    query
                        ? h(
                              "button",
                              {
                                  type: "button",
                                  className: "wf-search-clear",
                                  "aria-label": "Clear plugin search",
                                  title: "Clear search",
                                  onClick: () => {
                                      props.onSearch?.("");
                                      props.onUpdate?.();
                                  }
                              },
                              CloseIcon({ size: 14 })
                          )
                        : null
                )
            )
        ),

        populated.length > 1
            ? h(
                  "div",
                  { className: "wf-filter-bar" },
                  h(
                      "button",
                      {
                          type: "button",
                          className: `wf-filter-chip${category === "all" ? " active" : ""}`,
                          "aria-pressed": category === "all",
                          onClick: () => {
                              props.onCategory?.("all");
                              props.onUpdate?.();
                          }
                      },
                      "All"
                  ),
                  populated.map(c =>
                      h(
                          "button",
                          {
                              type: "button",
                              key: c.id,
                              className: `wf-filter-chip${category === c.id ? " active" : ""}`,
                              "aria-pressed": category === c.id,
                              onClick: () => {
                                  props.onCategory?.(c.id);
                                  props.onUpdate?.();
                              }
                          },
                          c.label
                      )
                  )
              )
            : null,

        visible.length === 0
            ? EmptyState(query)
            : h(
                  "div",
                  { className: "wf-plugin-list wf-stagger" },
                  visible.map((entry, index) => PluginRow(entry, props, index))
              )
    );
}

function EmptyState(query: string): Node {
    return h(
        "div",
        { className: "wf-empty-state" },
        query
            ? h("span", { className: "wf-empty-state-icon" }, SearchIcon({ size: 20 }))
            : h("span", { className: "wf-empty-state-icon" }, PluginIcon({ size: 20 })),
        query
            ? [
                  h("span", { className: "wf-empty-state-title", key: "t" }, `No matches for "${query}"`),
                  h(
                      "span",
                      { className: "wf-empty-state-hint", key: "h" },
                      "Try a shorter search, or clear the category filter."
                  )
              ]
            : [
                  h("span", { className: "wf-empty-state-title", key: "t" }, "Nothing here yet"),
                  h(
                      "span",
                      { className: "wf-empty-state-hint", key: "h" },
                      "No plugins live in this category."
                  )
              ]
    );
}

function PluginRow(entry: Entry, props: PluginsViewProps, index: number): Node {
    const { def, risk } = entry;
    const on = isEnabled(def.id);
    const open = props.expanded === def.id;
    const hasDetail = Boolean(def.settings) || def.permissions.length > 0 || Boolean(def.caveat);
    const failure = failureOf(def.id);
    const features = featuresOf(def.id);
    const issues = features.filter(
        feature => feature.state === "degraded" || feature.state === "unsupported"
    );
    const warningLabel = riskLabel(risk, def.accountRisk);
    const warningTooltip = riskTooltip(risk, def.permissions, def.accountRisk);

    return h(
        "div",
        {
            key: def.id,
            className: `wf-plugin-card${open ? " open" : ""}`,
            style: { "--i": String(index) } as Record<string, string>
        },
        h(
            "div",
            { className: "wf-plugin-header" },
            h(
                "div",
                { className: "wf-plugin-identity" },
                h(
                    "span",
                    { className: `wf-plugin-avatar${on ? "" : " off"}`, "aria-hidden": true },
                    def.name.charAt(0)
                ),
                h(
                    "div",
                    { className: "wf-plugin-body" },
                    h(
                        "div",
                        { className: "wf-plugin-name-row" },
                        h(
                            "span",
                            { className: "wf-plugin-name" },
                            highlightMatches(def.name, props.searchQuery ?? "")
                        ),
                        // No chip for `safe`: a badge on everything is a badge on
                        // nothing, and the ones that matter stop standing out.
                        risk === "safe"
                            ? null
                            : h(
                                  "span",
                                  {
                                      className: `wf-risk-chip ${risk}`,
                                      title: warningTooltip,
                                      "aria-label": warningTooltip,
                                      tabIndex: 0
                                  },
                                  warningLabel
                              )
                    ),
                    h("p", { className: "wf-plugin-desc" }, def.description),
                    // Only shown when the truth differs from the switch, so the
                    // panel never claims something is running when it is not.
                    on && !isRunning(def.id)
                        ? h("p", { className: "wf-plugin-problem" }, failure ?? "on, but not running")
                        : on && issues.length
                          ? h(
                                "p",
                                { className: "wf-plugin-problem" },
                                issues.map(issue => `${issue.name}: ${issue.detail}`).join(" ")
                            )
                          : null,
                    open && on && isRunning(def.id)
                        ? h(
                              "div",
                              { className: "wf-plugin-desc", "aria-label": "Feature availability" },
                              features.length
                                  ? features.map(feature =>
                                        h("p", { key: feature.name }, `${feature.name}: ${feature.detail}`)
                                    )
                                  : "Plugin started. Feature availability has not been verified in this session."
                          )
                        : null
                )
            ),
            h(
                "div",
                { className: "wf-plugin-actions" },
                h(
                    "label",
                    { className: "wf-switch", title: on ? `Turn off ${def.name}` : `Turn on ${def.name}` },
                    h("input", {
                        type: "checkbox",
                        "aria-label": `${on ? "Disable" : "Enable"} ${def.name}`,
                        checked: on,
                        onChange: (e: { target: { checked: boolean } }) => {
                            toggle(def.id, e.target.checked);
                            props.onUpdate?.();
                        }
                    }),
                    h("span", { className: "wf-slider" })
                ),
                hasDetail
                    ? h(
                          "button",
                          {
                              type: "button",
                              className: "wf-plugin-expand",
                              "aria-expanded": open,
                              "aria-controls": `wf-plugin-detail-${def.id}`,
                              "aria-label": open ? `Hide ${def.name} details` : `Show ${def.name} details`,
                              title: open ? "Hide details" : "Show details",
                              onClick: () => {
                                  props.onExpand?.(open ? undefined : def.id);
                                  props.onUpdate?.();
                              }
                          },
                          ChevronIcon({ size: 18, direction: open ? "down" : "right" })
                      )
                    : null
            )
        ),

        hasDetail
            ? h(
                  "div",
                  {
                      id: `wf-plugin-detail-${def.id}`,
                      className: `wf-detail-clip${open ? " open" : ""}`,
                      "aria-hidden": !open,
                      inert: !open
                  },
                  h("div", { className: "wf-detail-inner" }, PluginDetail(entry, props))
              )
            : null
    );
}

function PluginDetail(entry: Entry, props: PluginsViewProps): Node {
    const { def } = entry;
    const permissions = explain(def.permissions);
    const enabled = isEnabled(def.id);

    return h(
        "div",
        { className: "wf-plugin-detail" },
        def.caveat ? h("p", { className: "wf-plugin-caveat" }, def.caveat) : null,

        def.settings && !enabled
            ? h(
                  "p",
                  { className: "wf-option-disabled-note", role: "note" },
                  "Turn on the plugin to edit these options. Your current values are saved."
              )
            : null,

        def.settings
            ? h(
                  "div",
                  { className: "wf-opt-list" },
                  OptionRows(def.id, def.settings, props.onUpdate, enabled)
              )
            : null,

        permissions.length > 0
            ? h(
                  "div",
                  { className: "wf-perm-block" },
                  h("span", { className: "wf-perm-title" }, "This plugin can"),
                  h(
                      "ul",
                      { className: "wf-perm-list" },
                      permissions.map(line => h("li", { key: line }, line))
                  )
              )
            : null,

        h(
            "div",
            { className: "wf-plugin-meta" },
            `v${def.version} · ${def.authors.join(", ")}`,
            def.dependencies?.length ? ` · needs ${def.dependencies.join(", ")}` : ""
        )
    );
}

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
    getDiskPluginErrors,
    getOpenPluginsBridge,
    getRefreshPluginsBridge,
    matches,
    type Permission,
    type PluginAccountRisk,
    type PluginCategory,
    riskOf,
    toggle
} from "../../../plugins";
import { failureOf, featuresOf, isEnabled, isRunning } from "../../../plugins/manager";
import { h, type Node } from "../../host";
import {
    ArrowUpRightIcon,
    CheckIcon,
    ChevronIcon,
    CloseIcon,
    PluginIcon,
    RefreshIcon,
    SearchIcon
} from "../../icons";
import { getFolderFeedback, runFolderAction } from "../plugin-folder-actions";
import { OptionRows } from "./OptionRows";
import { RewindStorageSection } from "./RewindStorageSection";

export type PluginFilter = PluginCategory | "all" | "custom";

export interface PluginsViewProps {
    entries: readonly Entry[];
    searchQuery?: string | undefined;
    category?: PluginFilter | undefined;
    expanded?: string | undefined;
    onCategory?: ((category: PluginFilter) => void) | undefined;
    onSearch?: ((query: string) => void) | undefined;
    onExpand?: ((id: string | undefined) => void) | undefined;
    onUpdate?: (() => void) | undefined;
}

const RISK_LABEL = { safe: "", caution: "Caution", risky: "High risk" } as const;

/**
 * Per-card disclosure state for "Status & permissions", collapsed by default
 * whenever a plugin drawer is opened.
 */
const expandedDiagnostics = new Set<string>();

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
    const openPluginsBridge = getOpenPluginsBridge();
    const refreshPluginsBridge = getRefreshPluginsBridge();
    const canOpenPlugins = typeof openPluginsBridge === "function";
    const canRefreshPlugins = typeof refreshPluginsBridge === "function";
    const diskErrors = getDiskPluginErrors();
    const feedback = getFolderFeedback();
    const busy = feedback.phase === "pending";
    const openPhase = feedback.action === "open" ? feedback.phase : "idle";
    const scanPhase = feedback.action === "scan" ? feedback.phase : "idle";

    const customEntries = props.entries.filter(e => !e.def.required && e.origin === "custom");
    const customCount = customEntries.length;

    const visible = props.entries.filter(
        entry =>
            (category === "custom"
                ? entry.origin === "custom"
                : category === "all" || entry.def.category === category) &&
            matches(entry.def, query) &&
            // A plugin core cannot switch off is not a choice, so it is not listed.
            !entry.def.required
    );

    // Only categories that have something in them, and only counted against the
    // current search — an empty pill is a dead end.
    const populated = CATEGORIES.filter(c =>
        props.entries.some(e => e.def.category === c.id && matches(e.def, query) && !e.def.required)
    );
    const byName = (a: Entry, b: Entry) => a.def.name.localeCompare(b.def.name);
    const enabledEntries = visible.filter(e => isEnabled(e.def.id)).sort(byName);
    const disabledEntries = visible.filter(e => !isEnabled(e.def.id)).sort(byName);
    const enabledCount = enabledEntries.length;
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

        h(
            "div",
            { className: "wf-filter-bar" },
            h(
                "div",
                { className: "wf-filter-chips" },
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
                ),
                h(
                    "button",
                    {
                        type: "button",
                        className: `wf-filter-chip wf-filter-chip--custom${category === "custom" ? " active" : ""}${customCount > 0 ? " has-custom" : ""}`,
                        "aria-pressed": category === "custom",
                        title:
                            customCount > 0
                                ? `${customCount} custom plugin${customCount === 1 ? "" : "s"} installed`
                                : "No custom plugins installed yet",
                        onClick: () => {
                            props.onCategory?.("custom");
                            props.onUpdate?.();
                        }
                    },
                    customCount > 0 ? `Custom · ${customCount}` : "Custom"
                )
            ),
            h(
                "div",
                { className: "wf-filter-actions" },
                h(
                    "button",
                    {
                        type: "button",
                        className: "wf-btn-secondary wf-plugins-folder-btn wf-folder-action",
                        disabled: !canOpenPlugins,
                        "aria-disabled": !canOpenPlugins || busy,
                        "aria-busy": openPhase === "pending",
                        "data-phase": openPhase,
                        title:
                            openPhase !== "idle"
                                ? feedback.message
                                : canOpenPlugins
                                  ? "Open the WhatsForge plugins folder to add custom plugins or remove built-ins"
                                  : "The installed WhatsForge loader is required",
                        onClick: () => void runFolderAction("open")
                    },
                    h("span", null, "Add plugin"),
                    FolderActionIcon(openPhase, ArrowUpRightIcon({ size: 15 }))
                ),
                h(
                    "button",
                    {
                        type: "button",
                        className: "wf-btn-secondary wf-plugins-refresh-btn wf-folder-action",
                        disabled: !canRefreshPlugins,
                        "aria-disabled": !canRefreshPlugins || busy,
                        "aria-busy": scanPhase === "pending",
                        "data-phase": scanPhase,
                        title:
                            scanPhase !== "idle"
                                ? feedback.message
                                : canRefreshPlugins
                                  ? "Rescan the plugins folder"
                                  : "The installed WhatsForge loader is required",
                        "aria-label": scanPhase !== "idle" ? feedback.message : "Refresh plugins",
                        onClick: () => void runFolderAction("scan")
                    },
                    FolderActionIcon(scanPhase, RefreshIcon({ size: 15 }))
                )
            )
        ),
        h(
            "div",
            {
                className: feedback.phase === "error" ? "wf-folder-error" : "wf-folder-status",
                role: "status",
                "aria-atomic": true
            },
            feedback.message
        ),

        diskErrors.length > 0 && (category === "all" || category === "custom")
            ? h(
                  "div",
                  { className: "wf-plugin-errors", role: "alert" },
                  h(
                      "div",
                      { className: "wf-plugin-errors-title" },
                      `${diskErrors.length} plugin folder${diskErrors.length === 1 ? "" : "s"} failed to load`
                  ),
                  diskErrors.map(err =>
                      h(
                          "div",
                          { key: err.folder, className: "wf-plugin-error-item" },
                          `${err.folder}: ${err.message}`
                      )
                  )
              )
            : null,

        visible.length === 0
            ? EmptyState(query, category, canOpenPlugins && !busy, () => void runFolderAction("open"))
            : enabledEntries.length > 0 && disabledEntries.length > 0
              ? [
                    h(
                        "h3",
                        { key: "enabled-heading", className: "wf-plugin-group-title" },
                        `Enabled · ${enabledEntries.length}`
                    ),
                    h(
                        "div",
                        { key: "enabled-list", className: "wf-plugin-list" },
                        enabledEntries.map(entry => PluginRow(entry, props))
                    ),
                    h(
                        "h3",
                        { key: "disabled-heading", className: "wf-plugin-group-title" },
                        `Disabled · ${disabledEntries.length}`
                    ),
                    h(
                        "div",
                        { key: "disabled-list", className: "wf-plugin-list" },
                        disabledEntries.map(entry => PluginRow(entry, props))
                    )
                ]
              : h(
                    "div",
                    { className: "wf-plugin-list" },
                    [...enabledEntries, ...disabledEntries].map(entry => PluginRow(entry, props))
                )
    );
}

function FolderActionIcon(phase: string, idle: Node): Node {
    return h(
        "span",
        { className: "wf-folder-icon", "aria-hidden": true },
        phase === "success"
            ? CheckIcon({ size: 16 })
            : phase === "error"
              ? CloseIcon({ size: 15 })
              : phase === "pending"
                ? RefreshIcon({ size: 15 })
                : idle
    );
}

function EmptyState(
    query: string,
    category: PluginFilter,
    canOpenFolder: boolean,
    onOpenFolder: () => void
): Node {
    const isCustom = category === "custom" && !query;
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
            : isCustom
              ? [
                    h("span", { className: "wf-empty-state-title", key: "t" }, "No custom plugins yet"),
                    h(
                        "span",
                        { className: "wf-empty-state-hint", key: "h" },
                        "Drop a plugin folder containing index.js into the plugins folder, then click Refresh. Deleting any built-in folder removes it from WhatsForge."
                    ),
                    canOpenFolder
                        ? h(
                              "button",
                              {
                                  type: "button",
                                  key: "btn",
                                  className: "wf-btn-secondary",
                                  onClick: onOpenFolder
                              },
                              "Open plugins folder",
                              ArrowUpRightIcon({ size: 15 })
                          )
                        : null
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

function PluginRow(entry: Entry, props: PluginsViewProps): Node {
    const { def, risk } = entry;
    const on = isEnabled(def.id);
    const open = props.expanded === def.id;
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
            className: `wf-plugin-card${open ? " open" : ""}`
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
                        entry.origin === "custom"
                            ? h(
                                  "span",
                                  {
                                      className: "wf-custom-badge",
                                      title: entry.folder
                                          ? `Loaded from plugins/${entry.folder}`
                                          : "Custom plugin"
                                  },
                                  "Custom"
                              )
                            : null,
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
                              ),
                        on && !isRunning(def.id)
                            ? h(
                                  "span",
                                  {
                                      className: "wf-risk-chip risky",
                                      title: failure ?? "Plugin is enabled, but not running.",
                                      "aria-label": failure ?? "Plugin is enabled, but not running."
                                  },
                                  "Not running"
                              )
                            : on && issues.length > 0
                              ? h(
                                    "span",
                                    {
                                        className: "wf-risk-chip caution",
                                        title: issues.map(i => `${i.name}: ${i.detail}`).join(" "),
                                        "aria-label": issues.map(i => `${i.name}: ${i.detail}`).join(" ")
                                    },
                                    "Attention"
                                )
                              : null
                    ),
                    h("p", { className: "wf-plugin-desc" }, def.description)
                )
            ),
            h(
                "div",
                { className: "wf-plugin-actions" },
                h(
                    "button",
                    {
                        type: "button",
                        className: "wf-plugin-expand",
                        "aria-expanded": open,
                        "aria-controls": `wf-plugin-detail-${def.id}`,
                        "aria-label": open ? `Hide ${def.name} details` : `Show ${def.name} details`,
                        title: open ? "Hide details" : "Show details",
                        onClick: () => {
                            if (open) expandedDiagnostics.delete(def.id);
                            props.onExpand?.(open ? undefined : def.id);
                            props.onUpdate?.();
                        }
                    },
                    ChevronIcon({ size: 18, direction: open ? "down" : "right" })
                ),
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
                )
            )
        ),

        h(
            "div",
            {
                id: `wf-plugin-detail-${def.id}`,
                className: `wf-detail-clip${open ? " open" : ""}`,
                "aria-hidden": !open,
                inert: !open
            },
            h("div", { className: "wf-detail-inner" }, PluginDetail(entry, props))
        )
    );
}

function PluginDetail(entry: Entry, props: PluginsViewProps): Node {
    const { def } = entry;
    const permissions = explain(def.permissions);
    const enabled = isEnabled(def.id);
    const running = isRunning(def.id);
    const failure = failureOf(def.id);
    const features = featuresOf(def.id);
    const diagOpen = props.expanded === def.id && expandedDiagnostics.has(def.id);

    return h(
        "div",
        { className: "wf-plugin-drawer" },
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

        def.id === "anti-revoke" ? RewindStorageSection(props.onUpdate) : null,

        def.caveat ? h("p", { className: "wf-plugin-caveat" }, def.caveat) : null,

        h(
            "div",
            { className: "wf-drawer-disclosure" },
            h(
                "button",
                {
                    type: "button",
                    className: "wf-disclosure-toggle",
                    "aria-expanded": diagOpen,
                    "aria-controls": `wf-plugin-diag-${def.id}`,
                    onClick: () => {
                        if (expandedDiagnostics.has(def.id)) expandedDiagnostics.delete(def.id);
                        else expandedDiagnostics.add(def.id);
                        props.onUpdate?.();
                    }
                },
                ChevronIcon({ size: 13, direction: diagOpen ? "down" : "right" }),
                "Status & permissions"
            ),
            diagOpen
                ? h(
                      "div",
                      { id: `wf-plugin-diag-${def.id}`, className: "wf-drawer-disclosure-body" },
                      h(
                          "div",
                          { className: "wf-drawer-status-list" },
                          !enabled
                              ? StatusRow("Runtime", "Plugin is turned off.")
                              : !running
                                ? StatusRow("Runtime", failure ?? "On, but not running.", true)
                                : features.length > 0
                                  ? features.map(feature =>
                                        StatusRow(
                                            feature.name,
                                            feature.detail,
                                            feature.state === "degraded" || feature.state === "unsupported"
                                        )
                                    )
                                  : StatusRow(
                                        "Runtime",
                                        "Plugin started. Feature availability has not been verified in this session."
                                    )
                      ),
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
                  )
                : null
        )
    );
}

function StatusRow(name: string, detail: string, isIssue = false): Node {
    return h(
        "div",
        { key: name, className: "wf-drawer-status-row" },
        h("span", { className: "wf-drawer-status-name" }, name),
        h("span", { className: `wf-drawer-status-detail${isIssue ? " is-issue" : ""}` }, detail)
    );
}

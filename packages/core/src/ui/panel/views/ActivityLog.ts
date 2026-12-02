import { LOG_HISTORY_LIMIT, type LogEntry, type LogLevel, recentLogs, subscribeLogs } from "../../../log";
import { h, type Node, react } from "../../host";

const labels: Record<LogLevel, string> = { info: "Info", debug: "Debug", warn: "Warning", error: "Error" };
const timeFormat = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
});

function LogRow(entry: LogEntry): Node {
    const time = new Date(entry.time);
    return h(
        "li",
        { key: entry.id, className: `wf-event wf-event--${entry.level}` },
        h("span", { className: "wf-event-level" }, labels[entry.level]),
        h(
            "div",
            { className: "wf-event-copy" },
            h("p", { className: "wf-event-message" }, entry.message),
            h("span", { className: "wf-event-source" }, entry.scope)
        ),
        h(
            "time",
            { className: "wf-event-time", dateTime: time.toISOString(), title: time.toLocaleString() },
            timeFormat.format(time)
        )
    );
}

export function ActivityLog(): Node {
    const host = react();
    const logs = recentLogs(LOG_HISTORY_LIMIT).toReversed();
    const issues = logs.filter(entry => entry.level === "warn" || entry.level === "error");
    const selection = host?.useState?.<"all" | "issues">(issues.length ? "issues" : "all");
    const filter = selection?.[0] ?? "all";
    const visible = filter === "issues" ? issues : logs;
    const refresh = host?.useState?.(0)[1];
    host?.useEffect?.(() => {
        if (!refresh) return;
        // Batch bursts, and only listen while the log is on screen.
        let pending: ReturnType<typeof setTimeout> | undefined;
        const schedule = () => {
            if (pending !== undefined) return;
            pending = setTimeout(() => {
                pending = undefined;
                refresh(version => version + 1);
            }, 180);
        };
        const unsubscribe = subscribeLogs(schedule);
        schedule();
        return () => {
            unsubscribe();
            clearTimeout(pending);
        };
    }, [refresh]);

    return h(
        "section",
        { "aria-labelledby": "wf-activity-heading" },
        h("h3", { id: "wf-activity-heading", className: "wf-settings-heading" }, "Activity log"),
        h(
            "div",
            { className: "wf-group-card wf-activity-card" },
            h(
                "div",
                { className: "wf-activity-toolbar" },
                h(
                    "div",
                    { className: "wf-activity-filters", role: "group", "aria-label": "Filter activity" },
                    selection
                        ? (["all", "issues"] as const).map(key =>
                              h(
                                  "button",
                                  {
                                      key,
                                      type: "button",
                                      className: "wf-activity-filter",
                                      "aria-pressed": filter === key,
                                      onClick: () => selection[1](key)
                                  },
                                  key === "all" ? "All events" : "Warnings & errors",
                                  h(
                                      "span",
                                      { className: "wf-filter-count" },
                                      key === "all" ? logs.length : issues.length
                                  )
                              )
                          )
                        : null
                ),
                h("span", { className: "wf-event-order" }, "Newest first")
            ),
            visible.length
                ? h(
                      "ul",
                      {
                          className: "wf-activity-list",
                          "aria-label": "Recent WhatsForge events",
                          tabIndex: 0
                      },
                      visible.map(LogRow)
                  )
                : h(
                      "p",
                      { className: "wf-detail-empty" },
                      filter === "issues"
                          ? "No warnings or errors in recent activity."
                          : "No events recorded yet. New activity will appear here."
                  )
        )
    );
}

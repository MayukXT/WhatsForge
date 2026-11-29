import type { StoredMessageHistory } from "./history";

const dayFormat = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short", year: "numeric" });
const clockFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

export function revisionTime(timestamp: number | undefined, includeDay = false): HTMLTimeElement {
    const time = document.createElement("time");
    const date = new Date(timestamp ?? Number.NaN);
    if (!Number.isFinite(date.getTime())) return time;
    time.dateTime = date.toISOString();
    time.title = date.toLocaleString();
    const clock = clockFormat.format(date);
    time.textContent = includeDay ? `${dayFormat.format(date)} · ${clock}` : clock;
    return time;
}

export const UP_LEFT_ARROW_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M19 17.59 8.41 7H17V5H5v12h2V8.41L17.59 19 19 17.59Z"/></svg>`;

export function revisionTimeline(
    record: StoredMessageHistory,
    isDeleted: boolean,
    onPlaceVersion?: (text: string, label: string) => void
): HTMLOListElement {
    const list = document.createElement("ol");
    list.className = "wf-rewind-timeline";
    list.setAttribute("aria-label", "Message versions, oldest first");
    let previousDay = "";
    for (const [index, revision] of record.revisions.entries()) {
        const row = document.createElement("li");
        row.className = "wf-rewind-version-card";
        const time = revisionTime(revision.timestamp);
        const day = time.dateTime && dayFormat.format(revision.timestamp);
        if (day && day !== previousDay) {
            const heading = document.createElement("h4");
            heading.className = "wf-version-day";
            heading.textContent = day;
            row.append(heading);
        }
        previousDay = day;
        const meta = document.createElement("div");
        meta.className = "wf-version-meta";
        const label = document.createElement("span");
        const kind =
            index === 0
                ? "Original"
                : index < record.revisions.length - 1
                  ? "Edit"
                  : isDeleted
                    ? "Last before delete"
                    : "Current";
        const fullLabel = `Version ${index + 1} (${kind})`;
        label.textContent = fullLabel;
        meta.append(label, time);
        const isLastRevision = index === record.revisions.length - 1;
        if (onPlaceVersion && (revision.text || (isLastRevision && record.attachment))) {
            const place = document.createElement("button");
            place.type = "button";
            place.className = "wf-rewind-icon-btn wf-version-place-btn";
            place.title = `Show ${fullLabel} in chat bubble`;
            place.setAttribute("aria-label", `Show ${fullLabel} in chat bubble`);
            place.innerHTML = UP_LEFT_ARROW_SVG;
            place.addEventListener("click", () => onPlaceVersion(revision.text, fullLabel));
            meta.append(place);
        }
        row.append(meta);
        if (revision.text) {
            const message = document.createElement("p");
            message.className = "wf-version-body";
            message.dir = "auto";
            message.textContent = revision.text;
            row.append(message);
        }
        list.append(row);
    }
    return list;
}

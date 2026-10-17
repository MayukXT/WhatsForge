import { definePlugin, type PluginContext } from "@whatsforge/core";
import { isMessageBubble } from "../shared/safety";

/**
 * Detailed Timestamps.
 *
 * Replaces WhatsApp's default rounded time display with exact customizable
 * timestamps: 24h / 12h formatting, seconds, full calendar dates, hover date
 * tooltips, and developer millisecond precision.
 *
 * Uses `WAWebClock.Clock` with local skew correction so time formatting stays
 * consistent across chat bubbles and the sidebar chat list.
 */
export default definePlugin({
    id: "detailed-timestamps",
    name: "Detailed timestamps",
    description: "Show the exact time on every message with seconds, dates, and precision options.",
    authors: ["WhatsForge"],
    version: "1.1.0",
    category: "utility",
    tags: ["time", "messages", "clock", "precision"],
    searchTerms: ["clock", "seconds", "date", "24 hour", "12 hour", "exact time", "am pm", "milliseconds"],
    // messages:read because the hover tooltip reads the message's own send time
    // out of MsgCollection; without it the tooltip would have to guess.
    permissions: ["ui", "messages:read"],
    compatibility: ctx => {
        const clock = ctx.module("WAWebClock")?.Clock as Record<string, unknown> | undefined;
        return typeof clock?.timestampStr === "function"
            ? true
            : "WAWebClock.Clock.timestampStr is unavailable";
    },

    settings: {
        clock: {
            type: "select",
            label: "Time format",
            default: "24h",
            choices: [
                { value: "system", label: "Follow WhatsApp" },
                { value: "24h", label: "24-hour (17:04:22)" },
                { value: "12h", label: "12-hour (05:04:22 PM)" }
            ]
        },
        showSeconds: {
            type: "boolean",
            label: "Show seconds",
            hint: "Displays seconds (:ss) across chat bubbles and the chat list.",
            default: true
        },
        showDate: {
            type: "boolean",
            label: "Always show full date",
            hint: "Prepends DD/MM/YYYY to all message timestamps.",
            default: false
        },
        showDateOnHover: {
            type: "boolean",
            label: "Show date on hover",
            hint: "Hovering over any timestamp displays the full date in a clean tooltip.",
            default: true
        },
        showMilliseconds: {
            type: "boolean",
            label: "Show millisecond digits (Developer)",
            hint: "Displays .SSS from the available timestamp. Second-resolution messages do not gain millisecond precision.",
            default: false
        }
    },

    start(ctx) {
        const module = ctx.module("WAWebClock");
        const clock = module?.Clock as Record<string, unknown> | undefined;
        if (typeof clock?.timestampStr !== "function") {
            ctx.log.warn("WAWebClock.Clock did not resolve — timestamps left alone");
            return;
        }

        const pad = (n: number, digits = 2) => String(n).padStart(digits, "0");

        const skew = (): number => {
            const get = clock.getSkew;
            const value = typeof get === "function" ? (get as () => unknown).call(clock) : 0;
            return typeof value === "number" && Number.isFinite(value) ? value : 0;
        };

        const is24Hour = (): boolean => {
            const choice = ctx.settings.clock;
            if (choice === "24h") return true;
            if (choice === "12h") return false;
            const get = clock.getIs24Hour;
            return typeof get === "function" ? (get as () => unknown).call(clock) === true : true;
        };

        const format = (seconds: number): string => {
            const at = new Date((seconds + skew()) * 1000);
            const twelve = !is24Hour();
            const hours = twelve ? at.getHours() % 12 || 12 : at.getHours();

            let timePart = `${twelve ? hours : pad(hours)}:${pad(at.getMinutes())}`;
            if (ctx.settings.showSeconds === true) {
                timePart += `:${pad(at.getSeconds())}`;
            }
            if (ctx.settings.showMilliseconds === true) {
                timePart += `.${pad(at.getMilliseconds(), 3)}`;
            }
            if (twelve) {
                timePart += at.getHours() < 12 ? " AM" : " PM";
            }

            if (ctx.settings.showDate === true) {
                const datePart = `${pad(at.getDate())}/${pad(at.getMonth() + 1)}/${at.getFullYear()}`;
                return `${datePart} ${timePart}`;
            }

            return timePart;
        };

        ctx.wrap(
            clock,
            "timestampStr",
            (original, ...args) => {
                const at = args[0];
                if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return original(...args);
                if (!Number.isFinite(new Date((at + skew()) * 1000).getTime())) return original(...args);
                return format(at);
            },
            "Clock.timestampStr"
        );

        setupHoverDateTooltips(ctx, skew);
    },

    settingsChanged() {
        clearHoverDates?.();
    }
});

let clearHoverDates: (() => void) | undefined;

function setupHoverDateTooltips(ctx: PluginContext, getSkew: () => number): void {
    const originalTitles = new WeakMap<HTMLElement, string | null>();
    const appliedTitles = new WeakMap<HTMLElement, string>();
    const restore = (node: HTMLElement) => {
        const original = originalTitles.get(node);
        if (original === undefined) return;
        if (node.getAttribute("title") === appliedTitles.get(node)) {
            if (original === null) node.removeAttribute("title");
            else node.setAttribute("title", original);
        }
        node.removeAttribute("data-wf-hover-date");
        originalTitles.delete(node);
        appliedTitles.delete(node);
    };

    clearHoverDates = () => {
        for (const node of document.querySelectorAll<HTMLElement>("[data-wf-hover-date]")) restore(node);
    };
    ctx.dispose(() => {
        clearHoverDates?.();
        clearHoverDates = undefined;
    });

    ctx.listen(document, "mouseover", event => {
        const target = event.target as HTMLElement | null;
        if (!target) return;

        const timeNode = target.closest<HTMLElement>(
            "[data-testid*='msg-meta'] span, [data-testid*='message-meta'] span, div[class*='meta'] span"
        );
        if (!timeNode) return;

        const bubble = timeNode.closest<HTMLElement>("div[data-id]");
        if (!isMessageBubble(bubble)) return;

        if (ctx.settings.showDateOnHover !== true) {
            restore(timeNode);
            return;
        }
        const id = bubble.getAttribute("data-id") || "";
        if (timeNode.getAttribute("data-wf-hover-date") === id) return;
        restore(timeNode);

        // This used to read Date.now(), so every message in the chat claimed to
        // have been sent today. The bubble's data-id is the serialized message key,
        // which is exactly how MsgCollection is indexed.
        const sent = sentAt(ctx, id);
        if (sent === undefined) return;

        originalTitles.set(timeNode, timeNode.getAttribute("title"));
        timeNode.setAttribute("data-wf-hover-date", id);
        const stamp = new Date((sent + getSkew()) * 1000);
        if (!Number.isFinite(stamp.getTime())) return;
        timeNode.setAttribute(
            "title",
            stamp.toLocaleDateString(undefined, {
                weekday: "short",
                year: "numeric",
                month: "short",
                day: "numeric"
            })
        );
        appliedTitles.set(timeNode, timeNode.getAttribute("title")!);
    });
}

/** The message's own send time in seconds, or undefined if it is not in the collection. */
function sentAt(ctx: PluginContext, serialized: string): number | undefined {
    if (!serialized) return undefined;
    const store = ctx.alias("messages") as
        | { MsgCollection?: { get?: (id: string) => Record<string, unknown> | undefined } }
        | undefined;
    const msg = store?.MsgCollection?.get?.(serialized);
    const t = msg?.t;
    return typeof t === "number" && Number.isFinite(t) && t > 0 ? t : undefined;
}

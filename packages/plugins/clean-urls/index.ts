import { definePlugin, type PluginContext } from "@whatsforge/core";

/**
 * Conservative on purpose. `t` is missing because YouTube uses it for the start
 * time, and `s` because it means something different on every site — a link that
 * loses its meaning is worse than a link that carries a tag.
 */
const DEFAULT_PARAMS = [
    "utm_*",
    "fbclid",
    "gclid",
    "dclid",
    "msclkid",
    "igshid",
    "igsh",
    "si",
    "mc_cid",
    "mc_eid",
    "ref_src",
    "ref_url",
    "_branch_match_id",
    "vero_id",
    "yclid"
];

/**
 * Tracking parameters are stripped at two points: when you paste a link into the
 * composer, and when you click one someone sent you. Deliberately *not* on the send
 * path — rewriting an outgoing message means holding `messages:send`, and a privacy
 * plugin that has to be allowed to send as you is a bad trade. Cleaning on paste
 * gets the same result, and you can see it happen before you hit enter.
 */
export default definePlugin({
    id: "clean-urls",
    name: "Clean links",
    description: "Strip tracking parameters from pasted, copied and opened links.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "privacy",
    tags: ["links", "tracking"],
    searchTerms: ["utm", "fbclid", "referrer", "share link", "clean url", "igshid"],
    permissions: ["ui"],

    settings: {
        onCopy: {
            type: "boolean",
            label: "Clean links in copied message text",
            hint: "Applies to selected message text copied to the clipboard.",
            default: true
        },
        onPaste: {
            type: "boolean",
            label: "Clean links I paste",
            default: true
        },
        onOpen: {
            type: "boolean",
            label: "Clean links I open",
            hint: "Rewrites the address before the page loads, so the site never sees the tag.",
            default: true
        },
        params: {
            type: "string",
            label: "Parameters to remove",
            hint: "One per line. A name ending in * removes everything starting with it.",
            multiline: true,
            default: DEFAULT_PARAMS.join("\n"),
            validate: value =>
                value.split("\n").some(line => line.trim().length > 0)
                    ? true
                    : "Add at least one parameter, or switch the plugin off."
        }
    },

    start(ctx) {
        ctx.listen(
            document,
            "copy",
            event => {
                if (ctx.settings.onCopy !== true) return;
                const selection = window.getSelection();
                const node = selection?.anchorNode;
                const element = node instanceof Element ? node : node?.parentElement;
                if (!element?.closest("#main .message-in, #main .message-out")) return;
                const text = selection?.toString() ?? "";
                const cleaned = cleanAll(text, matcher(ctx));
                const clipboard = (event as ClipboardEvent).clipboardData;
                if (clipboard && cleaned !== text) {
                    clipboard.setData("text/plain", cleaned);
                    event.preventDefault();
                }
            },
            { capture: true }
        );
        ctx.listen(
            document,
            "paste",
            event => {
                if (ctx.settings.onPaste !== true) return;
                const target = event.target;
                if (!(target instanceof Element) || !target.closest("#main footer [contenteditable='true']"))
                    return;
                const clip = (event as ClipboardEvent).clipboardData;
                const text = clip?.getData("text/plain");
                if (!text) return;

                const cleaned = cleanAll(text, matcher(ctx));
                if (cleaned === text) return;

                // Only intercept once we know we changed something, and insert via
                // execCommand rather than touching the DOM: WhatsApp's composer is a
                // contenteditable with its own input handling, and this is the one
                // route that fires the events it is listening for.
                let inserted = false;
                try {
                    inserted = document.execCommand("insertText", false, cleaned);
                } catch {
                    inserted = false;
                }
                if (inserted) event.preventDefault();
            },
            { capture: true }
        );

        ctx.listen(
            document,
            "click",
            event => {
                if (ctx.settings.onOpen !== true) return;
                const target = event.target;
                if (!(target instanceof Element)) return;
                if (!target.closest("#main")) return;
                const anchor = target.closest("a[href]");
                if (!(anchor instanceof HTMLAnchorElement)) return;

                const cleaned = cleanOne(anchor.href, matcher(ctx));
                if (cleaned !== anchor.href) anchor.href = cleaned;
            },
            // Capture, so the address is already rewritten by the time WhatsApp's own
            // click handler reads it and hands the link to the browser.
            { capture: true }
        );
    }
});

function matcher(ctx: PluginContext): (name: string) => boolean {
    const rules = String(ctx.settings.params ?? "")
        .split("\n")
        .map(line => line.trim().toLowerCase())
        .filter(Boolean);

    return (name: string) => {
        const lower = name.toLowerCase();
        return rules.some(rule =>
            rule.endsWith("*") ? lower.startsWith(rule.slice(0, -1)) : lower === rule
        );
    };
}

function cleanOne(raw: string, drop: (name: string) => boolean): string {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return raw;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return raw;

    const doomed = [...url.searchParams.keys()].filter(drop);
    if (doomed.length === 0) return raw;
    for (const name of doomed) url.searchParams.delete(name);

    // A URL that had `?a=1` and lost it should read `example.com/x`, not
    // `example.com/x?` — the trailing question mark is what gives away a rewrite.
    return url.searchParams.size === 0 ? url.toString().replace(/\?$/, "") : url.toString();
}

/** Rewrites every link inside a block of text, leaving the rest of it alone. */
function cleanAll(text: string, drop: (name: string) => boolean): string {
    return text.replace(/https?:\/\/\S+/gi, match => {
        // Trailing punctuation is far more likely to be a sentence ending than part
        // of the address, and `new URL` would happily swallow it.
        const trailing = /[.,!?;:)\]}'"]+$/.exec(match);
        const tail = trailing?.[0] ?? "";
        const body = tail ? match.slice(0, -tail.length) : match;
        return cleanOne(body, drop) + tail;
    });
}

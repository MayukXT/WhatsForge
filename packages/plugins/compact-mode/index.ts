import { definePlugin, type PluginContext } from "@whatsforge/core";

/**
 * Compact Chat Density.
 *
 * Tightens the chat list rows and message bubbles to fit more conversations
 * on screen, with options for custom row heights, smaller or hidden avatars,
 * and hiding message preview snippets for privacy in public spaces.
 */
export default definePlugin({
    id: "compact-mode",
    name: "Compact chat density",
    description: "Fit more chats on screen by tightening list rows, avatar sizes, and message padding.",
    authors: ["WhatsForge"],
    version: "1.1.0",
    category: "appearance",
    tags: ["density", "layout", "compact", "clean"],
    searchTerms: ["small", "tight", "condensed", "rows", "avatar size", "hide preview", "density"],
    permissions: ["ui"],

    settings: {
        itemHeight: {
            type: "slider",
            label: "Chat list row height",
            default: 52,
            min: 44,
            max: 72,
            step: 2,
            unit: "px"
        },
        avatarSize: {
            type: "select",
            label: "Avatar size",
            default: "small",
            choices: [
                { value: "default", label: "Default (49px)" },
                { value: "small", label: "Small (36px)" },
                { value: "hidden", label: "Hidden" }
            ]
        },
        hidePreviewText: {
            type: "boolean",
            label: "Hide message preview snippet",
            hint: "Shows only contact name and timestamp to maximize privacy in public.",
            default: false
        },
        compactBubbles: {
            type: "boolean",
            label: "Compact message bubbles",
            hint: "Reduces vertical padding inside conversation message bubbles.",
            default: false
        }
    },

    start(ctx) {
        rewrite = ctx.style(generateCss(ctx));
        ctx.dispose(() => {
            rewrite = undefined;
        });
    },

    settingsChanged(ctx) {
        rewrite?.(generateCss(ctx));
    }
});

let rewrite: ((css: string) => void) | undefined;

function generateCss(ctx: PluginContext): string {
    const requestedHeight = Number(ctx.settings.itemHeight);
    const height = Number.isFinite(requestedHeight) ? Math.min(72, Math.max(44, requestedHeight)) : 52;
    const avatars = String(ctx.settings.avatarSize || "small");
    const avatarPx = avatars === "small" ? 36 : 49;

    const row = `#pane-side [role="listitem"]`;
    let css = `
/* Row Height */
${row} > div {
    height: ${height}px !important;
    min-height: ${height}px !important;
}

/* Avatar Sizing */
${row} [data-icon="default-user"],
${row} img {
    width: ${avatarPx}px !important;
    height: ${avatarPx}px !important;
}
`;

    if (avatars === "hidden") {
        css += `
${row} [role="button"] > div:first-child:has(img),
${row} [data-icon="default-user"] {
    display: none !important;
}
`;
    }

    if (ctx.settings.hidePreviewText === true) {
        css += `
${row} [role="gridcell"]:last-child > div:last-child {
    display: none !important;
}
`;
    }

    if (ctx.settings.compactBubbles === true) {
        css += `
#main div.message-in > div,
#main div.message-out > div {
    padding-top: 4px !important;
    padding-bottom: 4px !important;
}
#main div.message-in,
#main div.message-out {
    margin-bottom: 2px !important;
}
`;
    }

    return css;
}

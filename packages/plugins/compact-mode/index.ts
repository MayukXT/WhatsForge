import { definePlugin, type PluginContext } from "@whatsforge/core";
import { chatJidFromRow } from "../shared/surfaces";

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
            hint: "Applies when WhatsApp next renders the chat list. Reopen the list if a height change is waiting.",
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
        appliedHeight = undefined;
        rewrite = ctx.style(generateCss(ctx));
        const bound = new WeakSet<object>();
        const scan = () => {
            const flatList = ctx.module?.("WAWebFlatList.react");
            if (flatList && typeof flatList.FlatList === "function" && !bound.has(flatList)) {
                ctx.wrap(
                    flatList,
                    "FlatList",
                    (original, ...args) => {
                        const props = args[0] as
                            | { testid?: string; data?: Array<{ type?: string; height?: number }> }
                            | undefined;
                        if (props?.testid !== "chat-list" || !Array.isArray(props.data))
                            return original(...args);
                        const height = requestedHeight(ctx);
                        const data = props.data.map(item =>
                            item.type === "ROW_CHATS" ? { ...item, height } : item
                        );
                        if (appliedHeight !== height) {
                            appliedHeight = height;
                            rewrite?.(generateCss(ctx));
                        }
                        ctx.reportFeature?.(
                            "Chat density",
                            "ready",
                            "Chat row height and the native virtual list use the same measurement."
                        );
                        return original({ ...props, data }, ...args.slice(1));
                    },
                    "Chat list row measurements"
                );
                bound.add(flatList);
            }
            for (const row of document.querySelectorAll<HTMLElement>(
                "[data-testid='chat-list'] [role='row'], #pane-side [role='listitem'], #pane-side [role='row']"
            )) {
                row.classList.toggle("wf-compact-row", Boolean(chatJidFromRow(row)));
            }
            if (appliedHeight !== requestedHeight(ctx))
                ctx.reportFeature?.(
                    "Chat density",
                    "waiting",
                    "Waiting for WhatsApp to render the chat list with the new height."
                );
        };
        ctx.interval(scan, 1000);
        scan();
        ctx.dispose(() => {
            rewrite = undefined;
            appliedHeight = undefined;
            document.querySelectorAll(".wf-compact-row").forEach(row => {
                row.classList.remove("wf-compact-row");
            });
        });
    },

    settingsChanged(ctx) {
        rewrite?.(generateCss(ctx));
    }
});

let rewrite: ((css: string) => void) | undefined;
let appliedHeight: number | undefined;

function requestedHeight(ctx: PluginContext): number {
    const value = Number(ctx.settings.itemHeight);
    return Number.isFinite(value) ? Math.min(72, Math.max(44, value)) : 52;
}

function generateCss(ctx: PluginContext): string {
    const avatars = String(ctx.settings.avatarSize || "small");
    const avatarPx = avatars === "small" ? 36 : 49;

    const row = ".wf-compact-row";
    let css = `
/* Row Height */
${appliedHeight ? `${row} > div { height: ${appliedHeight}px !important; min-height: ${appliedHeight}px !important; }` : ""}

/* Avatar Sizing */
${row} [data-icon="default-user"],
${row} [data-testid='cell-frame-container'] > div:first-child img,
${row} [data-testid='chat-avatar'] img {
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
${row} [data-testid="last-msg-status"],
${row} [data-testid="chat-list-item-message"],
${row} [data-testid="cell-frame-secondary"] > span:first-child {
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

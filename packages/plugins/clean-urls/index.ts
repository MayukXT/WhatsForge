import { definePlugin } from "@whatsforge/core";
import { DEFAULT_PARAMS } from "./clean";
import { hookCleanPaste } from "./composer";
import { cleanLinkPresentation } from "./presentation";

export default definePlugin({
    id: "clean-urls",
    name: "Clean links",
    description:
        "Remove link tracking when viewing, copying, opening or composing—with Undo for multiple links.",
    authors: ["WhatsForge"],
    version: "1.1.0",
    category: "privacy",
    tags: ["links", "tracking"],
    searchTerms: ["utm", "fbclid", "referrer", "Instagram", "mdxt", "undo"],
    permissions: ["ui"],
    settings: {
        onDisplay: {
            type: "boolean",
            label: "Show cleaned links in messages and quotes",
            hint: "Changes the local display; stored messages stay intact.",
            default: true
        },
        onCopy: { type: "boolean", label: "Clean links in copied message text", default: true },
        onPaste: {
            type: "boolean",
            label: "Clean links in the composer",
            hint: "Pasted links are cleaned automatically. Typed links offer a Clean links action; Undo restores the original URLs.",
            default: true
        },
        onOpen: { type: "boolean", label: "Clean links I open", default: true },
        stripInstagramMdxt: {
            type: "boolean",
            label: "Remove Instagram share tracking (mdxt)",
            default: true
        },
        params: {
            type: "string",
            label: "Parameters to remove",
            multiline: true,
            hint: "One per line. End a name with * to match its prefix. Instagram share tracking is also removed.",
            default: DEFAULT_PARAMS.join("\n"),
            validate: value =>
                value.split("\n").some(line => line.trim())
                    ? true
                    : "Add a parameter, or switch the plugin off."
        }
    },
    start(ctx) {
        cleanLinkPresentation(ctx);
        hookCleanPaste(ctx);
    }
});

import { definePlugin, type PluginContext } from "@whatsforge/core";

/**
 * Unlimited chat pinning.
 *
 * WhatsApp caps pinned chats at three. The cap is three plain numbers exported by
 * `WAWebPinChatLimits`, read at the moment you try to pin something, so raising it
 * is a matter of writing over them and putting them back on stop.
 *
 * This previously hooked `chats.canPin`, which does not exist — not on the chat
 * collection, not on the model, not anywhere on this build. The check never
 * matched, nothing was ever wrapped, and the plugin's only visible effect was
 * tinting rows that were already pinned.
 */
const LIMITS_MODULE = "WAWebPinChatLimits";

/** The three exports, and what WhatsApp ships them as. */
const CAPS = ["MAX_PINNED_CHATS", "MAX_PINNED_CHATS_PREMIUM", "MAX_PINNED_NEWSLETTERS"] as const;

export default definePlugin({
    id: "unlimited-pins",
    name: "Extended chat pin limit",
    description: "Raise the local chat pin limit up to 100 where WhatsApp supports it.",
    authors: ["WhatsForge"],
    version: "1.1.0",
    category: "productivity",
    tags: ["pins", "chats", "productivity", "favorites", "priority"],
    searchTerms: ["pin", "unlimited pins", "pin limit", "favorite chats", "pin chat", "organize"],
    permissions: ["ui", "chats:read"],
    accountRisk: "low",
    caveat: "Client-side limit extension only. WhatsApp may reject, cap, or change sync behavior; no account or device limit is guaranteed.",
    compatibility: ctx => {
        const module = ctx.module(LIMITS_MODULE);
        if (typeof module?.MAX_PINNED_CHATS !== "number") {
            return `${LIMITS_MODULE}.MAX_PINNED_CHATS is unavailable`;
        }
        const descriptor = Object.getOwnPropertyDescriptor(module, "MAX_PINNED_CHATS");
        return descriptor?.writable === true || typeof descriptor?.set === "function"
            ? true
            : `${LIMITS_MODULE}.MAX_PINNED_CHATS is read-only`;
    },

    settings: {
        limit: {
            type: "slider",
            label: "Maximum pinned chats",
            // Not literally unlimited: the number goes to WhatsApp's own list
            // rendering and its app-state sync, and "as many as you want" is better
            // served by a number you chose than by one nobody can predict.
            default: 25,
            min: 3,
            max: 100,
            step: 1,
            unit: " chats"
        },
        includeChannels: {
            type: "boolean",
            label: "Also raise the limit for channels",
            hint: "WhatsApp allows two pinned channels by default.",
            default: true
        },
        highlightPinned: {
            type: "boolean",
            label: "Tint pinned chats in the list",
            hint: "A faint accent wash, so pinned chats read as a group.",
            default: true
        }
    },

    start(ctx) {
        applyLimits(ctx);
        ctx.onModule?.(LIMITS_MODULE, () => applyLimits(ctx));
        highlightPinnedRows(ctx);
        injectStyles(ctx);
    },

    settingsChanged(ctx) {
        applyLimits(ctx);
    },

    stop(ctx) {
        restoreLimits(ctx);
    }
});

/** What WhatsApp had before we touched it, so `stop()` is exact. */
const original = new Map<string, number>();

function limitsModule(ctx: PluginContext): Record<string, unknown> | undefined {
    const module = ctx.module(LIMITS_MODULE);
    if (!module) {
        ctx.log.warn(`${LIMITS_MODULE} did not resolve — the pin limit is unchanged`);
        return undefined;
    }
    return module;
}

function applyLimits(ctx: PluginContext): void {
    const module = limitsModule(ctx);
    if (!module) return;

    const wanted = Math.max(3, Math.min(100, Number(ctx.settings.limit) || 25));
    const channels = ctx.settings.includeChannels === true;

    for (const cap of CAPS) {
        const current = module[cap];
        if (typeof current !== "number") continue;
        if (!original.has(cap)) original.set(cap, current);
        try {
            module[cap] =
                cap === "MAX_PINNED_NEWSLETTERS" && !channels ? (original.get(cap) ?? current) : wanted;
        } catch {
            ctx.log.warn(`${LIMITS_MODULE}.${cap} is read-only; leaving WhatsApp's value unchanged`);
        }
    }

    // Written, not assumed: these are plain properties, but a future build could
    // freeze the module and then nothing above would have taken effect.
    if (module.MAX_PINNED_CHATS !== wanted) {
        ctx.reportFeature?.("Local pin limit", "unsupported", "WhatsApp rejected the local limit change.");
        ctx.log.warn(`${LIMITS_MODULE}.MAX_PINNED_CHATS would not take a new value — the limit is unchanged`);
        return;
    }
    ctx.log.debug(`pin limit raised to ${wanted}`);
    ctx.reportFeature?.(
        "Local pin limit",
        "ready",
        `Local limit set to ${wanted}. Server and other-device persistence is not verified.`
    );
}

function restoreLimits(ctx: PluginContext): void {
    const module = limitsModule(ctx);
    if (!module) {
        original.clear();
        return;
    }
    for (const [cap, value] of original) {
        try {
            module[cap] = value;
        } catch {
            ctx.log.warn(`${LIMITS_MODULE}.${cap} could not be restored; WhatsApp rejected the assignment`);
        }
    }
    original.clear();
}

function highlightPinnedRows(ctx: PluginContext): void {
    let hasPinnedTint = true;
    const scan = () => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        const pane = document.querySelector("#pane-side");
        if (!pane) return;

        const wanted = ctx.settings.highlightPinned === true;
        if (hasPinnedTint || !wanted) {
            let remaining = 0;
            for (const row of pane.querySelectorAll<HTMLElement>("[data-wf-pinned]")) {
                if (!wanted || !row.querySelector("[data-icon='pinned']")) delete row.dataset.wfPinned;
                else remaining++;
            }
            hasPinnedTint = remaining > 0;
        }
        if (!wanted) {
            return;
        }

        for (const icon of pane.querySelectorAll<HTMLElement>("[data-icon='pinned']")) {
            const row = icon.closest<HTMLElement>("[role='listitem'], [role='row']");
            if (row) {
                if (!row.dataset.wfPinned) row.dataset.wfPinned = "true";
                hasPinnedTint = true;
            }
        }
    };

    ctx.interval(scan, 2500);

    ctx.dispose(() => {
        for (const row of document.querySelectorAll<HTMLElement>("[data-wf-pinned]")) {
            delete row.dataset.wfPinned;
        }
    });
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
#pane-side :is([role="listitem"], [role="row"])[data-wf-pinned="true"] {
    background-color: color-mix(in srgb, var(--wf-green, var(--WDS-accent, #00a884)) 4%, transparent);
}
`);
}

/**
 * WhatsForge's entry in WhatsApp's left rail.
 *
 * How it gets there, and why this way:
 *
 * WhatsApp builds the rail from one module per item — `WAWebChatsNavBarItem`,
 * `WAWebMeTabNavBarItem`, `WAWebFeedbackNavBarItem` and friends — each exporting
 * a component, grouped into `navbar-primary-section` and `navbar-footer-section`.
 * Core wraps one of those exports and renders its own item as a sibling. No DOM
 * selectors, no cloned class names, no markup of our own: the item *is*
 * WhatsApp's `WDSMenuBarItem`, so hover, focus ring, tooltip, active pill,
 * keyboard order, RTL and both themes come for free.
 *
 * The timing is the interesting part. These modules cannot be `require`d when
 * they are defined — Haste refuses to execute a module whose dependencies are
 * not defined yet, and it throws `ModuleError: unresolved dependencies` if you
 * try. So instead of requiring anything early, core substitutes the factory
 * (see registry.addTransform) and wraps the export the moment WhatsApp itself
 * executes the module. That happens inside the nav bar's render, one statement
 * before it reads the property — so the very first paint already includes us,
 * with no re-render needed.
 *
 * `FeedbackNavBarItem` is the first anchor because the nav bar renders it
 * unconditionally at the top of the footer group, which is where design.md puts
 * us: after WhatsApp's own entries, above the profile group. It returns `null`
 * on this build; that changes nothing, React still calls it and our sibling
 * still appears.
 *
 * If no anchor is ever executed, nothing renders. That is deliberate — design.md
 * principle 3. Injecting freeform markup as a fallback is what made the
 * predecessor project's UI look bolted on.
 */
import { guarded } from "../guard";
import { type HookHandle, wrap } from "../hooks/engine";
import { BUILD_ID, log } from "../log";
import { resolve } from "../modules/find";
import { addTransform, type Factory, type ModuleRecord } from "../modules/registry";
import { component, h, react } from "./host";
import { ForgeMark } from "./icons";

const OWNER = "core";

interface Anchor {
    readonly module: string;
    readonly export: string;
}

const ANCHORS: readonly Anchor[] = [
    { module: "WAWebFeedbackNavBarItem.react", export: "FeedbackNavBarItem" },
    { module: "WAWebMeTabNavBarItem.react", export: "MeTabNavBarItem" },
    { module: "WAWebSettingsNavBarItem.react", export: "SettingsNavBarItem" },
    { module: "WAWebProfileNavBarItem.react", export: "ProfileNavBarItem" }
];

/**
 * Haste hands a factory `(global, require, importDefault, importNamespace,
 * requireLazy, module, exports, fbt)`. Measured against build 2.2631.102.0 by
 * finding the export assignment in factory source — `l.FeedbackNavBarItem = c`,
 * where `l` is the seventh parameter.
 */
const EXPORTS_ARG = 6;

let hook: HookHandle | undefined;
let removeTransform: (() => void) | undefined;
let menuBarItem: unknown;

/** Placeholder until the settings panel exists. Says so rather than pretending. */
const open = guarded("ui.rail.click", () => {
    log.info("ui", `WhatsForge ${BUILD_ID} — settings panel not built yet`);
});

function WhatsForgeRailItem() {
    // A throw here lands in React's own error boundary, which replaces the whole
    // app with "Unexpected error occurred" — so this is caught locally rather
    // than left to `guarded`, which re-throws in development builds. An absent
    // button is a bad day; a blank WhatsApp is someone's whole evening.
    try {
        // Resolved on first render rather than at wrap time: when the anchor
        // module executes, WDSMenuBarItem is defined but not necessarily
        // required yet.
        menuBarItem ??= component("WDSMenuBarItem.react");

        return h(menuBarItem, {
            icon: ForgeMark,
            title: "WhatsForge",
            testid: "whatsforge-navbar-item",
            isActive: false,
            onClick: open,
            // The values WhatsApp's own footer items pass, so the tooltip behaves
            // identically to the ones above and below us.
            delayTooltipMs: 0,
            tabOrder: -1,
            tooltipPosition: "end"
        });
    } catch (err) {
        log.error("ui", "rail entry failed to render", err);
        return null;
    }
}

/** Wraps one anchor export. Returns whether the entry is now mounted. */
function claim(anchor: Anchor, exports: Record<string, unknown> | undefined): boolean {
    if (hook) return true;
    if (!exports || typeof exports[anchor.export] !== "function") return false;

    const host = react();
    if (!host) {
        log.warn("ui", "host React unavailable at rail mount — the entry stays absent");
        return false;
    }

    const label = `${anchor.module}.${anchor.export}`;
    hook = wrap(
        OWNER,
        exports,
        anchor.export,
        (original, props) => {
            // The anchor is *called*, not rendered as `h(original, …)`. The engine
            // hands out a fresh `original` closure per call, so using it as an
            // element type would give React a new component type on every render
            // and remount WhatsApp's own item each time. Calling it means its
            // hooks run in this fiber — stable, because the engine installs one
            // dispatcher — while ours stay isolated in the child component.
            const theirs = (original as (p: unknown) => unknown)(props);
            return h(host.Fragment, null, h(WhatsForgeRailItem, { key: "whatsforge" }), theirs);
        },
        label
    );

    log.info("ui", `rail entry mounted at ${label}`);
    removeTransform?.();
    removeTransform = undefined;
    return true;
}

const onExecute = guarded("ui.rail", (anchor: Anchor, args: unknown[]) => {
    claim(anchor, args[EXPORTS_ARG] as Record<string, unknown> | undefined);
});

function transform(record: ModuleRecord, factory: Factory): Factory {
    const anchor = ANCHORS.find(candidate => candidate.module === record.name);
    if (!anchor) return factory;

    // The registry gives this back the original's arity before handing it to
    // Haste, which cares about `factory.length` — see registry.matchArity.
    return function (this: unknown, ...args: unknown[]) {
        const result = factory.apply(this, args);
        // After, never before: the export does not exist until the factory has
        // run, and running late by one statement is exactly early enough.
        if (!hook) onExecute(anchor, args);
        return result;
    };
}

/** Covers late injection, where the anchors have already been executed. */
const attachNow = guarded("ui.rail", () => {
    for (const anchor of ANCHORS) {
        const found = resolve({ byName: anchor.module });
        if (claim(anchor, found.exports)) return;
    }
});

export function mount(): void {
    if (hook) return;
    removeTransform ??= addTransform(OWNER, transform);
    attachNow();
}

export function unmount(): void {
    hook?.unhook();
    hook = undefined;
    removeTransform?.();
    removeTransform = undefined;
}

export function mounted(): boolean {
    return hook !== undefined;
}

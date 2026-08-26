/**
 * Theme application.
 *
 * A preset owns two token layers: namespaced WhatsForge properties for the panel,
 * and a small semantic host-token map for WhatsApp itself. The latter is applied
 * to both `<html>` and `<body>` because current WhatsApp builds define their live
 * WDS palette on the body and an inline root variable cannot override that value.
 */
import { log } from "../log";
import { settingsStore } from "../state/settings";

export interface ThemePreset {
    readonly id: string;
    readonly name: string;
    /** Only used to draw the swatch in the picker. */
    readonly swatch: { bg: string; rail: string; incoming: string; outgoing: string };
    /** WhatsForge panel custom properties this preset overrides. */
    readonly vars: Readonly<Record<string, string>>;
}

export const THEME_PRESETS: readonly ThemePreset[] = [
    {
        id: "default-dark",
        name: "WhatsApp dark",
        swatch: { bg: "#111b21", rail: "#202c33", incoming: "#202c33", outgoing: "#005c4b" },
        vars: {
            "--wf-theme-canvas": "#111315",
            "--wf-theme-surface": "#1b1e20",
            "--wf-theme-surface-raised": "#24282a",
            "--wf-theme-ink": "#f5f2ec",
            "--wf-theme-muted": "#b9b4ac",
            "--wf-theme-faint": "#918c84",
            "--wf-theme-mint": "#1d3b2b",
            "--wf-theme-green": "#25d366",
            "--wf-theme-danger-surface": "#3a2423",
            "--wf-theme-danger-ink": "#ffb9b2",
            "--wf-theme-warning-surface": "#3a301a",
            "--wf-theme-warning-ink": "#f4cf6b",
            "--wf-theme-hairline": "rgb(255 255 255 / 14%)",
            "--wf-theme-hairline-strong": "rgb(255 255 255 / 30%)",
            "--wf-theme-scroll-thumb": "rgb(255 255 255 / 24%)",
            "--wf-theme-scroll-thumb-hover": "rgb(255 255 255 / 40%)",
            "--wf-theme-switch-off": "rgb(255 255 255 / 16%)"
        }
    },
    {
        id: "oled-black",
        name: "True black",
        swatch: { bg: "#000000", rail: "#0a0a0a", incoming: "#141414", outgoing: "#00a884" },
        vars: {
            "--wf-theme-canvas": "#000000",
            "--wf-theme-surface": "#0d0f10",
            "--wf-theme-surface-raised": "#17191a",
            "--wf-theme-ink": "#f5f5f5",
            "--wf-theme-muted": "#b7b7b7",
            "--wf-theme-faint": "#909090",
            "--wf-theme-mint": "#12341f",
            "--wf-theme-green": "#25d366",
            "--wf-theme-danger-surface": "#351f20",
            "--wf-theme-danger-ink": "#ffbbb7",
            "--wf-theme-warning-surface": "#332a14",
            "--wf-theme-warning-ink": "#f3d16e",
            "--wf-theme-hairline": "rgb(255 255 255 / 16%)",
            "--wf-theme-hairline-strong": "rgb(255 255 255 / 34%)",
            "--wf-theme-scroll-thumb": "rgb(255 255 255 / 28%)",
            "--wf-theme-scroll-thumb-hover": "rgb(255 255 255 / 46%)",
            "--wf-theme-switch-off": "rgb(255 255 255 / 18%)"
        }
    },
    {
        id: "catppuccin-mocha",
        name: "Catppuccin Mocha",
        swatch: { bg: "#1e1e2e", rail: "#181825", incoming: "#313244", outgoing: "#40603f" },
        vars: {
            "--wf-theme-canvas": "#1e1e2e",
            "--wf-theme-surface": "#313244",
            "--wf-theme-surface-raised": "#3b3d52",
            "--wf-theme-ink": "#cdd6f4",
            "--wf-theme-muted": "#a6adc8",
            "--wf-theme-faint": "#858aa2",
            "--wf-theme-mint": "#304632",
            "--wf-theme-green": "#a6e3a1",
            "--wf-theme-danger-surface": "#4a2933",
            "--wf-theme-danger-ink": "#f5bde6",
            "--wf-theme-warning-surface": "#4b3d21",
            "--wf-theme-warning-ink": "#f9e2af",
            "--wf-theme-hairline": "rgb(205 214 244 / 18%)",
            "--wf-theme-hairline-strong": "rgb(205 214 244 / 38%)",
            "--wf-theme-scroll-thumb": "rgb(205 214 244 / 28%)",
            "--wf-theme-scroll-thumb-hover": "rgb(205 214 244 / 48%)",
            "--wf-theme-switch-off": "rgb(205 214 244 / 18%)"
        }
    },
    {
        id: "dracula",
        name: "Dracula",
        swatch: { bg: "#282a36", rail: "#21222c", incoming: "#44475a", outgoing: "#4c3a6d" },
        vars: {
            "--wf-theme-canvas": "#282a36",
            "--wf-theme-surface": "#30323f",
            "--wf-theme-surface-raised": "#3a3d4d",
            "--wf-theme-ink": "#f8f8f2",
            "--wf-theme-muted": "#bfc4d4",
            "--wf-theme-faint": "#9298ad",
            "--wf-theme-mint": "#41345a",
            "--wf-theme-green": "#50fa7b",
            "--wf-theme-danger-surface": "#4a2938",
            "--wf-theme-danger-ink": "#ffb8d1",
            "--wf-theme-warning-surface": "#4c3d21",
            "--wf-theme-warning-ink": "#f1fa8c",
            "--wf-theme-hairline": "rgb(248 248 242 / 18%)",
            "--wf-theme-hairline-strong": "rgb(248 248 242 / 38%)",
            "--wf-theme-scroll-thumb": "rgb(248 248 242 / 28%)",
            "--wf-theme-scroll-thumb-hover": "rgb(248 248 242 / 48%)",
            "--wf-theme-switch-off": "rgb(248 248 242 / 18%)"
        }
    }
];

export const ACCENT_COLORS: readonly { label: string; value: string }[] = [
    { label: "WhatsApp green", value: "#25d366" },
    { label: "Teal", value: "#00b8d4" },
    { label: "Blue", value: "#5865f2" },
    { label: "Amber", value: "#f59f00" },
    { label: "Pink", value: "#e91e63" },
    { label: "Purple", value: "#9c27b0" }
];

const CUSTOM_STYLE_ID = "whatsforge-custom-css";
const FOLDER_THEME_STYLE_ID = "whatsforge-folder-theme";
const THEMES_GLOBAL_KEY = Symbol.for("whatsforge.themes");
const THEMES_UPDATED_KEY = Symbol.for("whatsforge.themes.updated");

export interface ImportedTheme {
    readonly id: string;
    readonly name: string;
    readonly css: string;
}

interface HostPalette {
    readonly canvas: string;
    readonly deep: string;
    readonly surface: string;
    readonly elevated: string;
    readonly composer: string;
    readonly incoming: string;
    readonly outgoing: string;
    readonly text: string;
    readonly muted: string;
    readonly disabled: string;
    readonly border: string;
    readonly borderStrong: string;
}

/** The host palettes stay intentionally flat: no gradients, glass, or fake depth. */
const HOST_PALETTES: Readonly<Record<string, HostPalette>> = {
    "default-dark": {
        canvas: "#161717",
        deep: "#0a1014",
        surface: "#111b21",
        elevated: "#1d1f1f",
        composer: "#242626",
        incoming: "#242626",
        outgoing: "#144d37",
        text: "#e9edef",
        muted: "#8696a0",
        disabled: "#54656f",
        border: "rgba(255, 255, 255, .1)",
        borderStrong: "#54656f"
    },
    "oled-black": {
        canvas: "#000000",
        deep: "#000000",
        surface: "#080808",
        elevated: "#101010",
        composer: "#151515",
        incoming: "#151515",
        outgoing: "#0e3b2c",
        text: "#f5f5f5",
        muted: "#a4a4a4",
        disabled: "#666666",
        border: "rgba(255, 255, 255, .12)",
        borderStrong: "#555555"
    },
    "catppuccin-mocha": {
        canvas: "#1e1e2e",
        deep: "#181825",
        surface: "#24243a",
        elevated: "#313244",
        composer: "#313244",
        incoming: "#313244",
        outgoing: "#3f5f4a",
        text: "#cdd6f4",
        muted: "#a6adc8",
        disabled: "#6c7086",
        border: "rgba(205, 214, 244, .16)",
        borderStrong: "#a6adc8"
    },
    dracula: {
        canvas: "#282a36",
        deep: "#21222c",
        surface: "#30323f",
        elevated: "#44475a",
        composer: "#30323f",
        incoming: "#44475a",
        outgoing: "#4c3a6d",
        text: "#f8f8f2",
        muted: "#bfc4d4",
        disabled: "#777b91",
        border: "rgba(248, 248, 242, .16)",
        borderStrong: "#bfc4d4"
    }
};

let importedThemes: readonly ImportedTheme[] = [];

/**
 * Rejects anything that is not a plain value.
 *
 * Custom CSS is the supported way to write arbitrary rules; this path is for
 * colour pickers and sliders, and a value carrying `;` or `}` out of one is a bug
 * or an attempt, never a preference.
 */
function plainValue(value: string): boolean {
    return value.length < 64 && !/[;{}<>()]/.test(value);
}

/** Every property we have set on the root or host body, so a preset can clear its own. */
const applied = new Set<string>();

type Rgb = readonly [number, number, number];

function parseHex(value: string): Rgb | undefined {
    const match = value.trim().match(/^#([\da-f]{3}|[\da-f]{6})$/i);
    if (!match) return undefined;
    const raw =
        match[1]!.length === 3
            ? match[1]!
                  .split("")
                  .map(char => `${char}${char}`)
                  .join("")
            : match[1]!;
    return [
        Number.parseInt(raw.slice(0, 2), 16),
        Number.parseInt(raw.slice(2, 4), 16),
        Number.parseInt(raw.slice(4, 6), 16)
    ];
}

function rgbList(value: string): string {
    const rgb = parseHex(value);
    return rgb ? rgb.join(", ") : "0, 168, 132";
}

function hexFromRgb(rgb: Rgb): string {
    return `#${rgb.map(channel => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
}

function mixHex(from: string, to: string, amount: number): string {
    const a = parseHex(from);
    const b = parseHex(to);
    if (!a || !b) return from;
    const weight = Math.max(0, Math.min(1, amount));
    return hexFromRgb([
        a[0] + (b[0] - a[0]) * weight,
        a[1] + (b[1] - a[1]) * weight,
        a[2] + (b[2] - a[2]) * weight
    ]);
}

function relativeLuminance(value: string): number {
    const rgb = parseHex(value);
    if (!rgb) return 0;
    const channels = rgb.map(channel => {
        const normalized = channel / 255;
        return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function onAccentColor(accent: string): string {
    return relativeLuminance(accent) > 0.46 ? "#0a0a0a" : "#ffffff";
}

/**
 * Translate a WhatsForge palette into the host's stable semantic tokens. The
 * current WebView uses both legacy names and WDS names; keeping both here makes
 * the appearance setting resilient across WhatsApp releases without touching
 * opaque, component-specific class names.
 */
function hostVars(palette: HostPalette, requestedAccent: string): Readonly<Record<string, string>> {
    const accent = parseHex(requestedAccent) ? requestedAccent : "#25d366";
    const accentOn = onAccentColor(accent);
    const accentDark = mixHex(accent, "#000000", 0.28);
    const accentSoft = mixHex(accent, palette.surface, 0.72);
    const accentHover = mixHex(accent, "#ffffff", 0.18);
    const textRgb = rgbList(palette.text);
    const canvasRgb = rgbList(palette.canvas);
    const surfaceRgb = rgbList(palette.surface);
    const elevatedRgb = rgbList(palette.elevated);
    const composerRgb = rgbList(palette.composer);
    const incomingRgb = rgbList(palette.incoming);
    const outgoingRgb = rgbList(palette.outgoing);
    const accentRgb = rgbList(accent);

    return {
        "--background-default": palette.surface,
        "--background-default-hover": palette.elevated,
        "--background-default-rgb": surfaceRgb,
        "--background-default-hover-rgb": elevatedRgb,
        "--app-background": palette.canvas,
        "--app-background-deeper": palette.deep,
        "--app-background-stripe": palette.deep,
        "--panel-background": palette.surface,
        "--panel-background-deep": palette.deep,
        "--panel-background-deeper": palette.deep,
        "--panel-background-rgb": surfaceRgb,
        "--panel-input-background": palette.composer,
        "--input-background": palette.composer,
        "--input-border": palette.borderStrong,
        "--input-border-active": accent,
        "--incoming-background": palette.incoming,
        "--incoming-background-rgb": incomingRgb,
        "--outgoing-background": palette.outgoing,
        "--outgoing-background-rgb": outgoingRgb,
        "--text-primary": palette.text,
        "--text-primary-strong": palette.text,
        "--text-primary-strong-rgb": textRgb,
        "--text-secondary": palette.muted,
        "--text-muted": palette.muted,
        "--text-disabled": palette.disabled,
        "--primary-text": palette.text,
        "--primary-strong": palette.text,
        "--primary-stronger": palette.text,
        "--primary-strong-rgb": textRgb,
        "--primary-stronger-rgb": textRgb,
        "--primary-muted": palette.muted,
        "--message-primary": palette.text,
        "--message-primary-rgb": textRgb,
        "--border-subtle": palette.border,
        "--border-strong": palette.borderStrong,
        "--border-deeper": palette.border,
        "--empty-state-background": palette.elevated,
        "--pill-background": palette.elevated,
        "--chip-button-background": palette.elevated,
        "--button-reject-background": palette.elevated,
        "--button-reject-background-hover": palette.composer,
        "--button-round-background-inverted": palette.elevated,
        "--product-thumb-background": palette.surface,
        "--product-thumb-background-deeper": palette.deep,
        "--status-background-rgb": rgbList(palette.deep),
        "--WDS-background-wash-plain": palette.canvas,
        "--WDS-background-wash-plain-RGB": canvasRgb,
        "--WDS-background-wash-inset": palette.canvas,
        "--WDS-background-wash-inset-RGB": canvasRgb,
        "--WDS-background-elevated-wash-plain": palette.elevated,
        "--WDS-background-elevated-wash-plain-RGB": elevatedRgb,
        "--WDS-background-elevated-wash-inset": palette.elevated,
        "--WDS-background-elevated-wash-inset-RGB": elevatedRgb,
        "--WDS-background-default": palette.surface,
        "--WDS-background-default-RGB": surfaceRgb,
        "--WDS-components-filter-surface-selected": accentSoft,
        "--WDS-components-filter-surface-selected-RGB": rgbList(accentSoft),
        "--WDS-surface-default": palette.canvas,
        "--WDS-surface-default-RGB": canvasRgb,
        "--WDS-surface-elevated-default": palette.elevated,
        "--WDS-surface-elevated-emphasized": palette.composer,
        "--WDS-surface-elevated-emphasized-RGB": composerRgb,
        "--WDS-surface-emphasized": palette.elevated,
        "--WDS-surface-emphasized-RGB": elevatedRgb,
        "--WDS-components-surface-nav-bar": palette.elevated,
        "--WDS-components-surface-nav-bar-RGB": elevatedRgb,
        "--navbar-background": palette.elevated,
        "--WDS-systems-chat-surface-composer": palette.composer,
        "--WDS-systems-chat-surface-composer-RGB": composerRgb,
        "--WDS-systems-chat-background-wallpaper": palette.canvas,
        "--WDS-systems-chat-background-wallpaper-RGB": canvasRgb,
        "--WDS-systems-chat-surface-tray": palette.canvas,
        "--WDS-systems-chat-surface-tray-RGB": canvasRgb,
        "--WDS-systems-bubble-surface-e2e": palette.elevated,
        "--WDS-systems-bubble-surface-e2e-RGB": elevatedRgb,
        "--WDS-systems-bubble-surface-incoming": palette.incoming,
        "--WDS-systems-bubble-surface-incoming-RGB": incomingRgb,
        "--WDS-systems-bubble-surface-outgoing": palette.outgoing,
        "--WDS-systems-bubble-surface-outgoing-RGB": outgoingRgb,
        "--WDS-lines-outline-deemphasized": palette.border,
        "--WDS-content-default": palette.text,
        "--WDS-content-default-RGB": textRgb,
        "--WDS-content-action-default": palette.text,
        "--WDS-content-action-default-RGB": textRgb,
        "--WDS-content-deemphasized": `rgba(${textRgb}, .6)`,
        "--WDS-content-secondary": palette.muted,
        "--WDS-content-disabled": palette.disabled,
        "--WDS-content-disabled-RGB": rgbList(palette.disabled),
        "--WDS-accent": accent,
        "--WDS-accent-RGB": accentRgb,
        "--WDS-accent-emphasized": mixHex(accent, "#ffffff", 0.18),
        "--WDS-accent-emphasized-RGB": rgbList(mixHex(accent, "#ffffff", 0.18)),
        "--WDS-accent-deemphasized": accentSoft,
        "--WDS-accent-deemphasized-RGB": rgbList(accentSoft),
        "--WDS-content-action-emphasized": accent,
        "--WDS-content-action-emphasized-RGB": accentRgb,
        "--WDS-content-external-link": accent,
        "--WDS-content-external-link-RGB": accentRgb,
        "--WDS-content-on-accent": accentOn,
        "--WDS-content-on-accent-RGB": rgbList(accentOn),
        "--WDS-green-450": accent,
        "--WDS-green-450-RGB": accentRgb,
        "--WDS-green-400": accent,
        "--WDS-green-500": accent,
        "--WDS-green-600": accentDark,
        "--WDS-green-700": accentDark,
        "--WDS-green-750": accentSoft,
        "--WDS-green-750-RGB": rgbList(accentSoft),
        "--WDS-green-800": accentSoft,
        "--WDS-persistent-activity-indicator": accent,
        "--WDS-persistent-activity-indicator-RGB": accentRgb,
        "--WDS-persistent-always-branded": accent,
        "--WDS-persistent-always-branded-RGB": accentRgb,
        "--text-action": accent,
        "--icon-primary": accent,
        "--icon-high-emphasis": accent,
        "--link-alt": accent,
        "--green-deep": accentDark,
        "--green-deep-rgb": rgbList(accentDark),
        "--green-rgb": accentRgb,
        "--teal-rgb": accentRgb,
        "--sender-superpower-title": accent,
        "--button-alternative": accent,
        "--button-bubble": `rgba(${accentRgb}, .7)`,
        "--buttonSendBackgroundColor": accent,
        "--primary-button-background": accent,
        "--primary-button-background-on-color": accent,
        "--primary-deemphasized-button-background": accentSoft,
        "--primary-button-text": accentOn,
        "--primary-button-icon": accentOn,
        "--status-ring-unread": accent,
        "--badge-pending": accent,
        "--splashscreen-progress-primary": accent,
        "--qc-quantity-label-highlighted-background": accent,
        "--wf-theme-mint": accentSoft,
        "--wf-theme-green": accent,
        "--wf-mint": accentSoft,
        "--wf-green": accent,
        "--wf-nav-mint": accentSoft,
        "--wf-nav-accent": accent,
        "--wf-accent-hover": accentHover
    };
}

function themeTargets(): HTMLElement[] {
    if (typeof document === "undefined") return [];
    const targets: HTMLElement[] = [];
    if (document.documentElement) targets.push(document.documentElement);
    if (document.body) targets.push(document.body);
    return targets;
}

function sanitisedImportedThemes(value: unknown): readonly ImportedTheme[] {
    if (!Array.isArray(value)) return [];
    return value.flatMap(item => {
        if (!item || typeof item !== "object") return [];
        const candidate = item as Record<string, unknown>;
        if (
            typeof candidate.id !== "string" ||
            typeof candidate.name !== "string" ||
            typeof candidate.css !== "string" ||
            candidate.id.length === 0 ||
            candidate.id.length > 260 ||
            candidate.name.length > 120 ||
            candidate.css.length > 300_000
        ) {
            return [];
        }
        return [{ id: candidate.id, name: candidate.name, css: candidate.css }];
    });
}

function receiveImportedThemes(value: unknown): void {
    importedThemes = sanitisedImportedThemes(value);
    applyFolderTheme();
    settingsStore.refresh();
}

export function getImportedThemes(): readonly ImportedTheme[] {
    return importedThemes;
}

export function applyTheme(): void {
    if (typeof document === "undefined" || !document.documentElement) return;
    const themes = settingsStore.getThemes();
    const preset = THEME_PRESETS.find(p => p.id === themes.preset) ?? THEME_PRESETS[0]!;
    const palette = HOST_PALETTES[preset.id] ?? HOST_PALETTES["default-dark"]!;

    const next = new Map<string, string>();
    for (const [name, value] of Object.entries(preset.vars)) next.set(name, value);

    if (plainValue(themes.accentColor)) {
        next.set("--wf-accent", themes.accentColor);
        for (const [name, value] of Object.entries(hostVars(palette, themes.accentColor))) {
            next.set(name, value);
        }
    } else {
        log.warn("ui", "accent colour ignored — not a plain colour value");
    }
    if (themes.bubbleRadius >= 0 && themes.bubbleRadius <= 24) {
        next.set("--wf-bubble-radius", `${themes.bubbleRadius}px`);
    }

    const targets = themeTargets();
    for (const name of applied) {
        if (!next.has(name)) {
            for (const target of targets) target.style.removeProperty(name);
        }
    }
    applied.clear();

    for (const target of targets) {
        target.dataset.whatsforgeTheme = preset.id;
        // Inline properties beat WhatsApp's loaded stylesheets and remain valid
        // during document_start, before the host has finished adding its sheets.
        for (const [name, value] of next) target.style.setProperty(name, value);
    }

    for (const name of next.keys()) applied.add(name);
    applyFolderTheme();
    applyCustomCss();
}

/** Apply exactly one discovered CSS theme; custom CSS is layered after it. */
export function applyFolderTheme(): void {
    if (typeof document === "undefined") return;
    const selected = settingsStore.getThemes().folderTheme;
    const theme = importedThemes.find(candidate => candidate.id === selected);
    let el = document.getElementById(FOLDER_THEME_STYLE_ID) as HTMLStyleElement | null;
    if (!theme) {
        el?.remove();
        return;
    }
    if (!el) {
        const parent = document.head ?? document.documentElement;
        if (!parent) return;
        el = document.createElement("style");
        el.id = FOLDER_THEME_STYLE_ID;
        parent.append(el);
    }
    el.textContent = theme.css;
}

/**
 * The user's own CSS, in a sheet of its own.
 *
 * Separate from the variables above so a syntax error here cannot take the preset
 * with it, and so the editor can rewrite it on every keystroke.
 */
export function applyCustomCss(): void {
    if (typeof document === "undefined") return;
    const css = settingsStore.getThemes().customCss;

    let el = document.getElementById(CUSTOM_STYLE_ID) as HTMLStyleElement | null;
    if (!el) {
        // Nothing to add and nowhere to add it: at document_start there is no
        // <head>, and an empty sheet is not worth waiting for one.
        if (!css) return;
        const parent = document.head ?? document.documentElement;
        if (!parent) return;
        el = document.createElement("style");
        el.id = CUSTOM_STYLE_ID;
        parent.append(el);
    }
    el.textContent = css;
}

/**
 * Runs `fn` once the document has a body.
 *
 * Core boots at document_start — earlier than most people expect: `document`
 * exists but `document.documentElement` is still null, because the parser has not
 * produced the root element yet. Waiting for `DOMContentLoaded` would work but is
 * far too late; this fires on the insertion itself, so the theme variables are in
 * place before WhatsApp's first paint instead of after a flash of stock colours.
 */
function whenBodyExists(fn: () => void): void {
    if (typeof document === "undefined") return;
    if (document.body) {
        fn();
        return;
    }
    const observer = new MutationObserver(() => {
        if (!document.body) return;
        observer.disconnect();
        fn();
    });
    observer.observe(document, { childList: true, subtree: true });
}

export function initTheme(): void {
    const globalObject = globalThis as unknown as Record<PropertyKey, unknown>;
    globalObject[THEMES_UPDATED_KEY] = receiveImportedThemes;
    receiveImportedThemes(globalObject[THEMES_GLOBAL_KEY]);
    whenBodyExists(applyTheme);
    settingsStore.subscribe(() => applyTheme());
}

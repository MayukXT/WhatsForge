/**
 * Appearance: a host-wide preset, an accent colour, and an optional CSS theme folder.
 *
 * The preview tiles are drawn from each preset's own swatch colours rather than a
 * screenshot, so adding a preset needs no new assets.
 */
import { readHostBinding } from "../../../state/host-bridge";
import { settingsStore } from "../../../state/settings";
import { h, type Node } from "../../host";
import { ArrowUpRightIcon, CheckIcon, RefreshIcon } from "../../icons";
import { ACCENT_COLORS, applyTheme, getImportedThemes, THEME_PRESETS } from "../../theme";

export interface ThemesViewProps {
    onUpdate?: (() => void) | undefined;
}

const OPEN_THEMES_BINDING = "__whatsforge_open_themes";
const REFRESH_THEMES_BINDING = "__whatsforge_refresh_themes";

export function ThemesView(props?: ThemesViewProps): Node {
    const themes = settingsStore.getThemes();
    const imported = getImportedThemes();
    const canOpenThemes = typeof readHostBinding(OPEN_THEMES_BINDING) === "function";
    const canRefreshThemes = typeof readHostBinding(REFRESH_THEMES_BINDING) === "function";

    const set = (patch: Parameters<typeof settingsStore.updateThemes>[0]) => {
        settingsStore.updateThemes(patch);
        applyTheme();
        props?.onUpdate?.();
    };

    return h(
        "div",
        { className: "wf-themes-view" },
        h(
            "div",
            { className: "wf-content-header" },
            h(
                "div",
                null,
                h("h2", null, "Appearance"),
                h("p", null, "Colours and spacing across WhatsApp, including WhatsForge.")
            )
        ),

        h("h3", { className: "wf-section-title" }, "Theme"),
        h(
            "div",
            { className: "wf-theme-grid wf-stagger" },
            THEME_PRESETS.map((preset, index) => {
                const selected = themes.preset === preset.id;
                return h(
                    "button",
                    {
                        key: preset.id,
                        type: "button",
                        className: `wf-theme-card${selected ? " selected" : ""}`,
                        style: { "--i": String(index) } as Record<string, string>,
                        "aria-pressed": selected,
                        onClick: () => set({ preset: preset.id })
                    },
                    selected ? h("span", { className: "wf-theme-check" }, CheckIcon({ size: 12 })) : null,
                    h(
                        "div",
                        { className: "wf-theme-preview", style: { background: preset.swatch.bg } },
                        h("div", {
                            className: "wf-theme-preview-rail",
                            style: { background: preset.swatch.rail }
                        }),
                        h("div", { className: "wf-theme-preview-list" }),
                        h(
                            "div",
                            { className: "wf-theme-preview-thread" },
                            h("div", {
                                className: "wf-theme-preview-bubble in",
                                style: { background: preset.swatch.incoming }
                            }),
                            h("div", {
                                className: "wf-theme-preview-bubble out",
                                style: { background: preset.swatch.outgoing }
                            })
                        )
                    ),
                    h("span", { className: "wf-theme-name" }, preset.name)
                );
            })
        ),

        h(
            "div",
            { className: "wf-section-title-row" },
            h("h3", { className: "wf-section-title" }, "Accent"),
            h(
                "button",
                {
                    type: "button",
                    className: "wf-text-link wf-themes-folder-link",
                    disabled: !canOpenThemes,
                    title: canOpenThemes
                        ? "Open the WhatsForge themes folder"
                        : "The installed WhatsForge loader is required",
                    onClick: () => {
                        const bridge = readHostBinding(OPEN_THEMES_BINDING);
                        if (bridge) bridge("");
                        else alert("Open themes folder is available when the WhatsForge loader is attached.");
                    }
                },
                "Open themes folder",
                ArrowUpRightIcon({ size: 15 })
            )
        ),
        h(
            "div",
            { className: "wf-color-swatches" },
            ACCENT_COLORS.map(colour =>
                h("button", {
                    key: colour.value,
                    type: "button",
                    className: `wf-color-swatch${themes.accentColor === colour.value ? " active" : ""}`,
                    style: { background: colour.value },
                    title: colour.label,
                    "aria-label": colour.label,
                    "aria-pressed": themes.accentColor === colour.value,
                    onClick: () => set({ accentColor: colour.value })
                })
            )
        ),

        h(
            "div",
            { className: "wf-theme-folder-panel" },
            h(
                "div",
                { className: "wf-theme-folder-head" },
                h(
                    "div",
                    { className: "wf-theme-folder-copy" },
                    h("span", { className: "wf-plugin-name" }, "Themes folder"),
                    h(
                        "p",
                        { className: "wf-plugin-desc" },
                        imported.length > 0
                            ? `${imported.length} CSS theme${imported.length === 1 ? "" : "s"} detected. Custom CSS is applied after the selected file.`
                            : "Drop .css themes into the folder, then refresh to detect them."
                    )
                ),
                h(
                    "button",
                    {
                        type: "button",
                        className: "wf-btn-secondary wf-theme-refresh",
                        disabled: !canRefreshThemes,
                        title: canRefreshThemes
                            ? "Scan the themes folder again"
                            : "The installed WhatsForge loader is required",
                        onClick: () => {
                            readHostBinding(REFRESH_THEMES_BINDING)?.("");
                        }
                    },
                    RefreshIcon({ size: 15 }),
                    "Refresh"
                )
            ),
            imported.length > 0
                ? h(
                      "div",
                      { className: "wf-theme-file-list" },
                      h(
                          "button",
                          {
                              type: "button",
                              className: `wf-theme-file-row${themes.folderTheme === "" ? " selected" : ""}`,
                              "aria-pressed": themes.folderTheme === "",
                              onClick: () => set({ folderTheme: "" })
                          },
                          h("span", { className: "wf-theme-file-name" }, "Use preset only"),
                          themes.folderTheme === "" ? CheckIcon({ size: 14 }) : null
                      ),
                      imported.map(theme => {
                          const selected = themes.folderTheme === theme.id;
                          return h(
                              "button",
                              {
                                  key: theme.id,
                                  type: "button",
                                  className: `wf-theme-file-row${selected ? " selected" : ""}`,
                                  "aria-pressed": selected,
                                  title: `${theme.name} (${theme.id})`,
                                  onClick: () => set({ folderTheme: theme.id })
                              },
                              h("span", { className: "wf-theme-file-name" }, theme.name),
                              selected
                                  ? CheckIcon({ size: 14 })
                                  : h("span", { className: "wf-theme-file-type" }, ".css")
                          );
                      })
                  )
                : h(
                      "p",
                      { className: "wf-theme-folder-empty" },
                      canOpenThemes
                          ? "The folder is ready. Add a CSS theme and choose Refresh."
                          : "Attach the installed loader to enable theme-folder discovery."
                  )
        ),

        h("h3", { className: "wf-section-title" }, "Bubble corners"),
        h(
            "div",
            { className: "wf-group-card" },
            h(
                "div",
                { className: "wf-group-row wf-opt-row wf-opt-row--slider" },
                h(
                    "div",
                    { className: "wf-opt-text" },
                    h(
                        "label",
                        { className: "wf-opt-label", htmlFor: "wf-theme-bubble-radius" },
                        "Corner radius"
                    ),
                    h(
                        "span",
                        { className: "wf-opt-hint" },
                        "Adjusts incoming and outgoing message bubble roundness across WhatsApp."
                    )
                ),
                h(
                    "div",
                    { className: "wf-opt-control" },
                    h(
                        "div",
                        { className: "wf-opt-slider" },
                        h("input", {
                            id: "wf-theme-bubble-radius",
                            type: "range",
                            min: 0,
                            max: 24,
                            step: 1,
                            "aria-label": "Bubble corner radius",
                            value: String(themes.bubbleRadius),
                            onInput: (e: { target: { value: string } }) =>
                                set({ bubbleRadius: Number(e.target.value) })
                        }),
                        h("span", { className: "wf-opt-value" }, `${themes.bubbleRadius} px`)
                    )
                )
            )
        ),

        h("h3", { className: "wf-section-title" }, "Your own CSS"),
        h("p", { className: "wf-section-hint" }, "Applied as you type. Nothing here is sent anywhere."),
        h("textarea", {
            className: "wf-code-editor",
            "aria-label": "Custom CSS",
            rows: 8,
            spellCheck: false,
            defaultValue: themes.customCss,
            // No onUpdate: re-rendering the panel would blow away the caret.
            onChange: (e: { target: { value: string } }) => {
                const css = e.target.value;
                settingsStore.getThemes().customCss = css;
                applyTheme();
                pendingCss = css;
                ensureCssFlushHook();
                clearTimeout(cssDebounce);
                cssDebounce = setTimeout(flushPendingCss, 300);
            },
            onBlur: () => flushPendingCss()
        })
    );
}

let cssDebounce: ReturnType<typeof setTimeout> | undefined;
let pendingCss: string | undefined;
let cssFlushHooked = false;

function flushPendingCss(): void {
    clearTimeout(cssDebounce);
    cssDebounce = undefined;
    if (pendingCss === undefined) return;
    const css = pendingCss;
    pendingCss = undefined;
    settingsStore.updateThemes({ customCss: css });
}

function ensureCssFlushHook(): void {
    if (cssFlushHooked || typeof window === "undefined" || typeof window.addEventListener !== "function")
        return;
    cssFlushHooked = true;
    window.addEventListener("pagehide", flushPendingCss);
    window.addEventListener("beforeunload", flushPendingCss);
}

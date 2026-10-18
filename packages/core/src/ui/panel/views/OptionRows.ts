/**
 * Renders a plugin's settings schema.
 *
 * This is the whole reason plugins declare options instead of drawing them: a
 * plugin author writes `{ type: "slider", label: "Row height", min: 44, max: 72 }`
 * and the panel produces the control, the label, the hint, the persistence and the
 * live re-apply. No plugin ships markup, so every plugin's settings look and
 * behave the same, and improving this file improves all of them at once.
 */
import type { PluginOption, SettingsSchema, SettingsValues } from "../../../plugins/types";
import { settingsStore } from "../../../state/settings";
import { h, type Node } from "../../host";

/** Stored value if the user has set one, schema default otherwise. */
function valuesFor(schema: SettingsSchema, pluginId: string): SettingsValues {
    const stored = settingsStore.getPluginOptions(pluginId);
    const out: SettingsValues = {};
    for (const [key, option] of Object.entries(schema)) {
        out[key] = Object.hasOwn(stored, key) ? stored[key] : option.default;
    }
    return out;
}

export function OptionRows(
    pluginId: string,
    schema: SettingsSchema,
    onUpdate?: () => void,
    enabled = true
): Node[] {
    const values = valuesFor(schema, pluginId);

    const commit = (key: string, value: unknown) => {
        settingsStore.setPluginOptions(pluginId, { [key]: value });
        onUpdate?.();
    };

    return (
        Object.entries(schema)
            // `when` is evaluated against the values as they are right now, so a
            // sub-option appears the moment its parent toggle is switched on.
            .filter(([, option]) => option.when?.(values) !== false)
            .map(([key, option]) => row(pluginId, key, option, values[key], commit, enabled))
    );
}

function row(
    pluginId: string,
    key: string,
    option: PluginOption,
    value: unknown,
    commit: (key: string, value: unknown) => void,
    enabled: boolean
): Node {
    const id = `wf-opt-${pluginId}-${key}`;
    const label = h(
        "div",
        { className: "wf-opt-text" },
        h("label", { className: "wf-opt-label", htmlFor: id }, option.label),
        option.hint ? h("span", { className: "wf-opt-hint" }, option.hint) : null
    );

    return h(
        "div",
        {
            key,
            className: `wf-opt-row wf-opt-row--${option.type}${option.parent ? " wf-opt-row--nested" : ""}${enabled ? "" : " is-disabled"}`,
            "aria-disabled": !enabled,
            "data-parent-option": option.parent
        },
        label,
        h(
            "div",
            { className: "wf-opt-control" },
            control(id, option, value, next => commit(key, next), !enabled)
        )
    );
}

function control(
    id: string,
    option: PluginOption,
    value: unknown,
    set: (value: unknown) => void,
    disabled: boolean
): Node {
    switch (option.type) {
        case "boolean":
            return h(
                "label",
                {
                    className: `wf-switch shadcn-switch${disabled ? " is-disabled" : ""}`,
                    "data-shadcn": "switch"
                },
                h("input", {
                    id,
                    type: "checkbox",
                    "aria-label": option.label,
                    checked: value === true,
                    disabled,
                    onChange: (e: { target: { checked: boolean } }) => set(e.target.checked)
                }),
                h("span", { className: "wf-slider shadcn-switch-thumb", "data-shadcn": "switch-thumb" })
            );

        case "select":
            return h(
                "select",
                {
                    id,
                    className: "wf-opt-select shadcn-select",
                    "aria-label": option.label,
                    value: String(value ?? option.default),
                    disabled,
                    onChange: (e: { target: { value: string } }) => set(e.target.value)
                },
                option.choices.map(choice =>
                    h("option", { key: choice.value, value: choice.value }, choice.label)
                )
            );

        case "string": {
            const problem = option.validate?.(String(value ?? ""));
            return h(
                "div",
                { className: "wf-opt-field" },
                h(option.multiline ? "textarea" : "input", {
                    id,
                    className: `wf-opt-input shadcn-input${typeof problem === "string" ? " invalid" : ""}`,
                    "aria-label": option.label,
                    type: option.multiline ? undefined : "text",
                    rows: option.multiline ? 4 : undefined,
                    placeholder: option.placeholder,
                    disabled,
                    // Uncontrolled: a controlled input re-rendered on every
                    // keystroke loses the caret position mid-word.
                    defaultValue: String(value ?? ""),
                    onBlur: (e: { target: { value: string } }) => set(e.target.value)
                }),
                typeof problem === "string" ? h("span", { className: "wf-opt-error" }, problem) : null
            );
        }

        case "number":
            return h("input", {
                id,
                className: "wf-opt-input shadcn-input wf-opt-input--number",
                "aria-label": option.label,
                type: "number",
                min: option.min,
                max: option.max,
                step: option.step ?? 1,
                disabled,
                defaultValue: String(value ?? option.default),
                onBlur: (e: { target: { value: string } }) => {
                    const parsed = Number(e.target.value);
                    if (Number.isFinite(parsed)) set(clamp(parsed, option.min, option.max));
                }
            });

        case "slider": {
            const current = Number(value ?? option.default);
            const unit = option.unit ? ` ${option.unit}` : "";
            return h(
                "div",
                { className: "wf-opt-slider shadcn-slider" },
                h("input", {
                    id,
                    type: "range",
                    "aria-label": option.label,
                    min: option.min,
                    max: option.max,
                    step: option.step ?? 1,
                    value: String(current),
                    disabled,
                    // `input` rather than `change`: the plugin re-applies live, so
                    // the effect follows the thumb instead of waiting for release.
                    onInput: (e: { target: { value: string } }) => set(Number(e.target.value))
                }),
                h("span", { className: "wf-opt-value" }, `${current}${unit}`)
            );
        }
    }
}

function clamp(value: number, min?: number, max?: number): number {
    if (min !== undefined && value < min) return min;
    if (max !== undefined && value > max) return max;
    return value;
}

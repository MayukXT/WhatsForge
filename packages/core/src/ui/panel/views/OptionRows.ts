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
import { SelectControl } from "./SelectControl";

const stringDrafts = new Map<string, { raw: string; error: string }>();
let draftEpoch = 0;
let draftResetHooked = false;

function ensureDraftResetHook(): void {
    if (draftResetHooked || typeof window === "undefined" || typeof window.addEventListener !== "function")
        return;
    draftResetHooked = true;
    window.addEventListener("whatsforge:preferences-changed", () => {
        stringDrafts.clear();
        draftEpoch += 1;
    });
}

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
            .map(([key, option]) => row(pluginId, key, option, values[key], commit, enabled, onUpdate))
    );
}

function row(
    pluginId: string,
    key: string,
    option: PluginOption,
    value: unknown,
    commit: (key: string, value: unknown) => void,
    enabled: boolean,
    onUpdate?: () => void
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
            control(id, option, value, next => commit(key, next), !enabled, onUpdate)
        )
    );
}

function control(
    id: string,
    option: PluginOption,
    value: unknown,
    set: (value: unknown) => void,
    disabled: boolean,
    onUpdate?: () => void
): Node {
    switch (option.type) {
        case "boolean":
            return h(
                "label",
                {
                    className: `wf-switch${disabled ? " is-disabled" : ""}`
                },
                h("input", {
                    id,
                    type: "checkbox",
                    "aria-label": option.label,
                    checked: value === true,
                    disabled,
                    onChange: (e: { target: { checked: boolean } }) => set(e.target.checked)
                }),
                h("span", { className: "wf-slider" })
            );

        case "select":
            return h(SelectControl, {
                id,
                ariaLabel: option.label,
                value: String(value ?? option.default),
                choices: option.choices.map(choice => ({
                    value: String(choice.value),
                    label: choice.label
                })),
                disabled,
                onChange: set
            });

        case "string": {
            ensureDraftResetHook();
            const draft = stringDrafts.get(id);
            const problem = draft?.error ?? option.validate?.(String(value ?? ""));
            return h(
                "div",
                { className: "wf-opt-field" },
                h(option.multiline ? "textarea" : "input", {
                    key: `${id}:${draftEpoch}`,
                    id,
                    className: `wf-opt-input${typeof problem === "string" ? " invalid" : ""}`,
                    "aria-label": option.label,
                    type: option.multiline ? undefined : "text",
                    rows: option.multiline ? 4 : undefined,
                    placeholder: option.placeholder,
                    disabled,
                    // Uncontrolled: a controlled input re-rendered on every
                    // keystroke loses the caret position mid-word.
                    defaultValue: draft ? draft.raw : String(value ?? ""),
                    onBlur: (e: { target: { value: string } }) => {
                        const err = option.validate?.(e.target.value);
                        if (typeof err === "string") {
                            stringDrafts.set(id, { raw: e.target.value, error: err });
                            onUpdate?.();
                            return;
                        }
                        stringDrafts.delete(id);
                        set(e.target.value);
                    }
                }),
                typeof problem === "string" ? h("span", { className: "wf-opt-error" }, problem) : null
            );
        }

        case "number":
            return h("input", {
                id,
                className: "wf-opt-input wf-opt-input--number",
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
                { className: "wf-opt-slider" },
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

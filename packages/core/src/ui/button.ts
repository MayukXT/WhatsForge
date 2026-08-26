/**
 * WhatsForge Reusable Button Component.
 *
 * Combines WhatsForge-Outline-Inactive (default) and WhatsForge-Outline-Active
 * (hover/active) into smooth interactive hover states.
 */
import { h, type Node } from "./host";
import { ACTIVE_PATHS, INACTIVE_PATHS } from "./icons";

export interface WhatsForgeButtonProps {
    /** Button size in pixels for the icon (defaults to 24). */
    size?: number;
    /** Whether the button is in active / selected state. */
    active?: boolean;
    /** Optional text label next to the icon. */
    label?: string;
    /** Accessible title / tooltip. */
    title?: string;
    /** Accessible aria-label. */
    ariaLabel?: string;
    /** Click event handler. */
    onClick?: (event: unknown) => void;
    /** Disabled state. */
    disabled?: boolean;
    /** Additional custom CSS class names. */
    className?: string;
    /** Custom inline styles. */
    style?: Record<string, string | number>;
    /** Button HTML type. */
    type?: "button" | "submit" | "reset";
}

/**
 * Creates the dual-state SVG icon node containing both Inactive & Active layers.
 */
export function createDualStateIcon(size = 24): Node {
    return h(
        "span",
        {
            className: "wf-button__icon",
            style: { width: `${size}px`, height: `${size}px` },
            "aria-hidden": true
        },
        // Inactive (Outline) SVG layer
        h(
            "svg",
            {
                className: "wf-icon--inactive",
                viewBox: "0 0 500 500",
                width: size,
                height: size,
                preserveAspectRatio: "xMidYMid meet"
            },
            h("path", { fill: "currentColor", d: INACTIVE_PATHS.gear }),
            h("path", { fill: "currentColor", d: INACTIVE_PATHS.flame }),
            h("path", { fill: "currentColor", d: INACTIVE_PATHS.phone })
        ),
        // Active (Solid Filled) SVG layer
        h(
            "svg",
            {
                className: "wf-icon--active",
                viewBox: "0 0 500 500",
                width: size,
                height: size,
                preserveAspectRatio: "xMidYMid meet"
            },
            h("path", { fill: "currentColor", d: ACTIVE_PATHS.gear }),
            h("path", { fill: "currentColor", fillRule: "evenodd", d: ACTIVE_PATHS.flameAndPhone })
        )
    );
}

/**
 * WhatsForge Reusable Button Component.
 *
 * @example
 * ```ts
 * const button = WhatsForgeButton({
 *   size: 24,
 *   title: "WhatsForge Settings",
 *   onClick: () => openSettings()
 * });
 * ```
 */
export function WhatsForgeButton(props: WhatsForgeButtonProps = {}): Node {
    const {
        size = 24,
        active = false,
        label,
        title = "WhatsForge",
        ariaLabel,
        onClick,
        disabled = false,
        className = "",
        style,
        type = "button"
    } = props;

    const classNames = [
        "wf-button",
        active ? "wf-button--active" : "",
        disabled ? "wf-button--disabled" : "",
        className
    ]
        .filter(Boolean)
        .join(" ");

    return h(
        "button",
        {
            type,
            className: classNames,
            title,
            "aria-label": ariaLabel ?? title,
            "aria-pressed": active ? "true" : "false",
            disabled,
            onClick,
            style
        },
        createDualStateIcon(size),
        label ? h("span", { className: "wf-button__label" }, label) : null
    );
}

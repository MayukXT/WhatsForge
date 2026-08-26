import type React from "react";
import { useState } from "react";
import { ACTIVE_PATHS, INACTIVE_PATHS } from "./icons";

export interface WhatsForgeButtonReactProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    /** Size of the logo icon in pixels (default: 24). */
    size?: number;
    /** Controlled active state. When true, permanently renders the active filled logo. */
    active?: boolean;
    /** Optional text label to display next to the icon. */
    label?: string;
    /** Hover color override (defaults to #f9f9f9). */
    activeColor?: string;
    /** Inactive resting color override (defaults to #a5a5a5). */
    inactiveColor?: string;
}

/**
 * Reusable WhatsForge React Button Component.
 *
 * Smoothly transitions from the outline logo (Inactive) to the solid filled logo (Active) on hover/focus.
 */
export const WhatsForgeButton: React.FC<WhatsForgeButtonReactProps> = ({
    size = 24,
    active = false,
    label,
    activeColor = "#f9f9f9",
    inactiveColor = "#a5a5a5",
    className = "",
    title = "WhatsForge",
    disabled = false,
    onClick,
    style,
    ...rest
}) => {
    const [isHovered, setIsHovered] = useState(false);
    const isShowingActive = active || isHovered;

    return (
        <button
            type="button"
            title={title}
            aria-label={rest["aria-label"] || title}
            aria-pressed={active}
            disabled={disabled}
            onClick={onClick}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            onFocus={() => setIsHovered(true)}
            onBlur={() => setIsHovered(false)}
            className={`wf-button ${active ? "wf-button--active" : ""} ${className}`}
            style={{
                position: "relative",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "8px",
                padding: "8px",
                border: "none",
                borderRadius: "8px",
                background: isHovered ? "rgba(255, 255, 255, 0.08)" : "transparent",
                color: isShowingActive ? activeColor : inactiveColor,
                cursor: disabled ? "not-allowed" : "pointer",
                outline: "none",
                userSelect: "none",
                transition: "all 0.2s cubic-bezier(0.4, 0, 0.2, 1)",
                ...style
            }}
            {...rest}
        >
            <span
                style={{
                    position: "relative",
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: size,
                    height: size,
                    flexShrink: 0
                }}
            >
                {/* Inactive Outline Layer */}
                <svg
                    viewBox="0 0 500 500"
                    width={size}
                    height={size}
                    preserveAspectRatio="xMidYMid meet"
                    style={{
                        position: isShowingActive ? "absolute" : "relative",
                        top: 0,
                        left: 0,
                        opacity: isShowingActive ? 0 : 1,
                        transform: isShowingActive ? "scale(0.95)" : "scale(1)",
                        transition: "opacity 0.2s ease, transform 0.2s ease",
                        pointerEvents: "none"
                    }}
                    aria-hidden="true"
                >
                    <path fill="currentColor" d={INACTIVE_PATHS.gear} />
                    <path fill="currentColor" d={INACTIVE_PATHS.flame} />
                    <path fill="currentColor" d={INACTIVE_PATHS.phone} />
                </svg>

                {/* Active Solid Layer */}
                <svg
                    viewBox="0 0 500 500"
                    width={size}
                    height={size}
                    preserveAspectRatio="xMidYMid meet"
                    style={{
                        position: isShowingActive ? "relative" : "absolute",
                        top: 0,
                        left: 0,
                        opacity: isShowingActive ? 1 : 0,
                        transform: isShowingActive ? "scale(1)" : "scale(0.95)",
                        transition: "opacity 0.2s ease, transform 0.2s ease",
                        pointerEvents: "none"
                    }}
                    aria-hidden="true"
                >
                    <path fill="currentColor" d={ACTIVE_PATHS.gear} />
                    <path fill="currentColor" fillRule="evenodd" d={ACTIVE_PATHS.flameAndPhone} />
                </svg>
            </span>

            {label && (
                <span
                    style={{
                        fontFamily: "inherit",
                        fontSize: "14px",
                        fontWeight: 500,
                        lineHeight: 1,
                        color: "inherit"
                    }}
                >
                    {label}
                </span>
            )}
        </button>
    );
};

export default WhatsForgeButton;

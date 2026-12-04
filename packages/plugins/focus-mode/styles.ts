import { BLACKOUT_CSS } from "./blackout";

export const PICKER_ID = "wf-focus-picker";

export function createFocusUiStyles(): string {
    return `${BLACKOUT_CSS}
#${PICKER_ID} {
    position: fixed;
    inset-inline-start: calc(var(--wf-rail-width, 64px) + 12px);
    bottom: 16px;
    z-index: 2147483630;
    width: 340px;
    max-width: calc(100vw - 88px);
    transform-origin: left bottom;
    clip-path: inset(-100dvh -2px 0 -2px);
    color: var(--wf-ink, #f5f2ec);
    border-radius: 25px;
    box-sizing: border-box;
    box-shadow: none;
    font-family: "WhatsApp Sans Var", "WhatsApp Sans", "Segoe UI Variable", -apple-system,
        BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    font-weight: 400;
    font-size: 14px;
    line-height: 20px;
}
#${PICKER_ID} * {
    box-sizing: border-box;
}
#${PICKER_ID} .wf-fp-surface {
    position: absolute;
    inset: 0;
    border: 1px solid rgba(255, 255, 255, 0.09);
    border-radius: inherit;
    background: var(--wf-surface, #1b1e20);
    transform-origin: center bottom;
    pointer-events: none;
}
#${PICKER_ID} .wf-fp-scroll {
    position: relative;
    max-height: calc(100dvh - 32px);
    overflow: auto;
    overscroll-behavior: contain;
    padding: 21px;
    border-radius: inherit;
}
#${PICKER_ID} [hidden] { display: none !important; }
#${PICKER_ID} .wf-fp-stage { position: relative; }
#${PICKER_ID} .wf-fp-leaving {
    position: absolute;
    inset: 0 0 auto;
    pointer-events: none;
}
#${PICKER_ID} .wf-fp-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    margin-bottom: 14px;
}
#${PICKER_ID} .wf-fp-title {
    margin: 0;
    font-size: 18px;
    line-height: 24px;
    font-weight: 400;
    color: var(--wf-ink, #f5f2ec);
}
#${PICKER_ID} .wf-fp-close {
    appearance: none;
    background: transparent;
    color: var(--wf-muted, #b9b4ac);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 9999px;
    width: 30px;
    height: 30px;
    position: relative;
    display: inline-grid;
    place-items: center;
    flex: none;
    padding: 0;
    cursor: pointer;
    font: inherit;
    font-size: 16px;
    line-height: 1;
}
#${PICKER_ID} .wf-fp-close::before,
#${PICKER_ID} .wf-fp-close::after {
    content: "";
    grid-area: 1 / 1;
    width: 13px;
    height: 1.5px;
    border-radius: 1px;
    background: currentColor;
    transform: rotate(45deg);
}
#${PICKER_ID} .wf-fp-close::after { transform: rotate(-45deg); }
#${PICKER_ID} .wf-fp-close:hover {
    color: var(--wf-ink, #f5f2ec);
    background: rgba(255, 255, 255, 0.06);
}
#${PICKER_ID} .wf-fp-tabs {
    position: relative;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 4px;
    padding: 4px;
    border-radius: 9999px;
    background: var(--wf-canvas, #111315);
    border: 1px solid rgba(255, 255, 255, 0.08);
    margin-bottom: 16px;
}
#${PICKER_ID} .wf-fp-indicator {
    position: absolute;
    inset-block: 4px;
    inset-inline-start: 4px;
    width: calc((100% - 16px) / 3);
    border-radius: inherit;
    background: var(--wf-mint, #1d3b2b);
    transform: translateX(calc(var(--wf-tab-index, 0) * (100% + 4px)));
    transition: transform 180ms cubic-bezier(0.32, 0.72, 0, 1);
    pointer-events: none;
}
#${PICKER_ID} .wf-fp-indicator:dir(rtl) {
    transform: translateX(calc(var(--wf-tab-index, 0) * (-100% - 4px)));
}
#${PICKER_ID} .wf-fp-tab {
    position: relative;
    appearance: none;
    border: none;
    background: transparent;
    color: var(--wf-muted, #b9b4ac);
    border-radius: 9999px;
    padding: 7px 10px;
    font: inherit;
    font-size: 13px;
    font-weight: 400;
    cursor: pointer;
    text-align: center;
}
#${PICKER_ID} .wf-fp-tab[aria-selected="true"] {
    color: var(--wf-ink, #f5f2ec);
}
#${PICKER_ID} .wf-fp-body {
    display: flex;
    flex-direction: column;
    gap: 14px;
}
#${PICKER_ID} .wf-fp-label {
    display: block;
    font-size: 12px;
    line-height: 16px;
    color: var(--wf-muted, #b9b4ac);
    margin-bottom: 6px;
}
#${PICKER_ID} .wf-fp-presets {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}
#${PICKER_ID} .wf-fp-chip {
    appearance: none;
    background: transparent;
    color: var(--wf-ink, #f5f2ec);
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 9999px;
    padding: 6px 12px;
    font: inherit;
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
}
#${PICKER_ID} .wf-fp-chip[aria-pressed="true"] {
    background: var(--wf-mint, #1d3b2b);
    border-color: var(--wf-accent, #25d366);
}
#${PICKER_ID} .wf-fp-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
}
#${PICKER_ID} .wf-fp-grid2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
}
#${PICKER_ID} .wf-fp-input {
    width: 100%;
    min-height: 38px;
    padding: 8px 14px;
    border-radius: 9999px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    background: var(--wf-surface-raised, #24282a);
    color: var(--wf-ink, #f5f2ec);
    font: inherit;
    font-size: 13px;
    color-scheme: dark;
}
#${PICKER_ID} .wf-fp-input--compact {
    width: 92px;
    text-align: center;
    font-variant-numeric: tabular-nums;
}
#${PICKER_ID} .wf-fp-input--compact::-webkit-inner-spin-button,
#${PICKER_ID} .wf-fp-input--compact::-webkit-outer-spin-button {
    -webkit-appearance: none;
    margin: 0;
}
#${PICKER_ID} .wf-fp-toggle-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 0 2px;
    border-radius: 0;
    background: transparent;
    border: 0;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
}
#${PICKER_ID} .wf-fp-toggle-copy {
    min-width: 0;
}
#${PICKER_ID} .wf-fp-toggle-title {
    margin: 0;
    font-size: 13px;
    line-height: 18px;
    color: var(--wf-ink, #f5f2ec);
}
#${PICKER_ID} .wf-fp-toggle-hint {
    margin: 2px 0 0;
    font-size: 12px;
    line-height: 16px;
    color: var(--wf-faint, #918c84);
}
#${PICKER_ID} .wf-fp-switch {
    appearance: none;
    position: relative;
    width: 42px;
    height: 24px;
    border-radius: 9999px;
    border: 1px solid rgba(255, 255, 255, 0.2);
    background: rgba(255, 255, 255, 0.12);
    cursor: pointer;
    flex-shrink: 0;
    padding: 0;
}
#${PICKER_ID} .wf-fp-switch::after {
    content: "";
    position: absolute;
    top: 3px;
    left: 3px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--wf-ink, #f5f2ec);
    transition: transform 140ms ease;
}
#${PICKER_ID} .wf-fp-switch[aria-checked="true"] {
    background: var(--wf-accent, #25d366);
    border-color: var(--wf-accent, #25d366);
}
#${PICKER_ID} .wf-fp-switch[aria-checked="true"]::after {
    transform: translateX(18px);
    background: #092416;
}
#${PICKER_ID} .wf-fp-primary {
    appearance: none;
    width: 100%;
    min-height: 44px;
    padding: 10px 20px;
    border-radius: 9999px;
    border: none;
    background: var(--wf-accent, #25d366);
    color: #092416;
    font: inherit;
    font-size: 14px;
    font-weight: 400;
    cursor: pointer;
}
#${PICKER_ID} .wf-fp-primary:hover {
    background: var(--wf-accent-hover, #53df7e);
}
#${PICKER_ID} .wf-fp-secondary {
    appearance: none;
    min-height: 36px;
    padding: 6px 14px;
    border-radius: 9999px;
    border: 1px solid rgba(255, 255, 255, 0.24);
    background: transparent;
    color: var(--wf-ink, #f5f2ec);
    font: inherit;
    font-size: 13px;
    cursor: pointer;
}
#${PICKER_ID} .wf-fp-secondary:hover {
    background: rgba(255, 255, 255, 0.06);
}
#${PICKER_ID} .wf-fp-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 16px;
    border-radius: 9999px;
    background: var(--wf-mint, #1d3b2b);
    border: 1px solid rgba(37, 211, 102, 0.32);
    font-size: 13px;
    font-variant-numeric: tabular-nums;
    margin-bottom: 12px;
}
#${PICKER_ID} .wf-fp-schedule-list {
    display: flex;
    flex-direction: column;
    border-top: 1px solid rgba(255, 255, 255, 0.08);
}
#${PICKER_ID} .wf-fp-schedule-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 0;
    border-radius: 0;
    background: transparent;
    border: 0;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
#${PICKER_ID} .wf-fp-schedule-meta {
    min-width: 0;
}
#${PICKER_ID} .wf-fp-schedule-name {
    margin: 0;
    font-size: 13px;
    color: var(--wf-ink, #f5f2ec);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}
#${PICKER_ID} .wf-fp-schedule-sub {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--wf-muted, #b9b4ac);
    font-variant-numeric: tabular-nums;
}
#${PICKER_ID} .wf-fp-days {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 4px;
}
#${PICKER_ID} .wf-fp-day {
    appearance: none;
    height: 32px;
    border-radius: 9999px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    background: transparent;
    color: var(--wf-muted, #b9b4ac);
    font: inherit;
    font-size: 12px;
    cursor: pointer;
    padding: 0;
}
#${PICKER_ID} .wf-fp-day[aria-pressed="true"] {
    background: var(--wf-mint, #1d3b2b);
    border-color: var(--wf-accent, #25d366);
    color: var(--wf-ink, #f5f2ec);
}
#${PICKER_ID} .wf-fp-empty {
    margin: 0;
    padding: 14px 16px;
    border-radius: 25px;
    background: transparent;
    border: 1px solid rgba(255, 255, 255, 0.08);
    color: var(--wf-faint, #918c84);
    font-size: 13px;
    text-align: center;
}
#${PICKER_ID} .wf-fp-del {
    appearance: none;
    background: transparent;
    border: none;
    color: var(--wf-faint, #918c84);
    cursor: pointer;
    font: inherit;
    font-size: 13px;
    padding: 4px 6px;
    border-radius: 9999px;
}
#${PICKER_ID} .wf-fp-del:hover {
    color: var(--wf-danger-ink, #ffb9b2);
}
#${PICKER_ID} :focus-visible {
    outline: 2px solid var(--wf-ink, #f5f2ec);
    outline-offset: 2px;
}
#${PICKER_ID} button {
    transition: transform 120ms cubic-bezier(0.23, 1, 0.32, 1), color 100ms, background-color 100ms;
}
@media (prefers-reduced-motion: no-preference) {
    #${PICKER_ID}[data-motion="pointer"] button:active:not(:disabled) {
        transform: scale(0.97);
        transition-duration: 75ms;
    }
}
#${PICKER_ID}[data-motion="instant"] *,
#${PICKER_ID}[data-motion="instant"] *::after { transition-duration: 0s; }
@media (prefers-reduced-motion: reduce) {
    #${PICKER_ID} *, #${PICKER_ID} *::after { transition-duration: 0s !important; }
}
`;
}

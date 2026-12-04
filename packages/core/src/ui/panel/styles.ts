/**
 * WhatsForge's real-panel visual system.
 *
 * The panel follows the supplied WhatsApp design brief with a dark content surface,
 * a contrasting dark navigation sidebar, regular-weight system sans, generous
 * tiles, pill controls, flat surfaces, and a single voltage-green action. Panel
 * tokens are namespaced; the Appearance runtime separately owns a curated
 * semantic token bridge for whole-WhatsApp theming.
 */

export const PANEL_CSS = `
:root {
  --wf-theme-canvas: #111315;
  --wf-theme-surface: #1b1e20;
  --wf-theme-surface-raised: #24282a;
  --wf-theme-ink: #f5f2ec;
  --wf-theme-muted: #b9b4ac;
  --wf-theme-faint: #918c84;
  --wf-theme-mint: #1d3b2b;
  --wf-theme-green: #25d366;
  --wf-theme-danger-surface: #3a2423;
  --wf-theme-danger-ink: #ffb9b2;
  --wf-theme-warning-surface: #3a301a;
  --wf-theme-warning-ink: #f4cf6b;
  --wf-theme-hairline: rgb(255 255 255 / 14%);
  --wf-theme-hairline-strong: rgb(255 255 255 / 30%);
  --wf-theme-scroll-thumb: rgb(255 255 255 / 24%);
  --wf-theme-scroll-thumb-hover: rgb(255 255 255 / 40%);
  --wf-theme-switch-off: rgb(255 255 255 / 16%);
  --wf-accent: #25d366;
  --wf-accent-hover: #53df7e;

  --wf-canvas: var(--wf-theme-canvas);
  --wf-ink: var(--wf-theme-ink);
  --wf-muted: var(--wf-theme-muted);
  --wf-faint: var(--wf-theme-faint);
  --wf-surface: var(--wf-theme-surface);
  --wf-surface-raised: var(--wf-theme-surface-raised);
  --wf-mint: var(--wf-theme-mint);
  --wf-green: var(--wf-theme-green);
  --wf-danger-surface: var(--wf-theme-danger-surface);
  --wf-danger-ink: var(--wf-theme-danger-ink);
  --wf-warning-surface: var(--wf-theme-warning-surface);
  --wf-warning-ink: var(--wf-theme-warning-ink);
  --wf-hairline: var(--wf-theme-hairline);
  --wf-hairline-strong: var(--wf-theme-hairline-strong);
  --wf-line: var(--wf-theme-line, rgba(255, 255, 255, 0.09));
  --wf-line-strong: var(--wf-theme-hairline-strong, rgba(255, 255, 255, 0.22));
  --wf-scroll-thumb: var(--wf-theme-scroll-thumb);
  --wf-scroll-thumb-hover: var(--wf-theme-scroll-thumb-hover);

  /* The in-panel navigation is dark, but lifted above the content canvas. */
  --wf-nav-canvas: #181b1d;
  --wf-nav-ink: #f5f2ec;
  --wf-nav-muted: #b1ada6;
  --wf-nav-faint: #85817b;
  --wf-nav-surface: #24292b;
  --wf-nav-mint: #1f3c2d;
  --wf-nav-accent: #25d366;
  --wf-nav-hairline: rgb(255 255 255 / 11%);
  --wf-nav-hairline-strong: rgb(255 255 255 / 24%);

  /* Compatibility aliases for plugin/custom CSS authors. */
  --wf-bg: var(--wf-canvas);
  --wf-border: var(--wf-hairline);
  --wf-border-strong: var(--wf-hairline-strong);
  --wf-text-primary: var(--wf-ink);
  --wf-text-secondary: var(--wf-muted);
  --wf-text-muted: var(--wf-faint);
  --wf-danger: var(--wf-danger-ink);
  --wf-danger-dim: var(--wf-danger-surface);
  --wf-warning: var(--wf-warning-ink);
  --wf-warning-dim: var(--wf-warning-surface);

  --wf-radius-tile: 25px;
  --wf-radius-pill: 9999px;
  --wf-radius-full: 50%;
  --wf-font: "WhatsApp Sans Var", "Segoe UI Variable", -apple-system,
    BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  --wf-ease: cubic-bezier(0.16, 1, 0.3, 1);
  --wf-ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
  --wf-t-fast: 120ms;
  --wf-t-med: 180ms;
  --wf-t-slow: 240ms;

  --wf-local-unseen: #25d366;
  --wf-local-unseen-fg: #092416;
  --wf-local-held: #f4c34e;
  --wf-local-held-fg: #302400;
}

#whatsforge-panel-mount {
  /* Component tokens stay inside the panel; generic names collide with WhatsApp. */
  --background: var(--wf-canvas);
  --foreground: var(--wf-ink);
  --card: var(--wf-surface);
  --card-foreground: var(--wf-ink);
  --popover: var(--wf-surface-raised);
  --popover-foreground: var(--wf-ink);
  --primary: var(--wf-accent);
  --primary-foreground: #092416;
  --secondary: var(--wf-surface-raised);
  --secondary-foreground: var(--wf-ink);
  --muted: var(--wf-surface-raised);
  --muted-foreground: var(--wf-muted);
  --accent: var(--wf-mint);
  --accent-foreground: var(--wf-ink);
  --destructive: var(--wf-danger-ink);
  --destructive-foreground: var(--wf-ink);
  --border: var(--wf-hairline);
  --input: var(--wf-hairline-strong);
  --ring: var(--wf-ink);
  --radius: var(--wf-radius-tile);

}

/* Panel host -------------------------------------------------------------- */
#whatsforge-panel-mount {
  position: absolute;
  inset: 0 0 0 var(--wf-rail-width, 64px);
  z-index: 400;
  display: flex;
  overflow: hidden;
  background: var(--wf-canvas);
  isolation: isolate;
}
#whatsforge-panel-mount[data-closing] { pointer-events: none; }

.wf-panel-host,
.wf-panel-host * {
  box-sizing: border-box;
}

.wf-panel-host {
  position: absolute;
  inset: 0;
  display: flex;
  min-width: 0;
  overflow: hidden;
  background: var(--wf-canvas);
  color: var(--wf-ink);
  color-scheme: dark;
  font-family: var(--wf-font);
  font-size: 14px;
  font-weight: 400;
  line-height: 1.45;
}

.wf-panel-host button,
.wf-panel-host input,
.wf-panel-host select,
.wf-panel-host textarea {
  font: inherit;
}

:where(.wf-panel-host button) {
  color: inherit;
  border: 0;
  cursor: pointer;
  transition:
    transform var(--wf-t-fast) var(--wf-ease),
    background-color var(--wf-t-fast) ease,
    border-color var(--wf-t-fast) ease,
    color var(--wf-t-fast) ease;
}

.wf-panel-host :focus-visible {
  outline: 2px solid var(--wf-ink);
  outline-offset: 2px;
}

.wf-panel-host ::-webkit-scrollbar {
  width: 8px;
  height: 8px;
}

.wf-panel-host ::-webkit-scrollbar-track {
  background: transparent;
}

.wf-panel-host ::-webkit-scrollbar-thumb {
  background: var(--wf-scroll-thumb);
  border: 2px solid transparent;
  border-radius: var(--wf-radius-pill);
  background-clip: padding-box;
}

.wf-panel-host ::-webkit-scrollbar-thumb:hover {
  background: var(--wf-scroll-thumb-hover);
  border: 2px solid transparent;
  background-clip: padding-box;
}

@media (prefers-reduced-motion: no-preference) {
  #whatsforge-panel-mount[data-motion="pointer"] button:not(:disabled):active {
    transform: scale(0.97);
    transition-duration: 75ms;
  }
}

@keyframes wf-view-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}


.wf-panel-host .wf-rail-icon--active {
  color: var(--wf-ink);
}

/* Navigation -------------------------------------------------------------- */
.wf-nav-pane {
  display: flex;
  /* The category view must never be allowed to resize the navigation. */
  flex: 0 0 288px;
  flex-direction: column;
  width: 288px;
  min-width: 288px;
  background: var(--wf-nav-canvas);
  border-right: 1px solid var(--wf-nav-hairline);
}

.wf-nav-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 28px 24px 24px;
}

.wf-brand-container {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 12px;
  color: var(--wf-nav-ink);
  user-select: none;
}

.wf-brand-container .wf-brand-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 40px;
  width: 40px;
  height: 40px;
  color: var(--wf-nav-ink);
  background: var(--wf-nav-surface);
  border: 1px solid var(--wf-nav-hairline);
  border-radius: var(--wf-radius-full);
}

.wf-brand-mark img,
.wf-about-logo img {
  display: block;
}

.wf-brand-title {
  display: block;
  overflow: hidden;
  font-size: 18px;
  line-height: 22px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wf-version-pill {
  display: block;
  margin-top: 3px;
  color: var(--wf-nav-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 16px;
}

button.wf-version-pill,
.wf-version-pill.is-action {
  padding: 0;
  color: var(--wf-nav-ink);
  text-align: left;
  text-decoration: underline;
  text-decoration-color: transparent;
  text-underline-offset: 3px;
  background: transparent;
}

.wf-version-pill.is-action:hover {
  text-decoration-color: currentColor;
}

.wf-close-btn {
  display: flex;
  flex: 0 0 40px;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  color: var(--wf-nav-muted);
  background: transparent;
  border-radius: var(--wf-radius-full);
}

.wf-close-btn:hover {
  color: var(--wf-nav-ink);
  background: var(--wf-nav-surface);
}

.wf-search-box {
  position: relative;
  display: flex;
  align-items: center;
}

.wf-search-icon {
  position: absolute;
  left: 16px;
  color: var(--wf-faint);
  pointer-events: none;
  transition: color var(--wf-t-fast) ease;
}

.wf-search-box:focus-within .wf-search-icon {
  color: var(--wf-ink);
}

.wf-search-input {
  width: 100%;
  height: 46px;
  padding: 0 44px 0 46px;
  color: var(--wf-ink);
  background: var(--wf-surface-raised);
  border: 1px solid var(--wf-line-strong);
  border-radius: var(--wf-radius-pill);
  outline: none;
}

.wf-search-input::placeholder {
  color: var(--wf-faint);
}

.wf-search-input:focus-visible {
  border-color: var(--wf-accent);
  outline: 2px solid var(--wf-accent);
  outline-offset: 2px;
}

.wf-search-clear {
  position: absolute;
  right: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  color: var(--wf-faint);
  background: transparent;
  border-radius: var(--wf-radius-full);
}

.wf-search-clear:hover {
  color: var(--wf-ink);
  background: var(--wf-surface);
}

.wf-search-highlight {
  color: var(--wf-accent);
  font-weight: 400;
  text-decoration: underline;
  text-decoration-thickness: 1.5px;
  text-underline-offset: 2px;
  background: transparent;
}

.wf-categories-list {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  padding: 0 16px 24px;
  overflow-y: auto;
}
.wf-nav-track {
  position: relative;
  display: grid;
  grid-auto-rows: 1fr;
  gap: 8px;
  flex: none;
  isolation: isolate;
}
.wf-nav-indicator {
  position: absolute;
  grid-area: 1 / 1 / 2 / 2;
  inset: 0;
  pointer-events: none;
  border-radius: var(--wf-radius-tile);
  background: var(--wf-nav-surface);
  border: 1px solid var(--wf-nav-hairline);
  transform: translateY(calc(var(--wf-nav-index) * (100% + 8px)));
  transition: transform 180ms var(--wf-ease-drawer);
}

.wf-nav-item {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 50px;
  width: 100%;
  padding: 0 16px;
  color: var(--wf-nav-muted);
  text-align: left;
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--wf-radius-tile);
}

@media (hover: hover) and (pointer: fine) {
  .wf-nav-item:not(.active):hover {
    color: var(--wf-nav-ink);
    background: rgb(255 255 255 / 6%);
  }
}

.wf-nav-item.active {
  color: var(--wf-nav-ink);
  font-weight: 600;
}

.wf-nav-indicator::before {
  position: absolute;
  inset-inline-start: 9px;
  top: 50%;
  transform: translateY(-50%);
  width: 7px;
  height: 7px;
  content: "";
  background: var(--wf-nav-mint);
  border: 1px solid var(--wf-nav-ink);
  border-radius: var(--wf-radius-full);
}

.wf-nav-item-left {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 14px;
  padding-left: 8px;
}

.wf-nav-item-left svg {
  flex: 0 0 auto;
  color: currentColor;
}

.wf-nav-count {
  min-width: 28px;
  padding: 3px 9px;
  color: var(--wf-nav-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 16px;
  text-align: center;
  background: transparent;
  border: 1px solid var(--wf-nav-hairline-strong);
  border-radius: var(--wf-radius-pill);
}

.wf-nav-item.active .wf-nav-count {
  color: var(--wf-nav-ink);
  background: var(--wf-nav-mint);
  border-color: var(--wf-nav-ink);
}

.wf-nav-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 84px;
  padding: 18px 20px;
  color: var(--wf-nav-ink);
  background: var(--wf-nav-canvas);
  border-top: 1px solid var(--wf-nav-hairline);
}

.wf-nav-update-banner {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 14px 12px;
  padding: 11px 13px;
  border-radius: 14px;
  border: 1px solid color-mix(in srgb, var(--wf-green) 42%, var(--wf-nav-hairline));
  background: color-mix(in srgb, var(--wf-green) 11%, var(--wf-nav-surface));
  color: var(--wf-nav-ink);
  font: inherit;
  text-align: start;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}

.wf-nav-update-banner:hover:not(:disabled) {
  background: color-mix(in srgb, var(--wf-green) 18%, var(--wf-nav-surface));
  border-color: var(--wf-green);
}

.wf-nav-update-banner:disabled {
  opacity: 0.85;
  cursor: default;
}

.wf-nav-update-icon {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  background: var(--wf-green);
  color: #0b141a;
}

.wf-nav-update-text {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.38;
  color: var(--wf-nav-ink);
}

.wf-nav-footer-text {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 10px;
}

.wf-status-dot {
  flex: 0 0 8px;
  width: 8px;
  height: 8px;
  background: var(--wf-nav-accent);
  border: 1px solid var(--wf-nav-surface);
  border-radius: var(--wf-radius-full);
}

.wf-status-dot.paused {
  background: transparent;
}

.wf-nav-footer-text .title,
.wf-nav-footer-text .sub {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wf-nav-footer-text .title {
  font-size: 15px;
  line-height: 20px;
}

.wf-nav-footer-text .sub {
  margin-top: 2px;
  color: var(--wf-nav-muted);
  font-size: 12px;
  line-height: 16px;
}

/* Content ----------------------------------------------------------------- */
.wf-content-pane {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 36px 42px 56px;
  overflow-y: auto;
  background: var(--wf-canvas);
}

.wf-view {
  width: min(100%, 860px);
  margin: 0 auto;
  animation: wf-view-in var(--wf-t-med) var(--wf-ease);
}

.wf-content-header {
  margin: 0 0 28px;
}

.wf-content-header--with-search {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
}

.wf-content-header-copy {
  min-width: 0;
}

.wf-content-search {
  flex: 0 1 280px;
  min-width: 220px;
  padding-top: 2px;
}

.wf-content-header h2 {
  margin: 0;
  color: var(--wf-ink);
  font-size: clamp(31px, 3.1vw, 43px);
  font-weight: 400;
  letter-spacing: -0.025em;
  line-height: 1.04;
  text-wrap: balance;
}

.wf-content-header p {
  max-width: 62ch;
  margin: 10px 0 0;
  color: var(--wf-muted);
  font-size: 15px;
  line-height: 23px;
}

.wf-section-title {
  margin: 32px 0 8px;
  color: var(--wf-ink);
  font-size: 20px;
  font-weight: 400;
  line-height: 26px;
}

.wf-section-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  min-width: 0;
  gap: 8px 18px;
}

.wf-section-title-row .wf-section-title {
  min-width: 0;
  margin-right: auto;
}

.wf-section-hint {
  margin: 0 0 16px;
  color: var(--wf-muted);
  font-size: 15px;
  line-height: 22px;
}

.wf-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  margin: 0 0 20px;
}

.wf-filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.wf-filter-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.wf-plugins-folder-btn,
.wf-plugins-refresh-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 14px;
  font-size: 13px;
}

.wf-plugins-refresh-btn {
  padding: 0 11px;
}

.wf-folder-action {
  position: relative;
  isolation: isolate;
  overflow: hidden;
}
.wf-folder-action::before {
  content: "";
  position: absolute;
  z-index: -1;
  inset: 0;
  background: color-mix(in srgb, #25d366 18%, var(--wf-canvas));
  transform: translateX(-101%);
  opacity: 0;
  transition: transform 200ms var(--wf-ease-drawer), opacity 100ms;
}
.wf-folder-action[data-phase="success"]::before {
  transform: translateX(0);
  opacity: 1;
}
.wf-folder-icon {
  display: inline-grid;
  place-items: center;
  width: 16px;
  height: 16px;
  flex: none;
}
.wf-folder-icon svg { display: block; }
.wf-folder-action[data-phase="success"] .wf-folder-icon { color: #25d366; }
.wf-folder-action[data-phase="error"] .wf-folder-icon, .wf-folder-error { color: var(--wf-danger-ink); }
.wf-folder-error { margin: -8px 0 16px; font-size: 13px; }
.wf-folder-status {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-reduced-motion: no-preference) {
  .wf-folder-action[data-phase="pending"] .wf-folder-icon { animation: wf-folder-spin 650ms linear infinite; }
  .wf-folder-action[data-phase="success"] .wf-folder-icon svg { animation: wf-folder-tick 150ms var(--wf-ease); }
}
@keyframes wf-folder-spin { to { transform: rotate(1turn); } }
@keyframes wf-folder-tick { from { opacity: 0; transform: scale(0.92); } }
@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
  .wf-plugins-folder-btn[data-phase="idle"] .wf-folder-icon {
    transition: transform 120ms var(--wf-ease);
  }
  .wf-plugins-folder-btn[data-phase="idle"]:not([aria-disabled="true"]):hover .wf-folder-icon {
    transform: translate(1.5px, -1.5px);
  }
}

.wf-filter-chip--custom.has-custom:not(.active) {
  border-color: var(--wf-accent);
  color: var(--wf-ink);
}

.wf-custom-badge {
  display: inline-flex;
  align-items: center;
  min-height: 22px;
  padding: 0 9px;
  font-size: 12px;
  line-height: 18px;
  color: var(--wf-ink);
  background: var(--wf-mint);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-pill);
}

.wf-plugin-errors {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 0 18px;
  padding: 14px 18px;
  background: var(--wf-danger-surface);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
  color: var(--wf-danger-ink);
  font-size: 13px;
  line-height: 19px;
}

.wf-plugin-errors-title {
  color: var(--wf-ink);
  font-size: 14px;
}

.wf-plugin-error-item {
  overflow-wrap: anywhere;
}

.wf-filter-chip {
  min-height: 36px;
  padding: 0 14px;
  color: var(--wf-ink);
  font-size: 14px;
  line-height: 20px;
  background: transparent;
  border: 1px solid var(--wf-hairline-strong);
  border-radius: var(--wf-radius-pill);
}

.wf-filter-chip:hover {
  background: var(--wf-surface);
}

.wf-filter-chip.active {
  background: var(--wf-mint);
  border-color: var(--wf-accent);
}

.wf-group-card {
  overflow: hidden;
  background: var(--wf-surface);
  border: 1px solid var(--wf-line);
  border-radius: var(--wf-radius-tile);
}

.wf-group-card > .wf-group-row + .wf-group-row {
  border-top: 1px solid var(--wf-line);
}

.wf-group-card.danger {
  background: var(--wf-danger-surface);
  border-color: rgb(122 46 39 / 25%);
}

.wf-group-row {
  min-height: 76px;
  padding: 18px 22px;
}

/* wf-opt-row is also used inside plugin details. Keep grouped settings rows
   padded even though the generic option rule appears later in this sheet. */
.wf-group-card > .wf-group-row.wf-opt-row {
  min-height: 76px;
  padding: 18px 22px;
}

/* Secondary settings pages ------------------------------------------------ */
.wf-settings-view {
  container-type: inline-size;
  display: grid;
  gap: 28px;
  min-width: 0;
}

.wf-settings-view > * { min-width: 0; }
.wf-settings-view > .wf-content-header { margin: 0; }

.wf-settings-heading {
  margin: 0 0 10px;
  color: var(--wf-ink);
  font-size: 20px;
  font-weight: 400;
  line-height: 1.3;
}

.wf-setting-row,
.wf-reset-section,
.wf-release-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px 24px;
  min-width: 0;
  padding: 20px 24px;
}

.wf-setting-row + .wf-setting-row,
.wf-release-row,
.wf-group-card > :not(:first-child).wf-settings-disclosure {
  border-top: 1px solid var(--wf-line);
}

.wf-setting-copy {
  display: grid;
  gap: 4px;
  min-width: 0;
  overflow-wrap: anywhere;
}

.wf-setting-label {
  margin: 0;
  color: var(--wf-ink);
  font-size: 16px;
  font-weight: 400;
  line-height: 1.4;
}

.wf-setting-hint {
  max-width: 65ch;
  margin: 0;
  color: var(--wf-muted);
  font-size: 14px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.wf-setting-note,
.wf-setting-error { display: block; margin-top: 4px; }
.wf-setting-error,
.wf-release-error { color: var(--wf-danger-ink); }
.wf-setting-hint code,
.wf-version-details code,
.wf-runtime-facts code {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 0.93em;
}

.wf-master-setting .wf-setting-row { padding-block: 26px; }
.wf-master-setting .wf-setting-label { font-size: 22px; line-height: 1.25; }
.wf-setting-copy label { cursor: pointer; }

.wf-reset-section {
  align-items: center;
  padding: 20px 0 0;
  border-top: 1px solid var(--wf-hairline);
}
.wf-reset-section .wf-settings-heading { margin: 0; font-size: 17px; }
.wf-reset-section .wf-setting-hint { font-size: 13px; }

.wf-settings-disclosure > summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 48px;
  padding: 12px 24px;
  color: var(--wf-ink);
  font-size: 14px;
  list-style: none;
  cursor: pointer;
}
.wf-settings-disclosure > summary::-webkit-details-marker { display: none; }
.wf-settings-disclosure > summary:hover { background: var(--wf-surface-raised); }
.wf-settings-disclosure > summary:focus-visible,
.wf-activity-list:focus-visible,
.wf-hooks-table-wrap:focus-visible {
  outline-offset: -4px;
}
.wf-disclosure-chevron {
  flex: none;
  color: var(--wf-muted);
  transition: rotate var(--wf-t-fast) var(--wf-ease);
}
.wf-settings-disclosure[open] > summary .wf-disclosure-chevron { rotate: 90deg; }

.wf-transfer .wf-setting-row { min-height: 92px; }
.wf-transfer-button,
.wf-release-link { gap: 8px; }
.wf-settings-view .wf-transfer-button {
  flex: 0 0 auto;
  width: 10.5em;
  max-width: 100%;
  min-height: 44px;
  padding-inline: 12px;
  color: var(--wf-ink);
  font: inherit;
  background: var(--wf-surface-raised);
}
.wf-settings-view .wf-transfer-button:hover { border-color: var(--wf-ink); }
.wf-settings-view .wf-transfer-button:active { background: var(--wf-canvas); }
.wf-transfer-button svg,
.wf-release-link svg { flex: none; }

.wf-transfer-feedback:not(:empty),
.wf-transfer-warning {
  margin: 0;
  padding: 12px 24px;
  overflow-wrap: anywhere;
  color: var(--wf-ink);
  font-size: 14px;
  border-top: 1px solid var(--wf-line);
}
.wf-transfer-feedback.is-error { color: var(--wf-danger-ink); }
.wf-transfer-warning { color: var(--wf-warning-ink); }

.wf-backup-contents,
.wf-runtime-facts {
  display: grid;
  grid-template-columns: minmax(114px, 1fr) minmax(0, 2.6fr);
  gap: 10px 22px;
  margin: 0;
  padding: 8px 24px 20px;
  font-size: 14px;
  line-height: 1.45;
}
.wf-backup-contents dt,
.wf-runtime-facts dt { color: var(--wf-muted); }
.wf-backup-contents dd,
.wf-runtime-facts dd { min-width: 0; margin: 0; overflow-wrap: anywhere; }

.wf-storage-state {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 7px;
  color: var(--wf-muted);
  font-size: 13px;
}
.wf-storage-state::before {
  width: 7px;
  height: 7px;
  content: "";
  background: var(--wf-faint);
  border-radius: 50%;
}
.wf-storage-state.connected::before { background: var(--wf-accent); }
.wf-config-tools {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 14px;
  padding: 0 24px 12px;
}
.wf-config-detail .wf-code-preview {
  border: 0;
  border-top: 1px solid var(--wf-line);
  border-radius: 0;
  background: var(--wf-canvas);
}
.wf-config-detail .wf-code-preview:focus-visible { outline-offset: -4px; }

/* Diagnostics ------------------------------------------------------------- */
.wf-health-heading {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 22px 24px;
}
.wf-health-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 42px;
  height: 42px;
  color: var(--wf-muted);
  background: var(--wf-surface-raised);
  border-radius: 50%;
}
.wf-health-icon.has-issues { color: var(--wf-warning-ink); background: var(--wf-warning-surface); }
.wf-health-icon.is-running { color: var(--wf-ink); background: var(--wf-mint); }
.wf-health-title {
  margin: 0;
  font-size: 22px;
  font-weight: 400;
  line-height: 1.25;
}
.wf-issue-list,
.wf-activity-list { margin: 0; padding: 0; list-style: none; }
.wf-issue-row {
  padding: 13px 24px;
  border-top: 1px solid var(--wf-line);
  overflow-wrap: anywhere;
}
.wf-issue-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 3px 10px; }
.wf-issue-state { color: var(--wf-warning-ink); font-size: 12px; }
.wf-issue-row .wf-setting-hint { margin-top: 2px; }
.wf-issue-row strong { color: var(--wf-ink); font-weight: 400; }
.wf-running-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
  gap: 8px 18px;
  margin: 0;
  padding: 4px 24px 18px;
  color: var(--wf-muted);
  overflow-wrap: anywhere;
  list-style: none;
}
.wf-activity-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 14px 22px;
  border-bottom: 1px solid var(--wf-line);
}
.wf-activity-filters { display: flex; flex-wrap: wrap; gap: 6px; }
.wf-activity-filter {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 0 13px;
  color: var(--wf-muted);
  background: transparent;
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-pill);
}
.wf-activity-filter:hover { color: var(--wf-ink); background: var(--wf-surface-raised); }
.wf-activity-filter[aria-pressed="true"] { color: var(--wf-ink); background: var(--wf-mint); border-color: var(--wf-accent); }
.wf-filter-count { font-size: 12px; font-variant-numeric: tabular-nums; }
.wf-event-order,
.wf-event-time,
.wf-event-source { color: var(--wf-muted); font-size: 12px; }
.wf-activity-list { max-height: 350px; overflow-y: auto; }
.wf-event {
  display: grid;
  grid-template-columns: 60px minmax(0, 1fr) auto;
  align-items: baseline;
  gap: 4px 14px;
  padding: 14px 22px;
}
.wf-event + .wf-event { border-top: 1px solid var(--wf-line); }
.wf-event-level {
  justify-self: start;
  padding: 2px 8px;
  color: var(--wf-muted);
  background: var(--wf-surface-raised);
  border-radius: var(--wf-radius-pill);
  font-size: 12px;
}
.wf-event--warn .wf-event-level { color: var(--wf-warning-ink); background: var(--wf-warning-surface); }
.wf-event--error .wf-event-level { color: var(--wf-danger-ink); background: var(--wf-danger-surface); }
.wf-event-copy { min-width: 0; overflow-wrap: anywhere; }
.wf-event-message { margin: 0; color: var(--wf-ink); font-size: 14px; line-height: 1.45; white-space: pre-wrap; }
.wf-event-time { white-space: nowrap; font-variant-numeric: tabular-nums; }
.wf-detail-empty { margin: 0; padding: 20px 24px; color: var(--wf-muted); font-size: 14px; }
.wf-runtime-facts dd { font-variant-numeric: tabular-nums; }
.wf-runtime-facts small { display: block; color: var(--wf-muted); font-size: 12px; }
.wf-runtime-heading {
  margin: 0;
  padding: 16px 24px 8px;
  font-size: 16px;
  font-weight: 400;
  border-top: 1px solid var(--wf-line);
}

.wf-hooks-table-wrap {
  width: 100%;
  overflow-x: auto;
}

.wf-hooks-table {
  min-width: 540px;
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 13px;
  line-height: 18px;
  text-align: left;
}

.wf-hooks-table th,
.wf-hooks-table td {
  padding: 11px 16px;
  vertical-align: middle;
  border-bottom: 1px solid var(--wf-line);
}

.wf-hooks-table th:nth-child(1) {
  width: 38%;
}

.wf-hooks-table th:nth-child(2) {
  width: 28%;
}

.wf-hooks-table th:nth-child(3) {
  width: 120px;
}

.wf-hooks-table th {
  color: var(--wf-faint);
  font-size: 11px;
  font-weight: 400;
  letter-spacing: 0.06em;
  line-height: 16px;
  text-transform: uppercase;
  white-space: nowrap;
  background: var(--wf-surface-raised);
}

.wf-hooks-table tbody tr:last-child td {
  border-bottom: 0;
}

.wf-hooks-mono {
  font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
  color: var(--wf-ink);
  overflow-wrap: anywhere;
}

.wf-hooks-owner {
  color: var(--wf-muted);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.wf-hooks-status-col {
  width: 96px;
  text-align: right;
  white-space: nowrap;
}

.wf-hook-status {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 7px;
  color: var(--wf-ink);
  font-size: 12.5px;
}

.wf-hook-dot {
  display: inline-block;
  flex: 0 0 8px;
  width: 8px;
  height: 8px;
  background: var(--wf-accent);
  border-radius: var(--wf-radius-full);
}

.wf-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 64px 24px;
  color: var(--wf-muted);
  text-align: center;
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
}

.wf-empty-state-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 52px;
  margin-bottom: 4px;
  color: var(--wf-ink);
  background: var(--wf-mint);
  border: 1px solid var(--wf-ink);
  border-radius: var(--wf-radius-full);
}

.wf-empty-state-title {
  color: var(--wf-ink);
  font-size: 18px;
  line-height: 24px;
}

.wf-empty-state-hint {
  max-width: 42ch;
  color: var(--wf-muted);
  font-size: 15px;
  line-height: 22px;
}

/* Plugins ----------------------------------------------------------------- */
.wf-plugin-group-title {
  margin: 18px 0 8px;
  color: var(--wf-muted);
  font-size: 13px;
  font-weight: 400;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}

.wf-filter-bar + .wf-plugin-group-title,
.wf-content-header + .wf-plugin-group-title {
  margin-top: 4px;
}

.wf-plugin-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wf-plugin-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 20px 22px;
  background: var(--wf-surface);
  border: 1px solid var(--wf-line);
  border-radius: var(--wf-radius-tile);
  transition: border-color var(--wf-t-fast) ease, background-color var(--wf-t-fast) ease;
}

.wf-plugin-card:hover,
.wf-plugin-card.open {
  border-color: var(--wf-line-strong);
}


.wf-plugin-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  gap: 16px;
}

.wf-plugin-identity {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  min-width: 0;
  gap: 14px;
}

.wf-plugin-avatar {
  display: flex;
  flex: 0 0 34px;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  color: var(--wf-ink);
  font-size: 15px;
  line-height: 20px;
  text-transform: uppercase;
  background: var(--wf-mint);
  border: 1px solid var(--wf-ink);
  border-radius: var(--wf-radius-full);
  user-select: none;
}

.wf-plugin-avatar.off {
  color: var(--wf-muted);
  background: var(--wf-canvas);
  border-color: var(--wf-line-strong);
}

.wf-plugin-body {
  flex: 1 1 auto;
  min-width: 0;
}

.wf-plugin-name-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.wf-plugin-name {
  color: var(--wf-ink);
  font-size: 16px;
  line-height: 21px;
}

.wf-plugin-card .wf-plugin-name {
  font-weight: 600;
  letter-spacing: -0.01em;
}

.wf-plugin-desc {
  margin: 3px 0 0;
  color: var(--wf-muted);
  font-size: 13.5px;
  line-height: 19px;
}

.wf-opt-text .wf-plugin-desc {
  margin-top: 0;
}

.wf-risk-chip {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 10px;
  color: var(--wf-ink);
  font-size: 12px;
  line-height: 16px;
  white-space: nowrap;
  cursor: help;
  border: 1px solid var(--wf-line-strong);
  border-radius: var(--wf-radius-pill);
}

.wf-risk-chip.caution {
  background: var(--wf-warning-surface);
  color: var(--wf-warning-ink);
  border-color: var(--wf-warning-ink);
}

.wf-risk-chip.risky {
  background: var(--wf-danger-surface);
  color: var(--wf-danger-ink);
  border-color: var(--wf-danger-ink);
}

.wf-risk-chip.safe {
  background: var(--wf-mint);
}

.wf-plugin-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  align-self: center;
  gap: 10px;
}

.wf-plugin-expand {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  color: var(--wf-muted);
  background: transparent;
  border-radius: var(--wf-radius-full);
}

.wf-plugin-expand:hover {
  color: var(--wf-ink);
  background: var(--wf-surface-raised);
}

.wf-plugin-expand svg {
  display: block;
  transition: transform 180ms var(--wf-ease);
}

.wf-detail-clip {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 180ms var(--wf-ease);
}

.wf-detail-clip.open {
  grid-template-rows: 1fr;
}

.wf-detail-clip > .wf-detail-inner {
  min-height: 0;
  overflow: hidden;
  opacity: 0;
  transform: translateY(-6px);
  transform-origin: top;
  transition:
    opacity 120ms ease-out,
    transform 180ms var(--wf-ease);
}

.wf-detail-clip.open > .wf-detail-inner {
  opacity: 1;
  transform: translateY(0);
}

.wf-group-card:has(.wf-select-wrap.is-open),
.wf-plugin-card:has(.wf-select-wrap.is-open) {
  position: relative;
  z-index: 30;
  overflow: visible;
}

.wf-group-row:has(.wf-select-wrap.is-open),
.wf-opt-row:has(.wf-select-wrap.is-open) {
  position: relative;
  z-index: 25;
}

.wf-detail-clip:has(.wf-select-wrap.is-open),
.wf-detail-clip.open > .wf-detail-inner:has(.wf-select-wrap.is-open) {
  overflow: visible;
  transform: none;
}

.wf-plugin-drawer {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 18px;
  padding-top: 16px;
  border-top: 1px solid var(--wf-line);
}

.wf-plugin-caveat {
  margin: 0;
  padding: 4px 0 4px 12px;
  color: var(--wf-muted);
  font-size: 13px;
  line-height: 19px;
  background: transparent;
  border: 0;
  border-left: 2px solid var(--wf-warning-ink);
  border-radius: 0;
}

.wf-drawer-disclosure {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--wf-line);
  padding-top: 8px;
}

.wf-disclosure-toggle {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 7px;
  min-height: 32px;
  padding: 4px 0;
  color: var(--wf-muted);
  font-size: 13px;
  line-height: 18px;
  background: transparent;
  border: 0;
  border-radius: 0;
}

.wf-disclosure-toggle:hover {
  color: var(--wf-ink);
}

.wf-disclosure-toggle svg {
  display: block;
  transition: transform 160ms var(--wf-ease);
}

.wf-drawer-disclosure-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-top: 10px;
}

.wf-drawer-status-list {
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--wf-line);
}

.wf-drawer-status-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 14px;
  padding: 8px 0;
  border-bottom: 1px solid var(--wf-line);
  font-size: 13px;
  line-height: 18px;
}

.wf-drawer-status-name {
  flex: 0 0 auto;
  color: var(--wf-ink);
}

.wf-drawer-status-detail {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--wf-muted);
  text-align: right;
}

.wf-drawer-status-detail.is-issue {
  color: var(--wf-danger-ink);
}

.wf-plugin-meta {
  overflow-wrap: anywhere;
  color: var(--wf-faint);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 16px;
}

.wf-perm-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.wf-perm-title {
  color: var(--wf-ink);
  font-size: 13px;
  line-height: 18px;
}

.wf-perm-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding-left: 18px;
  background: transparent;
  border: 0;
  border-radius: 0;
}

.wf-perm-list li {
  color: var(--wf-muted);
  font-size: 13px;
  line-height: 19px;
}

.wf-perm-list li::marker {
  color: var(--wf-faint);
}

/* Schema controls --------------------------------------------------------- */
.wf-opt-list {
  display: flex;
  flex-direction: column;
}

.wf-opt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  min-height: 48px;
  gap: 16px;
  padding: 13px 0;
  flex-wrap: wrap;
}

.wf-opt-row + .wf-opt-row {
  border-top: 1px solid var(--wf-line);
}

/* Dependent settings stay in the same schema-driven list, with a crisp 2px
   left rule and zero nested rounded box. */
.wf-opt-row--nested {
  min-height: 48px;
  margin-left: 4px;
  padding-left: 16px;
  border-left: 2px solid var(--wf-line-strong);
  background: transparent;
  border-radius: 0;
}

.wf-opt-row.is-disabled {
  color: var(--wf-faint);
}

.wf-opt-row.is-disabled .wf-opt-text {
  opacity: 0.62;
}

.wf-opt-row.is-disabled .wf-opt-label,
.wf-opt-row.is-disabled .wf-opt-hint {
  cursor: not-allowed;
}

.wf-opt-row--string {
  flex-direction: column;
  align-items: stretch;
  gap: 10px;
}

.wf-opt-row--string .wf-opt-control {
  width: 100%;
  margin-left: 0;
}

.wf-opt-text {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  min-width: 0;
  gap: 3px;
}

.wf-opt-label {
  color: var(--wf-ink);
  font-size: 14px;
  line-height: 20px;
  cursor: pointer;
}

.wf-opt-hint {
  color: #8f959a;
  font-size: 12.5px;
  line-height: 18px;
}

.wf-opt-control {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  margin-left: auto;
}

.wf-select-wrap {
  position: relative;
  min-width: 196px;
  max-width: 100%;
}

.wf-select-trigger,
.wf-opt-select,
.wf-opt-input {
  min-height: 40px;
  padding: 0 14px;
  color: var(--wf-ink);
  font-family: inherit;
  font-size: 14px;
  line-height: 20px;
  background: var(--wf-surface-raised);
  border: 1px solid var(--wf-line-strong);
  border-radius: var(--wf-radius-pill);
  outline: none;
  color-scheme: dark;
}

.wf-select-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  padding: 0 14px 0 16px;
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--wf-t-fast) ease,
    background-color var(--wf-t-fast) ease,
    box-shadow var(--wf-t-fast) ease;
}

.wf-select-trigger:hover:not(:disabled) {
  background: var(--wf-surface-hover);
  border-color: color-mix(in srgb, var(--wf-line-strong) 75%, var(--wf-ink));
}

.wf-select-trigger-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wf-select-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  color: var(--wf-muted);
  transition:
    transform var(--wf-t-fast) var(--wf-ease),
    color var(--wf-t-fast) ease;
}

.wf-select-wrap.is-open .wf-select-chevron {
  color: var(--wf-accent);
  transform: rotate(180deg);
}

.wf-select-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 100%;
  width: max-content;
  max-width: min(320px, calc(100vw - 48px));
  max-height: 240px;
  padding: 6px;
  overflow-y: auto;
  background: var(--wf-surface-raised);
  border: 1px solid var(--wf-line-strong);
  border-radius: 16px;
  box-shadow:
    0 12px 32px rgb(0 0 0 / 56%),
    0 2px 8px rgb(0 0 0 / 32%);
}

.wf-select-wrap.is-drop-up .wf-select-menu {
  top: auto;
  bottom: calc(100% + 6px);
}

.wf-select-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  min-height: 36px;
  padding: 7px 12px;
  color: var(--wf-ink);
  font-family: inherit;
  font-size: 13.5px;
  line-height: 18px;
  text-align: left;
  white-space: nowrap;
  background: transparent;
  border: none;
  border-radius: 10px;
  cursor: pointer;
  transition:
    background-color 110ms ease,
    color 110ms ease;
}

.wf-select-option:hover,
.wf-select-option.is-active {
  background: var(--wf-surface-hover);
}

.wf-select-option.is-selected {
  color: var(--wf-ink);
  background: var(--wf-mint);
}

.wf-select-option-check {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  color: var(--wf-accent);
}

.wf-opt-select {
  min-width: 180px;
  max-width: 100%;
  color: var(--wf-ink);
  background-color: var(--wf-surface-raised);
  cursor: pointer;
}

.wf-opt-select option {
  color: var(--wf-ink);
  background: var(--wf-surface-raised);
}

.wf-opt-input--number {
  width: 100px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.wf-opt-input--number::-webkit-inner-spin-button,
.wf-opt-input--number::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.wf-opt-field {
  display: flex;
  flex-direction: column;
  width: 100%;
  gap: 6px;
}

.wf-opt-field .wf-opt-input {
  width: 100%;
  resize: vertical;
}

.wf-opt-field textarea.wf-opt-input {
  min-height: 104px;
  padding: 14px 16px;
  border-radius: var(--wf-radius-tile);
}

.wf-select-wrap.is-open .wf-select-trigger,
.wf-select-trigger:focus-visible,
.wf-opt-select:focus-visible,
.wf-opt-input:focus-visible {
  outline: none;
  border-color: var(--wf-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--wf-accent) 24%, transparent);
}

.wf-select-trigger:disabled,
.wf-opt-select:disabled,
.wf-opt-input:disabled {
  color: var(--wf-faint);
  background: var(--wf-canvas);
  border-color: var(--wf-line);
  cursor: not-allowed;
  opacity: 0.58;
}

.wf-opt-input.invalid {
  color: var(--wf-danger-ink);
  border-color: var(--wf-danger-ink);
}

.wf-opt-error {
  color: var(--wf-danger-ink);
  font-size: 12px;
  line-height: 16px;
}

.wf-opt-slider {
  display: flex;
  align-items: center;
  min-width: 0;
  max-width: 100%;
  gap: 14px;
}

.wf-opt-slider input[type="range"] {
  width: 196px;
  max-width: 100%;
  min-width: 110px;
  accent-color: var(--wf-accent);
  cursor: pointer;
}

.wf-opt-slider input[type="range"]:disabled {
  cursor: not-allowed;
  opacity: 0.42;
}

.wf-opt-value {
  min-width: 56px;
  color: var(--wf-muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  line-height: 18px;
  text-align: right;
}

/* Switches */
.wf-switch {
  position: relative;
  display: inline-block;
  flex: 0 0 48px;
  width: 48px;
  height: 28px;
  cursor: pointer;
}

.wf-switch.is-disabled {
  cursor: not-allowed;
  opacity: 0.48;
}

.wf-switch input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  cursor: pointer;
  opacity: 0;
}

.wf-switch input:disabled {
  cursor: not-allowed;
}

.wf-option-disabled-note {
  margin: 0;
  padding: 4px 0 4px 12px;
  color: var(--wf-muted);
  font-size: 13px;
  line-height: 19px;
  background: transparent;
  border: 0;
  border-left: 2px solid var(--wf-line-strong);
  border-radius: 0;
}

.wf-slider {
  position: absolute;
  inset: 0;
  background: var(--wf-surface-raised);
  border: 1px solid var(--wf-line-strong);
  border-radius: var(--wf-radius-pill);
  pointer-events: none;
  transition: background-color 160ms var(--wf-ease), border-color 160ms var(--wf-ease);
}

.wf-slider::before {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  content: "";
  background: var(--wf-muted);
  border: 0;
  border-radius: var(--wf-radius-full);
  transition: transform 160ms var(--wf-ease), background-color 160ms var(--wf-ease);
}

.wf-switch:hover:not(.is-disabled) .wf-slider {
  border-color: var(--wf-ink);
}

.wf-switch input:checked + .wf-slider {
  background: var(--wf-accent);
  border-color: var(--wf-accent);
}

.wf-switch:hover:not(.is-disabled) input:checked + .wf-slider {
  background: var(--wf-accent-hover);
  border-color: var(--wf-accent-hover);
}

.wf-switch input:checked + .wf-slider::before {
  transform: translateX(20px);
  background: #111315;
}

.wf-switch:active:not(.is-disabled) .wf-slider::before {
  transform: scale(1.08);
}

.wf-switch input:checked:active:not(:disabled) + .wf-slider::before {
  transform: translateX(20px) scale(1.08);
}

/* Buttons and editors ----------------------------------------------------- */
.wf-btn-primary,
.wf-btn-secondary,
.wf-btn-danger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 40px;
  padding: 0 22px;
  font-size: 15px;
  line-height: 20px;
  text-decoration: none;
  white-space: nowrap;
  border-radius: var(--wf-radius-pill);
}

.wf-btn-primary {
  min-height: 48px;
  padding: 0 25px;
  color: var(--wf-ink);
  background: var(--wf-green);
  border: 1px solid var(--wf-ink);
}

.wf-btn-primary:hover {
  background: var(--wf-accent-hover);
}

.wf-btn-secondary {
  color: var(--wf-ink);
  background: transparent;
  border: 1px solid var(--wf-hairline-strong);
}

.wf-btn-secondary:hover {
  background: var(--wf-surface);
  border-color: var(--wf-ink);
}


.wf-btn-secondary:disabled,
.wf-text-link:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.wf-text-link {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  gap: 6px;
  min-height: 40px;
  padding: 0;
  color: var(--wf-ink);
  font-size: 14px;
  line-height: 20px;
  text-decoration: underline;
  text-decoration-color: currentColor;
  text-underline-offset: 3px;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--wf-hairline-strong);
  border-radius: 0;
}

.wf-text-link:not(:disabled):hover {
  color: var(--wf-accent);
  border-color: var(--wf-accent);
}

.wf-text-link:not(:disabled) svg {
  transition: transform var(--wf-t-fast) var(--wf-ease), color var(--wf-t-fast) ease;
}

@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
  .wf-text-link:not(:disabled):hover svg { transform: translate(2px, -2px); }
}

.wf-panel-host .wf-btn-danger {
  color: var(--wf-danger-ink);
  background: var(--wf-surface);
  border: 1px solid var(--wf-danger-ink);
  transition: background-color var(--wf-t-fast) ease, border-color var(--wf-t-fast) ease;
}

.wf-btn-danger:hover,
.wf-btn-danger:focus-visible {
  background: var(--wf-surface-raised);
  border-color: var(--wf-danger-ink);
}

.wf-btn-danger:active {
  background: var(--wf-canvas);
}

.wf-code-editor {
  display: block;
  width: 100%;
  min-height: 220px;
  padding: 20px 24px;
  color: var(--wf-ink);
  font-family: var(--wf-font);
  font-size: 14px;
  line-height: 22px;
  background: var(--wf-surface);
  border: 1px solid var(--wf-line-strong);
  border-radius: var(--wf-radius-tile);
  outline: none;
  resize: vertical;
}

.wf-code-editor:focus-visible {
  border-color: var(--wf-accent);
  outline: 2px solid var(--wf-accent);
  outline-offset: 2px;
}

.wf-code-preview {
  box-sizing: border-box;
  width: 100%;
  max-height: 360px;
  margin: 0;
  padding: 20px 24px;
  overflow: auto;
  color: var(--wf-ink);
  font-family: ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace;
  font-size: 13px;
  line-height: 21px;
  white-space: pre;
  background: var(--wf-surface);
  border: 1px solid var(--wf-line);
  border-radius: var(--wf-radius-tile);
  outline: none;
  tab-size: 2;
}

.wf-code-preview:focus-visible {
  border-color: var(--wf-accent);
  outline: 2px solid var(--wf-accent);
  outline-offset: 2px;
}

/* Appearance -------------------------------------------------------------- */
.wf-theme-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.wf-theme-card {
  position: relative;
  min-width: 0;
  padding: 8px;
  color: var(--wf-ink);
  text-align: left;
  background: var(--wf-surface);
  border: 1px solid var(--wf-line);
  border-radius: var(--wf-radius-tile);
}

.wf-theme-card:hover,
.wf-theme-card.selected {
  border-color: var(--wf-ink);
}

.wf-theme-card.selected {
  background: var(--wf-mint);
}

.wf-theme-check {
  position: absolute;
  top: 16px;
  right: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  color: var(--wf-ink);
  background: var(--wf-surface);
  border: 1px solid var(--wf-ink);
  border-radius: var(--wf-radius-full);
}

.wf-theme-preview {
  position: relative;
  width: 100%;
  min-width: 0;
  height: 92px;
  overflow: hidden;
  border-radius: var(--wf-radius-tile);
}

.wf-theme-preview-rail {
  position: absolute;
  inset: 0 auto 0 0;
  width: 19%;
  opacity: 0.95;
}

.wf-theme-preview-list {
  position: absolute;
  inset: 12px auto 12px 24%;
  width: 22%;
  opacity: 0.55;
  background: rgb(255 255 255 / 23%);
  border-radius: var(--wf-radius-pill);
}

.wf-theme-preview-thread {
  position: absolute;
  inset: 10px 8px 10px 50%;
}

.wf-theme-preview-bubble {
  position: absolute;
  width: 58%;
  height: 16px;
  border-radius: var(--wf-radius-pill);
}

.wf-theme-preview-bubble.in {
  top: 20px;
  left: 0;
}

.wf-theme-preview-bubble.out {
  right: 0;
  bottom: 18px;
}

.wf-theme-name {
  display: block;
  padding: 12px 8px 6px;
  overflow: hidden;
  font-size: 14px;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wf-color-swatches {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  padding: 4px;
}

.wf-color-swatch {
  flex: 0 0 36px;
  width: 36px;
  height: 36px;
  border: 2px solid var(--wf-surface);
  outline: 1px solid var(--wf-line-strong);
  border-radius: var(--wf-radius-full);
}

.wf-color-swatch.active {
  outline: 2px solid var(--wf-accent);
  outline-offset: 2px;
}

.wf-theme-folder-panel {
  margin-top: 22px;
  padding: 18px 20px;
  background: var(--wf-surface);
  border: 1px solid var(--wf-line);
  border-radius: var(--wf-radius-tile);
}

.wf-theme-folder-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  gap: 12px 18px;
}

.wf-theme-folder-copy {
  flex: 1 1 220px;
  min-width: 0;
}

.wf-theme-folder-copy .wf-plugin-desc {
  margin-top: 4px;
}

.wf-theme-refresh {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 7px;
}

.wf-theme-refresh svg {
  display: block;
}

.wf-theme-file-list {
  display: flex;
  flex-direction: column;
  margin-top: 16px;
  border-top: 1px solid var(--wf-hairline);
}

.wf-theme-file-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  min-height: 42px;
  gap: 12px;
  padding: 0 2px;
  color: var(--wf-muted);
  text-align: left;
  background: transparent;
  border-bottom: 1px solid var(--wf-hairline);
}

.wf-theme-file-row:hover,
.wf-theme-file-row.selected {
  color: var(--wf-ink);
}

.wf-theme-file-row.selected {
  color: var(--wf-accent);
}

.wf-theme-file-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wf-theme-file-type {
  flex: 0 0 auto;
  color: var(--wf-faint);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.wf-theme-folder-empty {
  margin: 16px 0 0;
  color: var(--wf-faint);
  font-size: 13px;
  line-height: 19px;
}

/* About ------------------------------------------------------------------- */
.wf-about-banner {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 26px 24px;
}
.wf-about-logo {
  display: grid;
  place-items: center;
  flex: none;
  width: 64px;
  height: 64px;
  background: var(--wf-surface-raised);
  border-radius: 50%;
}
.wf-about-identity { min-width: 0; overflow-wrap: anywhere; }
.wf-about-banner-title { margin: 0; color: var(--wf-ink); font-size: 28px; font-weight: 400; line-height: 1.15; }
.wf-about-banner-sub { margin: 4px 0 0; color: var(--wf-muted); font-size: 14px; }
.wf-version-details {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 18px;
  margin: 12px 0 0;
  color: var(--wf-muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
.wf-version-details strong,
.wf-version-details code { color: var(--wf-ink); font-weight: 400; }
.wf-release-row { padding-block: 16px; }
.wf-release-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.wf-release-link { min-height: 42px; }
.wf-release-link.wf-btn-primary { color: #111315; background: var(--wf-accent); }
.wf-release-notes { padding: 4px 24px 18px; }
.wf-update-notes { margin: 6px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--wf-muted); font: inherit; }

.wf-project-links { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); margin: 0; }
.wf-project-link { min-width: 0; padding: 16px 22px; }
.wf-project-link + .wf-project-link { border-inline-start: 1px solid var(--wf-line); }
.wf-about-meta-label { color: var(--wf-muted); font-size: 13px; }
.wf-project-link dd { margin: 3px 0 0; }
.wf-about-link {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-height: 28px;
  color: var(--wf-ink);
  font-size: 15px;
  text-decoration: underline;
  text-decoration-color: var(--wf-hairline-strong);
  text-underline-offset: 3px;
}
.wf-about-link svg { flex: none; color: var(--wf-muted); }
.wf-about-link:hover,
.wf-about-link:focus-visible { color: var(--wf-accent); text-decoration-color: currentColor; }

.wf-about-steps {
  overflow: hidden;
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
}

.wf-about-step {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  align-items: start;
  gap: 18px;
  padding: 20px 22px;
}

.wf-about-step + .wf-about-step {
  border-top: 1px solid var(--wf-hairline);
}

.wf-about-step-index {
  color: var(--wf-accent);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 22px;
}

.wf-about-step-copy {
  min-width: 0;
}

.wf-about-step-copy h4 {
  margin: 0;
  color: var(--wf-ink);
  font-size: 16px;
  font-weight: 400;
  line-height: 22px;
}

.wf-about-step-copy p {
  max-width: 70ch;
  margin: 5px 0 0;
  color: var(--wf-muted);
  font-size: 14px;
  line-height: 21px;
}

/* Responsive and reduced motion ----------------------------------------- */
@media (max-width: 980px) {
  .wf-content-pane {
    padding-right: 32px;
    padding-left: 32px;
  }

  .wf-theme-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  .wf-nav-pane {
    width: 248px;
    flex-basis: 248px;
    min-width: 248px;
  }

  .wf-content-pane {
    padding: 32px 24px 48px;
  }

  .wf-content-header--with-search {
    flex-direction: column;
    gap: 16px;
  }

  .wf-content-search {
    width: 100%;
    min-width: 0;
  }

  .wf-plugin-header {
    flex-wrap: wrap;
  }

  .wf-plugin-actions {
    width: 100%;
    justify-content: flex-end;
  }

  .wf-opt-row:not(.wf-opt-row--boolean) {
    align-items: flex-start;
    flex-direction: column;
    gap: 10px;
  }

  .wf-opt-row:not(.wf-opt-row--boolean) .wf-opt-control,
  .wf-opt-row--select .wf-opt-control {
    width: 100%;
    margin-left: 0;
    justify-content: flex-start;
  }

  .wf-opt-row--action {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }

  .wf-select-wrap,
  .wf-opt-select {
    width: 100%;
  }

  .wf-opt-slider {
    width: 100%;
  }

  .wf-opt-slider input[type="range"] {
    flex: 1 1 auto;
    width: auto;
  }


}

@media (max-width: 560px) {
  .wf-nav-pane {
    width: 224px;
    flex-basis: 224px;
    min-width: 224px;
  }

  .wf-nav-header {
    padding-right: 16px;
    padding-left: 16px;
  }

  .wf-categories-list {
    padding-right: 8px;
    padding-left: 8px;
  }

  .wf-nav-footer {
    padding: 18px 16px;
  }

  .wf-content-pane {
    padding-right: 16px;
    padding-left: 16px;
  }

  .wf-content-header h2 {
    font-size: 32px;
  }

  .wf-theme-grid {
    grid-template-columns: 1fr;
  }


}

.wf-setting-vital {
  display: inline-block;
  margin-right: 6px;
  padding: 2px 9px;
  border-radius: 999px;
  background: var(--wf-warning-surface);
  color: #f7c96d;
  font-size: 11.5px;
  font-weight: 500;
  vertical-align: baseline;
}

.wf-alert-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0 0 18px;
}

.wf-panel-alert {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-radius: var(--wf-radius-tile);
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline);
}

.wf-panel-alert.is-warning {
  background: var(--wf-warning-surface);
  border-color: color-mix(in srgb, #f5a623 45%, transparent);
}

.wf-panel-alert.is-error {
  background: var(--wf-danger-surface);
  border-color: color-mix(in srgb, #ea4335 45%, transparent);
}

.wf-panel-alert-copy strong {
  display: block;
  font-size: 14px;
  font-weight: 500;
  color: var(--wf-ink);
}

.wf-panel-alert-copy p {
  margin: 3px 0 0;
  font-size: 13px;
  color: var(--wf-muted);
}

.wf-panel-alert-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.wf-panel-alert-dismiss {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 999px;
  border: 0;
  background: transparent;
  color: var(--wf-muted);
  cursor: pointer;
}

.wf-panel-alert-dismiss:hover {
  background: var(--wf-surface-raised);
  color: var(--wf-ink);
}

.wf-ota-progress {
  height: 4px;
  margin: 0 22px 14px;
  border-radius: 999px;
  background: var(--wf-surface-raised);
  overflow: hidden;
}

.wf-ota-progress span {
  display: block;
  height: 100%;
  background: var(--wf-green);
  border-radius: 999px;
  transform-origin: left;
  transition: transform 180ms var(--wf-ease);
}

.wf-rewind-storage-card {
  margin-top: 14px;
  padding: 16px 18px;
  border-radius: var(--wf-radius-tile);
  background: var(--wf-surface);
  border: 1px solid var(--wf-line);
}

.wf-rewind-storage-heading {
  margin: 0;
  font-size: 14.5px;
  font-weight: 500;
  color: var(--wf-ink);
}

.wf-rewind-storage-summary {
  margin: 4px 0 10px;
  font-size: 13px;
  color: var(--wf-muted);
}

.wf-storage-meter {
  height: 6px;
  margin-bottom: 12px;
  border-radius: 999px;
  background: var(--wf-surface-raised);
  overflow: hidden;
}

.wf-storage-meter-fill {
  display: block;
  height: 100%;
  background: var(--wf-green);
  border-radius: 999px;
  transform-origin: left;
  transition: transform 180ms var(--wf-ease);
}
.wf-storage-meter-fill:dir(rtl), .wf-ota-progress span:dir(rtl) { transform-origin: right; }

@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
  :is(.wf-rail-icon, .wf-focus-rail-icon) { transition: transform 120ms var(--wf-ease); }
  :is(button, [role="button"]):not(:focus-visible):active :is(.wf-rail-icon, .wf-focus-rail-icon) {
    transform: scale(0.95);
    transition-duration: 75ms;
  }
}

.wf-storage-meter.is-warn .wf-storage-meter-fill {
  background: #f5a623;
}

.wf-rewind-backup-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
}

/* The content column can be narrow even in a wide host window. */
@container (max-width: 480px) {
  .wf-setting-row, .wf-health-heading, .wf-about-banner, .wf-release-row { padding-inline: 18px; }
  .wf-transfer .wf-setting-row, .wf-release-row, .wf-reset-section { align-items: flex-start; flex-direction: column; gap: 12px; }
  .wf-activity-toolbar, .wf-issue-row, .wf-event { padding-inline: 16px; }
  .wf-event { grid-template-columns: minmax(0, 1fr) auto; row-gap: 6px; }
  .wf-event-copy { grid-column: 1 / -1; grid-row: 2; }
  .wf-event-time { grid-column: 2; grid-row: 1; }
  .wf-backup-contents, .wf-runtime-facts { grid-template-columns: 1fr; gap: 3px; padding-inline: 18px; }
  .wf-backup-contents dt:not(:first-child), .wf-runtime-facts dt:not(:first-child) { margin-top: 9px; }
  .wf-project-links { grid-template-columns: 1fr; }
  .wf-project-link { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; gap: 4px 10px; padding: 8px 18px; }
  .wf-project-link + .wf-project-link { border-inline-start: 0; border-top: 1px solid var(--wf-line); }
  .wf-project-link dd { margin: 0; }
  .wf-settings-disclosure > summary { padding-inline: 18px; }
  .wf-about-banner { align-items: flex-start; }
  .wf-about-logo { width: 48px; height: 48px; }
  .wf-about-logo img { width: 38px; height: 38px; }
  .wf-about-step { gap: 10px; grid-template-columns: 24px minmax(0, 1fr); padding: 16px 18px; }
}
@container (max-width: 340px) {
  .wf-transfer .wf-setting-row { min-height: auto; }
  .wf-backup-view .wf-setting-row { align-items: flex-start; flex-direction: column; }
  .wf-about-banner { flex-direction: column; gap: 12px; }
  .wf-health-heading { gap: 10px; }
  .wf-health-title { font-size: 19px; }
}

@media (prefers-reduced-motion: reduce) {
  .wf-panel-host,
  .wf-panel-host *,
  .wf-panel-host *::before,
  .wf-panel-host *::after {
    animation: none !important;
    scroll-behavior: auto !important;
    transition-duration: 1ms !important;
  }
}
#whatsforge-panel-mount[data-motion="instant"] :is(.wf-view, .wf-plugin-card, .wf-nav-indicator, .wf-folder-icon, .wf-folder-icon svg),
#whatsforge-panel-mount[data-motion="instant"] .wf-folder-action::before,
#whatsforge-panel-mount[data-motion="instant"] .wf-slider::before {
  animation: none;
  transition-duration: 0s;
}
`;

let styleElement: HTMLStyleElement | undefined;

export function injectPanelStyles(): void {
    if (typeof document === "undefined") return;
    if (styleElement?.isConnected) return;
    const parent = document.head ?? document.documentElement;
    if (!parent) return;
    styleElement = document.createElement("style");
    styleElement.id = "whatsforge-panel-styles";
    styleElement.textContent = PANEL_CSS;
    parent.append(styleElement);
}

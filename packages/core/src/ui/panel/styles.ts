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
  animation: wf-panel-in var(--wf-t-slow) var(--wf-ease-drawer);
}

.wf-panel-host button,
.wf-panel-host input,
.wf-panel-host select,
.wf-panel-host textarea {
  font: inherit;
}

.wf-panel-host button {
  color: inherit;
}

.wf-panel-host :focus-visible {
  outline: 2px solid var(--wf-ink);
  outline-offset: 3px;
  box-shadow: 0 0 0 5px var(--wf-mint);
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

.wf-panel-host button {
  border: 0;
  cursor: pointer;
  transition:
    transform var(--wf-t-fast) var(--wf-ease),
    background-color var(--wf-t-fast) ease,
    border-color var(--wf-t-fast) ease,
    color var(--wf-t-fast) ease;
}

.wf-panel-host button:not(:disabled):active {
  transform: scale(0.97);
}

@keyframes wf-panel-in {
  from { opacity: 0; transform: translateX(18px); }
  to { opacity: 1; transform: translateX(0); }
}

@keyframes wf-view-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}

@keyframes wf-rise {
  from { opacity: 0; transform: translateY(7px); }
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
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-pill);
  outline: none;
}

.wf-search-input::placeholder {
  color: var(--wf-faint);
}

.wf-search-input:focus-visible {
  border-color: var(--wf-accent);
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
  background: var(--wf-surface-raised);
}

.wf-search-highlight {
  color: var(--wf-accent);
  font-weight: 700;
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

.wf-nav-item:hover {
  color: var(--wf-nav-ink);
  background: rgb(255 255 255 / 6%);
}

.wf-nav-item.active {
  color: var(--wf-nav-ink);
  background: var(--wf-nav-surface);
  border-color: var(--wf-nav-hairline);
}

.wf-nav-item.active::before {
  position: absolute;
  left: 9px;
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
  align-items: baseline;
  justify-content: space-between;
  min-width: 0;
  gap: 18px;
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
  gap: 7px;
  margin: 0 0 20px;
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
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
}

.wf-group-card > .wf-group-row + .wf-group-row {
  border-top: 1px solid var(--wf-hairline);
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

.wf-stats-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.wf-diagnostics-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  gap: 20px;
  padding: 18px 22px;
  background: var(--wf-surface-raised);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
}

.wf-diagnostics-summary-copy {
  min-width: 0;
}

.wf-eyebrow {
  display: block;
  color: var(--wf-faint);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  line-height: 16px;
  text-transform: uppercase;
}

.wf-diagnostics-summary-title {
  margin: 3px 0 0;
  color: var(--wf-ink);
  font-size: 16px;
  line-height: 22px;
}

.wf-diagnostics-summary-hint {
  margin: 2px 0 0;
  color: var(--wf-muted);
  font-size: 13px;
  line-height: 19px;
}

.wf-health-state {
  flex: 0 0 auto;
  min-height: 28px;
  padding: 3px 11px;
  color: var(--wf-accent);
  font-size: 12px;
  line-height: 20px;
  border: 1px solid var(--wf-accent);
  border-radius: var(--wf-radius-pill);
}

.wf-health-state.review {
  color: var(--wf-warning-ink);
  background: var(--wf-warning-surface);
  border-color: var(--wf-warning-ink);
}

.wf-metrics-table {
  overflow: hidden;
  margin-top: 12px;
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
}

.wf-metric-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  gap: 20px;
  padding: 16px 22px;
}

.wf-metric-row + .wf-metric-row {
  border-top: 1px solid var(--wf-hairline);
}

.wf-metric-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 3px;
}

.wf-metric-label {
  color: var(--wf-ink);
  font-size: 14px;
  line-height: 20px;
}

.wf-metric-hint {
  max-width: 62ch;
  color: var(--wf-muted);
  font-size: 12px;
  line-height: 17px;
}

.wf-metric-value {
  flex: 0 0 auto;
  max-width: 42%;
  overflow-wrap: anywhere;
  color: var(--wf-ink);
  font-size: 15px;
  font-variant-numeric: tabular-nums;
  line-height: 20px;
  text-align: right;
}

.wf-stat-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 104px;
  gap: 8px;
  padding: 22px;
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
}

.wf-stat-val {
  overflow-wrap: anywhere;
  color: var(--wf-ink);
  font-size: 30px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
  line-height: 34px;
}

.wf-stat-label {
  color: var(--wf-muted);
  font-size: 13px;
  line-height: 18px;
}

/* Diagnostics log --------------------------------------------------------- */
.wf-log-panel {
  overflow: hidden;
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
}

.wf-log-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 24px;
  border-bottom: 1px solid var(--wf-hairline);
}

.wf-log-title {
  color: var(--wf-ink);
  font-size: 15px;
  line-height: 20px;
}

.wf-log-hint,
.wf-log-count {
  margin: 3px 0 0;
  color: var(--wf-muted);
  font-size: 12px;
  line-height: 17px;
}

.wf-log-count {
  flex: 0 0 auto;
  margin: 0;
  font-variant-numeric: tabular-nums;
}

.wf-log-list {
  max-height: 292px;
  overflow-y: auto;
}

.wf-log-row {
  display: grid;
  grid-template-columns: 78px 58px 84px minmax(0, 1fr);
  align-items: center;
  min-width: 0;
  gap: 12px;
  padding: 12px 24px;
  border-bottom: 1px solid var(--wf-hairline);
}

.wf-log-row:last-child {
  border-bottom: 0;
}

.wf-log-time,
.wf-log-scope,
.wf-log-message {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wf-log-time,
.wf-log-scope {
  color: var(--wf-muted);
  font-size: 12px;
  line-height: 18px;
}

.wf-log-scope {
  color: var(--wf-ink);
  font-variant-numeric: tabular-nums;
}

.wf-log-level {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 22px;
  padding: 0 7px;
  color: var(--wf-muted);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 14px;
  text-transform: uppercase;
  border: 1px solid var(--wf-hairline-strong);
  border-radius: var(--wf-radius-pill);
}

.wf-log-row.wf-log-info .wf-log-level {
  color: var(--wf-accent);
  border-color: var(--wf-accent);
}

.wf-log-row.wf-log-warn .wf-log-level {
  color: var(--wf-warning-ink);
  background: var(--wf-warning-surface);
  border-color: var(--wf-warning-ink);
}

.wf-log-row.wf-log-error .wf-log-level {
  color: var(--wf-danger-ink);
  background: var(--wf-danger-surface);
  border-color: var(--wf-danger-ink);
}

.wf-log-message {
  color: var(--wf-ink);
  font-size: 13px;
  line-height: 18px;
}

.wf-hook-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  gap: 20px;
}

.wf-hook-copy {
  min-width: 0;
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
.wf-plugin-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.wf-plugin-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 22px;
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
  transition: border-color var(--wf-t-fast) ease, background-color var(--wf-t-fast) ease;
}

.wf-plugin-card:hover,
.wf-plugin-card.open {
  border-color: var(--wf-hairline-strong);
}

.wf-stagger > * {
  animation: wf-rise var(--wf-t-med) var(--wf-ease) backwards;
  animation-delay: calc(min(var(--i, 0), 8) * 28ms);
}

.wf-plugin-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  gap: 20px;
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
  flex: 0 0 36px;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  color: var(--wf-ink);
  font-size: 16px;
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
  border-color: var(--wf-hairline-strong);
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
  margin: 4px 0 0;
  color: var(--wf-muted);
  font-size: 14px;
  line-height: 20px;
}

.wf-plugin-problem {
  margin: 8px 0 0;
  color: var(--wf-danger-ink);
  font-size: 13px;
  line-height: 18px;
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
  border: 1px solid var(--wf-hairline-strong);
  border-radius: var(--wf-radius-pill);
}

.wf-risk-chip.caution {
  background: var(--wf-warning-surface);
}

.wf-risk-chip.risky {
  background: var(--wf-danger-surface);
}

.wf-risk-chip.safe {
  background: var(--wf-mint);
}

.wf-plugin-actions {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  align-self: center;
  gap: 8px;
}

.wf-plugin-expand {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  color: var(--wf-muted);
  background: transparent;
  border-radius: var(--wf-radius-full);
}

.wf-plugin-expand:hover {
  color: var(--wf-ink);
  background: var(--wf-canvas);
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

.wf-plugin-detail {
  display: flex;
  flex-direction: column;
  gap: 20px;
  margin-top: 24px;
  padding-top: 24px;
  border-top: 1px solid var(--wf-hairline);
}

.wf-plugin-caveat {
  margin: 0;
  padding: 16px 18px;
  color: var(--wf-ink);
  font-size: 14px;
  line-height: 21px;
  background: var(--wf-warning-surface);
  border: 1px solid rgb(122 91 0 / 20%);
  border-radius: var(--wf-radius-tile);
}

.wf-plugin-meta {
  overflow-wrap: anywhere;
  color: var(--wf-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 16px;
}

.wf-perm-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.wf-perm-title {
  color: var(--wf-ink);
  font-size: 15px;
  line-height: 20px;
}

.wf-perm-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding-left: 20px;
}

.wf-perm-list li {
  color: var(--wf-muted);
  font-size: 14px;
  line-height: 20px;
}

.wf-perm-list li::marker {
  color: var(--wf-ink);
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
  min-height: 68px;
  gap: 20px;
  padding: 14px 0;
  flex-wrap: wrap;
}

.wf-opt-row + .wf-opt-row {
  border-top: 1px solid var(--wf-hairline);
}

/* Dependent settings stay in the same schema-driven list, but the inset and
   rail make the parent/child relationship legible at a glance. */
.wf-opt-row--nested {
  min-height: 60px;
  margin-left: 20px;
  padding-left: 16px;
  border-left: 2px solid var(--wf-hairline-strong);
  background: color-mix(in srgb, var(--wf-surface) 72%, transparent);
  border-radius: 0 10px 10px 0;
}

.wf-opt-row--nested .wf-opt-label {
  font-size: 14px;
}

.wf-opt-row--nested .wf-opt-hint {
  font-size: 12px;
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
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  gap: 4px;
}

.wf-opt-label {
  color: var(--wf-ink);
  font-size: 15px;
  line-height: 20px;
  cursor: pointer;
}

.wf-opt-hint {
  color: var(--wf-muted);
  font-size: 13px;
  line-height: 19px;
}

.wf-opt-control {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  min-width: 0;
  margin-left: auto;
}

.wf-opt-select,
.wf-opt-input {
  min-height: 40px;
  padding: 0 14px;
  color: var(--wf-ink);
  font-size: 15px;
  line-height: 20px;
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline-strong);
  border-radius: var(--wf-radius-pill);
  outline: none;
  color-scheme: dark;
}

.wf-opt-select {
  min-width: 180px;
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
  font-variant-numeric: tabular-nums;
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

.wf-opt-select:focus-visible,
.wf-opt-input:focus-visible {
  border-color: var(--wf-ink);
}

.wf-opt-select:disabled,
.wf-opt-input:disabled {
  color: var(--wf-faint);
  background: var(--wf-canvas);
  border-color: var(--wf-hairline);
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
  gap: 16px;
}

.wf-opt-slider input[type="range"] {
  width: 210px;
  accent-color: var(--wf-accent);
  cursor: pointer;
}

.wf-opt-slider input[type="range"]:disabled {
  cursor: not-allowed;
  opacity: 0.42;
}

.wf-opt-value {
  min-width: 62px;
  color: var(--wf-muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  line-height: 18px;
  text-align: right;
}

/* Switches use ink/mint instead of the Download green. */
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

/* shadcn/ui switch/controls layer — maps to --wf-* tokens, no behavior change */
.wf-switch .wf-slider { background: var(--muted, var(--wf-theme-switch-off)); }
.wf-switch input:checked + .wf-slider { background: var(--primary, var(--wf-accent)); }
.wf-opt-input, .wf-opt-select { border-color: var(--input, var(--wf-hairline-strong)); }
.wf-opt-input:focus-visible, .wf-opt-select:focus-visible { outline-color: var(--ring, var(--wf-ink)); }

.wf-option-disabled-note {
  margin: 0;
  padding: 12px 14px;
  color: var(--wf-muted);
  font-size: 13px;
  line-height: 19px;
  background: var(--wf-canvas);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
}

.wf-slider {
  position: absolute;
  inset: 0;
  background: var(--wf-theme-switch-off);
  border: 1px solid var(--wf-hairline-strong);
  border-radius: var(--wf-radius-pill);
  pointer-events: none;
  transition: background-color var(--wf-t-med) ease;
}

.wf-slider::before {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 20px;
  height: 20px;
  content: "";
  background: var(--wf-surface);
  border: 1px solid var(--wf-ink);
  border-radius: var(--wf-radius-full);
  transition: transform var(--wf-t-med) var(--wf-ease);
}

.wf-switch input:checked + .wf-slider {
  background: var(--wf-ink);
  border-color: var(--wf-ink);
}

.wf-switch input:checked + .wf-slider::before {
  transform: translateX(20px);
  background: var(--wf-mint);
}

.wf-switch:active .wf-slider::before {
  transform: scale(1.08);
}

.wf-switch input:checked:active + .wf-slider::before {
  transform: translateX(20px) scale(1.08);
}

.wf-nav-footer .wf-slider {
  background: rgb(28 30 33 / 12%);
  border-color: var(--wf-nav-hairline-strong);
}

.wf-nav-footer .wf-switch input:checked + .wf-slider {
  background: var(--wf-nav-ink);
  border-color: var(--wf-nav-ink);
}

.wf-nav-footer .wf-switch input:checked + .wf-slider::before {
  background: var(--wf-nav-mint);
  border-color: var(--wf-nav-ink);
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

.wf-backup-export:hover,
.wf-backup-export:focus-visible {
  color: var(--wf-accent);
  background: var(--wf-mint);
  border-color: var(--wf-accent);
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

.wf-text-link:not(:disabled):hover svg {
  transform: translate(2px, -2px);
}

.wf-panel-host .wf-btn-danger {
  color: var(--wf-danger-ink);
  background: var(--wf-surface);
  border: 1px solid var(--wf-danger-ink);
  transition: background-color var(--wf-t-fast) ease, box-shadow var(--wf-t-fast) ease;
}

.wf-btn-danger:hover,
.wf-btn-danger:focus-visible {
  background: var(--wf-surface-raised);
  box-shadow: inset 0 0 0 1px var(--wf-danger-ink);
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
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
  outline: none;
  resize: vertical;
}

.wf-code-editor:focus-visible {
  border-color: var(--wf-ink);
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
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
  outline: none;
  tab-size: 2;
}

.wf-code-preview:focus-visible {
  border-color: var(--wf-ink);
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
  border: 1px solid var(--wf-hairline);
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
  height: 92px;
  overflow: hidden;
  border-radius: 20px;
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
  gap: 16px;
}

.wf-color-swatch {
  width: 36px;
  height: 36px;
  border: 2px solid var(--wf-surface);
  border-radius: var(--wf-radius-full);
  box-shadow: 0 0 0 1px var(--wf-hairline-strong);
}

.wf-color-swatch.active {
  box-shadow: 0 0 0 2px var(--wf-accent);
}

.wf-theme-folder-panel {
  margin-top: 22px;
  padding: 18px 20px;
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
}

.wf-theme-folder-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  gap: 18px;
}

.wf-theme-folder-copy {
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
  align-items: flex-start;
  min-width: 0;
  gap: 20px;
  padding: 28px;
  color: var(--wf-ink);
  background: var(--wf-surface);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-tile);
}

.wf-about-logo {
  display: flex;
  flex: 0 0 56px;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  color: var(--wf-ink);
  background: var(--wf-surface-raised);
  border: 1px solid var(--wf-hairline);
  border-radius: var(--wf-radius-full);
}

.wf-about-identity {
  min-width: 0;
}

.wf-about-banner-title {
  margin: 0;
  color: var(--wf-ink);
  font-size: 26px;
  font-weight: 400;
  line-height: 32px;
}

.wf-about-banner-sub {
  margin: 7px 0 0;
  color: var(--wf-muted);
  font-size: 15px;
  line-height: 22px;
}

.wf-about-meta-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
  margin-top: 22px;
  padding-top: 16px;
  border-top: 1px solid var(--wf-hairline);
}

.wf-about-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 3px;
}

.wf-about-meta-label {
  color: var(--wf-faint);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  line-height: 16px;
  text-transform: uppercase;
}

.wf-about-meta-value {
  overflow: hidden;
  color: var(--wf-ink);
  font-size: 13px;
  line-height: 19px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wf-about-link {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 5px;
  min-height: 24px;
  color: var(--wf-ink);
  font-size: 13px;
  line-height: 20px;
  text-decoration: underline;
  text-decoration-color: var(--wf-hairline-strong);
  text-underline-offset: 3px;
  transition: color var(--wf-t-med) ease, text-decoration-color var(--wf-t-med) ease;
}

.wf-about-link svg:last-child {
  flex-shrink: 0;
  opacity: 0;
  transform: translate(-3px, 3px);
  transition: opacity var(--wf-t-med) ease, transform var(--wf-t-med) var(--wf-ease);
}

.wf-about-link:hover,
.wf-about-link:focus-visible,
.wf-about-link:active {
  color: var(--wf-accent);
  text-decoration-color: currentColor;
}

.wf-about-link:hover svg:last-child,
.wf-about-link:focus-visible svg:last-child,
.wf-about-link:active svg:last-child {
  opacity: 1;
  transform: translate(0, 0);
}

.wf-about-update {
  margin-top: 12px;
}

.wf-update-banner {
  display: flex;
  flex-direction: column;
  gap: 16px;
  margin: 20px 22px 22px;
  padding: 20px 24px;
  background: var(--wf-mint);
  border: 1px solid var(--wf-ink);
  border-radius: var(--wf-radius-tile);
}

.wf-update-banner-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
  gap: 16px;
}

.wf-update-title {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--wf-ink);
  font-size: 15px;
  font-weight: 400;
  line-height: 22px;
}

.wf-update-notes {
  margin: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  color: var(--wf-muted);
  font-family: var(--wf-font);
  font-size: 13px;
  line-height: 20px;
}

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
  font-weight: 600;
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

  .wf-opt-row {
    align-items: flex-start;
    flex-direction: column;
    gap: 10px;
  }

  .wf-opt-control,
  .wf-opt-row--select .wf-opt-control {
    width: 100%;
    margin-left: 0;
  }

  .wf-opt-row:not(.wf-opt-row--string) .wf-opt-control {
    justify-content: flex-end;
  }

  .wf-opt-select {
    width: 100%;
  }

  .wf-log-row {
    grid-template-columns: 68px 54px minmax(0, 1fr);
  }

  .wf-log-scope {
    display: none;
  }

  .wf-stats-grid {
    grid-template-columns: 1fr;
  }

  .wf-metric-row {
    align-items: flex-start;
    gap: 12px;
  }

  .wf-metric-value {
    max-width: 38%;
  }

  .wf-about-meta-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .wf-update-banner-head {
    align-items: flex-start;
    flex-direction: column;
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

  .wf-about-banner {
    flex-direction: column;
    padding: 24px;
  }

  .wf-about-banner-title {
    font-size: 22px;
    line-height: 28px;
  }

  .wf-diagnostics-summary {
    align-items: flex-start;
    flex-direction: column;
  }

  .wf-metric-row {
    flex-direction: column;
  }

  .wf-metric-value {
    max-width: 100%;
    text-align: left;
  }

  .wf-about-meta-grid {
    gap: 14px 10px;
  }

  .wf-update-banner {
    margin-right: 16px;
    margin-left: 16px;
    padding: 18px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .wf-panel-host *,
  .wf-panel-host *::before,
  .wf-panel-host *::after {
    animation-duration: 1ms !important;
    animation-iteration-count: 1 !important;
    scroll-behavior: auto !important;
    transition-duration: 1ms !important;
  }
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

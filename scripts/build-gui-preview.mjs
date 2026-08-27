/**
 * Builds demo/gui-preview.html from the live source of truth.
 *
 * PANEL_CSS comes verbatim out of packages/core/src/ui/panel/styles.ts and the
 * logo paths come out of packages/core/src/ui/icons.ts, so the preview can never
 * drift from what actually ships. Run after any styling change:
 *
 *   node scripts/build-gui-preview.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
let buildId = "preview";
try {
    buildId = readFileSync(join(root, "packages/core/dist/build-id.txt"), "utf8").trim() || buildId;
} catch {
    // The preview can be generated before the first core build.
}

const cssSource = readFileSync(join(root, "packages/core/src/ui/panel/styles.ts"), "utf8");
const css = cssSource.match(/export const PANEL_CSS = `([\s\S]*?)`;/)?.[1];
if (!css) throw new Error("PANEL_CSS not found in styles.ts");

const iconsSource = readFileSync(join(root, "packages/core/src/ui/icons.ts"), "utf8");
const paths = {};
for (const [, key, d] of iconsSource.matchAll(/(gear|flameAndPhone|flame|phone):\s*`([^`]+)`/g)) {
    paths[key] ??= d;
}
for (const key of ["gear", "flameAndPhone"]) {
    if (!paths[key]) throw new Error(`Logo path "${key}" not found in icons.ts`);
}

/** Real plugin catalog, mirrored from packages/plugins (one folder per plugin). */
const PLUGINS = [
    [
        "Anti-revoke & edit history",
        "utility",
        "safe",
        true,
        "Keeps messages that were deleted or edited, with a private local history."
    ],
    [
        "Ghost mode & stealth",
        "privacy",
        "risky",
        true,
        "Controls typing, recording, read receipts, and other presence signals."
    ],
    [
        "Media downloader & vault",
        "media",
        "caution",
        true,
        "One-click downloads for media, statuses, and view-once items."
    ],
    [
        "Voice note playback speed+",
        "media",
        "safe",
        false,
        "Global speed control for voice notes with natural pitch."
    ],
    [
        "Compact chat density",
        "appearance",
        "safe",
        false,
        "Tighter chat list rows, smaller avatars, denser bubbles."
    ],
    ["Custom chat wallpapers", "appearance", "safe", false, "Per-chat wallpaper images with dim control."],
    [
        "Detailed timestamps",
        "utility",
        "safe",
        true,
        "Full dates, seconds, and hover timestamps on every message."
    ],
    [
        "Unlimited chat pins",
        "productivity",
        "caution",
        true,
        "Raises the three-pin ceiling for chats and channels."
    ],
    ["Hold my place", "productivity", "safe", false, "Keeps your scroll position while new messages arrive."],
    ["Focus mode", "productivity", "safe", false, "Mutes calls, popups, and chimes while you work."],
    [
        "Chat with unsaved number",
        "productivity",
        "safe",
        true,
        "Start a chat straight from a raw phone number."
    ],
    [
        "Quick group mentions bar",
        "productivity",
        "safe",
        false,
        "A member chip bar for @-mentioning people fast."
    ],
    ["Clean links", "privacy", "safe", true, "Strips tracking parameters from links you paste or open."],
    [
        "Bypass message restrictions",
        "privacy",
        "risky",
        false,
        "View-once expiry, copy blocks, and forwarding limits, lifted."
    ],
    [
        "IgnoreThem (Discord-style ignore)",
        "privacy",
        "safe",
        false,
        "Collapse messages from chosen members without blocking them."
    ],
    [
        "Message payload inspector",
        "developer",
        "safe",
        false,
        "Raw message JSON, pretty-printed, right in the chat."
    ],
    [
        "Custom notification sounds",
        "utility",
        "safe",
        false,
        "Per-chat notification chimes with volume control."
    ]
];

const CATEGORIES = [
    ["all", "All"],
    ["privacy", "Privacy"],
    ["appearance", "Appearance"],
    ["media", "Media"],
    ["productivity", "Productivity"],
    ["utility", "Utility"],
    ["developer", "Developer"]
];

const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

const pluginRow = ([name, category, risk, on, desc], i) => `
<div class="wf-plugin-card" data-cat="${category}" data-name="${esc(name.toLowerCase())}" style="--i:${i % 9}">
  <div class="wf-plugin-header">
    <div class="wf-plugin-identity">
      <span class="wf-plugin-avatar${on ? "" : " off"}" aria-hidden="true">${name.charAt(0)}</span>
      <div class="wf-plugin-body">
        <div class="wf-plugin-name-row">
          <span class="wf-plugin-name">${name}</span>
          ${risk !== "safe" ? `<span class="wf-risk-chip ${risk}">${risk === "caution" ? "Caution" : "Ban risk"}</span>` : ""}
        </div>
        <p class="wf-plugin-desc">${desc}</p>
      </div>
    </div>
    <div class="wf-plugin-actions">
      <label class="wf-switch"><input type="checkbox" aria-label="${on ? "Disable" : "Enable"} ${esc(name)}" ${on ? "checked" : ""}><span class="wf-slider"></span></label>
      ${
          ["Anti-revoke & edit history", "Ghost mode & stealth"].includes(name)
              ? `
      <button class="wf-plugin-expand" aria-expanded="${name === "Anti-revoke & edit history" ? "true" : "false"}" aria-controls="wf-preview-detail-${i}" aria-label="${name === "Anti-revoke & edit history" ? "Hide" : "Show"} ${esc(name)} details" onclick="toggleDetail(this)" title="${name === "Anti-revoke & edit history" ? "Hide" : "Show"} details">${CHEVRON}</button>`
              : ""
}
    </div>
  </div>
  ${
      name === "Anti-revoke & edit history"
          ? `
  <div class="wf-detail-clip open" id="wf-preview-detail-${i}"><div class="wf-detail-inner"><div class="wf-plugin-detail">
    <p class="wf-plugin-caveat">Deleted-message history lives only in this browser profile. Clearing it here clears it everywhere.</p>
    <div class="wf-opt-list">
      <div class="wf-opt-row wf-opt-row--boolean">
        <div class="wf-opt-text"><label class="wf-opt-label">Auto-reveal deleted text</label><span class="wf-opt-hint">Shows the original text in place of the tombstone.</span></div>
        <div class="wf-opt-control"><label class="wf-switch"><input type="checkbox" checked><span class="wf-slider"></span></label></div>
      </div>
      <div class="wf-opt-row">
        <div class="wf-opt-text"><label class="wf-opt-label">Keep history for</label></div>
        <div class="wf-opt-control"><select class="wf-opt-select"><option>30 days</option><option>90 days</option><option>Forever</option></select></div>
      </div>
      <div class="wf-opt-row">
        <div class="wf-opt-text"><label class="wf-opt-label">Rewind badge size</label></div>
        <div class="wf-opt-control"><div class="wf-opt-slider"><input type="range" min="10" max="18" value="14"><span class="wf-opt-value">14px</span></div></div>
      </div>
    </div>
    <div class="wf-perm-block"><span class="wf-perm-title">This plugin can</span>
      <ul class="wf-perm-list"><li>Read incoming message events</li><li>Store message copies locally</li></ul>
    </div>
    <div class="wf-plugin-meta">v1.4.0 · whatsforge</div>
  </div></div></div>`
          : name === "Ghost mode & stealth"
            ? `
  <div class="wf-detail-clip" id="wf-preview-detail-${i}"><div class="wf-detail-inner"><div class="wf-plugin-detail">
    <p class="wf-plugin-caveat">Presence controls affect only this browser profile and can be changed at any time.</p>
    <div class="wf-opt-list">
      <div class="wf-opt-row wf-opt-row--boolean">
        <div class="wf-opt-text"><label class="wf-opt-label">Hide typing indicator</label><span class="wf-opt-hint">Keep your activity private while composing.</span></div>
        <div class="wf-opt-control"><label class="wf-switch"><input type="checkbox" aria-label="Hide typing indicator"><span class="wf-slider"></span></label></div>
      </div>
      <div class="wf-opt-row wf-opt-row--boolean">
        <div class="wf-opt-text"><label class="wf-opt-label">Hide read receipts</label><span class="wf-opt-hint">Suppress read acknowledgements for selected chats.</span></div>
        <div class="wf-opt-control"><label class="wf-switch"><input type="checkbox" aria-label="Hide read receipts" checked><span class="wf-slider"></span></label></div>
      </div>
    </div>
    <div class="wf-perm-block"><span class="wf-perm-title">This plugin can</span>
      <ul class="wf-perm-list"><li>Adjust presence signals</li><li>Store privacy preferences locally</li></ul>
    </div>
    <div class="wf-plugin-meta">v1.1.0 · whatsforge</div>
  </div></div></div>`
            : ""
}
</div>`;

const CHEVRON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`;
const ICONS = {
    plugins: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19.5 12.572l-7.5 7.428l-7.5 -7.428m0 0a5 5 0 1 1 7.5 -6.572a5 5 0 1 1 7.5 6.572"/></svg>`,
    themes: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 9 9c0 2.5-1.5 4.5-3.5 4.5h-1a2 2 0 0 0-2 2c0 1 .5 1.5.5 2.5a9 9 0 0 1-3-18z"/></svg>`,
    general: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
    backup: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
    dev: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`,
    about: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
    search: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>`,
    close: `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
    check: `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`
};

const logoSvg = (size, cls = "") =>
    `<svg class="${cls}" viewBox="0 0 500 500" width="${size}" height="${size}" fill="currentColor" aria-hidden="true"><path d="${paths.gear}"/><path fill-rule="evenodd" d="${paths.flameAndPhone}"/></svg>`;

const html = `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>WhatsForge UI Preview</title>
<style>
/* ==== Demo harness chrome (not part of the panel) ======================== */
:root {
  --wa-bg: #0b141a;
  --demo-bar: #111b21;
}
html[data-theme="light"] { --wa-bg: #d1d7db; --demo-bar: #f0f2f5; }
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI Variable", "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: var(--wa-bg); height: 100vh; display: flex; flex-direction: column; overflow: hidden; }

.demo-bar {
  display: flex; align-items: center; justify-content: space-between;
  padding: 9px 16px; background: var(--demo-bar);
  border-bottom: 1px solid rgba(134,150,160,.25);
  color: #8696a0; font-size: 12.5px; z-index: 50;
}
.demo-bar strong { color: #e9edef; font-weight: 600; letter-spacing: -0.01em; }
.demo-actions { display: flex; gap: 8px; align-items: center; }
.demo-btn {
  background: transparent; border: 1px solid rgba(134,150,160,.35); color: #8696a0;
  padding: 5px 13px; border-radius: 999px; cursor: pointer; font-size: 12px; font-weight: 550;
}
.demo-btn:hover { color: #e9edef; border-color: rgba(134,150,160,.6); }

/* Fake WhatsApp window */
.wa-window { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.wa-titlebar {
  height: 34px; display: flex; align-items: center; justify-content: space-between;
  padding: 0 12px; background: #202c33; color: #8696a0; font-size: 12px;
  user-select: none; flex-shrink: 0;
}
html[data-theme="light"] .wa-titlebar { background: #f0f2f5; }
.wa-controls { display: flex; gap: 8px; opacity: .7; }
.wa-controls i { width: 11px; height: 11px; border-radius: 50%; background: #8696a0; display: block; }
.wa-body { flex: 1; display: flex; min-height: 0; position: relative; }

.wa-rail {
  width: 64px; background: #202c33; border-right: 1px solid #222e35;
  display: flex; flex-direction: column; align-items: center; padding: 14px 0; gap: 6px; flex-shrink: 0;
}
html[data-theme="light"] .wa-rail { background: #f0f2f5; border-color: #e9edef; }
.wa-rail-item {
  width: 42px; height: 42px; border-radius: 12px; display: flex; align-items: center; justify-content: center;
  color: #8696a0; margin-bottom: 4px; position: relative;
}
.wa-rail-item:hover { background: rgba(233,237,239,.08); }
.wa-rail-item.on { background: rgba(233,237,239,.14); color: #e9edef; }
html[data-theme="light"] .wa-rail-item.on { background: rgba(17,27,33,.12); color: #111b21; }
.wa-rail-spacer { flex: 1; }
.wa-chat-filler {
  flex: 1; min-width: 0; display: flex; align-items: center; justify-content: center;
  color: #667781; font-size: 13px; background: #111b21;
}
html[data-theme="light"] .wa-chat-filler { background: #ffffff; }
body.panel-open .wa-chat-filler { display: none; }

/* ==== The panel itself — PANEL_CSS below is generated from source ======== */
${css}

/* Panel host needs concrete positioning inside this demo page. */
#whatsforge-panel-mount {
  position: relative !important;
  inset: auto !important;
  left: auto !important;
  flex: 1;
}

/* ==== View switching ====================================================== */
.wf-view[data-view] { display: none; }
.wf-view.active { display: flex; }
.wf-content-pane { padding: 24px clamp(16px, 4vw, 36px) 48px; }
</style>
</head>
<body class="panel-open">

<div class="demo-bar">
  <span><strong>WhatsForge</strong>&nbsp;· GUI redesign preview · generated from live source</span>
  <div class="demo-actions">
    <button class="demo-btn" id="theme-toggle">Switch to light</button>
    <button class="demo-btn" id="panel-toggle">Close panel</button>
  </div>
</div>

<div class="wa-window">
  <div class="wa-titlebar"><span>WhatsApp</span><span class="wa-controls"><i></i><i></i><i></i></span></div>
  <div class="wa-body">

    <nav class="wa-rail">
      <div class="wa-rail-item" title="Chats"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg></div>
      <div class="wa-rail-item" title="Calls"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg></div>
      <div class="wa-rail-item" title="Status"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/></svg></div>
      <div class="wa-rail-spacer"></div>
      <div class="wa-rail-item on" id="rail-forge" title="WhatsForge" style="color:#00a884">${logoSvg(26)}</div>
      <div class="wa-rail-item" title="Settings"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg></div>
    </nav>

    <div class="wa-chat-filler">Your chats would be behind the panel.</div>

    <div id="whatsforge-panel-mount">
      <div class="wf-panel-host" data-testid="whatsforge-panel">

        <aside class="wf-nav-pane">
          <div class="wf-nav-header">
            <div class="wf-brand-container">
              <span class="wf-brand-mark">${logoSvg(20)}</span>
              <div>
                <span class="wf-brand-title">WhatsForge</span>
                <span class="wf-version-pill">v${version}</span>
              </div>
            </div>
            <button class="wf-close-btn" type="button" title="Close WhatsForge (Esc)" aria-label="Close WhatsForge" onclick="setPanel(false)">${ICONS.close}</button>
          </div>

          <div class="wf-nav-search">
            <div class="wf-search-box">
              ${ICONS.search.replace("<svg ", '<svg class="wf-search-icon" ')}
              <input type="text" class="wf-search-input" placeholder="Search plugins" aria-label="Search plugins" id="search" oninput="filterPlugins()">
            </div>
          </div>

          <div class="wf-categories-list" id="tabs">
            ${[
                ["plugins", "Plugins", ICONS.plugins],
                ["themes", "Appearance", ICONS.themes],
                ["general", "General", ICONS.general],
                ["backup", "Backup & restore", ICONS.backup],
                ["dev", "Diagnostics", ICONS.dev],
                ["about", "About", ICONS.about]
            ]
                .map(
                    ([id, label, icon]) => `
              <button class="wf-nav-item${id === "plugins" ? " active" : ""}" data-tab="${id}" onclick="showTab('${id}')">
                <div class="wf-nav-item-left">${icon}<span>${label}</span></div>
                ${id === "plugins" ? `<span class="wf-nav-count">${PLUGINS.length}</span>` : ""}
              </button>`
                )
                .join("")}
          </div>

          <div class="wf-nav-footer">
            <div class="wf-nav-footer-text">
              <span class="wf-status-dot" id="status-dot" aria-hidden="true"></span>
              <div><span class="title">WhatsForge</span><span class="sub" id="status-sub">Running</span></div>
            </div>
            <label class="wf-switch" title="Turn every plugin on or off at once">
              <input type="checkbox" aria-label="Enable all WhatsForge plugins" checked onchange="masterToggle(this.checked)"><span class="wf-slider"></span>
            </label>
          </div>
        </aside>

        <section class="wf-content-pane">

          <!-- Plugins -->
          <div class="wf-view active" data-view="plugins">
            <div class="wf-content-header"><div><h2>Plugins</h2><p id="plugin-count">${PLUGINS.filter(p => p[3]).length} of ${PLUGINS.length} enabled</p></div></div>
            <div class="wf-filter-bar" id="chips">
              ${CATEGORIES.map(
                  ([id, label], i) =>
                      `<button class="wf-filter-chip${i === 0 ? " active" : ""}" data-cat="${id}" onclick="pickCategory(this)">${label}</button>`
              ).join("")}
            </div>
            <div class="wf-plugin-list wf-stagger" id="plugin-list">
              ${PLUGINS.map(pluginRow).join("")}
            </div>
            <div class="wf-empty-state" id="empty-state" style="display:none">
              <span class="wf-empty-state-icon">${ICONS.search}</span>
              <span class="wf-empty-state-title">No matches</span>
              <span class="wf-empty-state-hint">Try a shorter search, or clear the category filter.</span>
            </div>
          </div>

          <!-- Appearance -->
          <div class="wf-view" data-view="themes">
            <div class="wf-content-header"><div><h2>Appearance</h2><p>Colours and spacing inside WhatsApp.</p></div></div>
            <h3 class="wf-section-title">Theme</h3>
            <div class="wf-theme-grid wf-stagger" id="theme-grid"></div>
            <h3 class="wf-section-title">Accent</h3>
            <div class="wf-color-swatches" id="swatches"></div>
            <h3 class="wf-section-title">Bubble corners</h3>
            <div class="wf-opt-slider"><input type="range" aria-label="Bubble corner radius" min="0" max="24" value="8" oninput="this.nextElementSibling.textContent = this.value + 'px'"><span class="wf-opt-value">8px</span></div>
            <h3 class="wf-section-title">Your own CSS</h3>
            <textarea class="wf-code-editor" aria-label="Custom CSS" rows="6" spellcheck="false" placeholder=".message-out { opacity: .92 }"></textarea>
          </div>

          <!-- General -->
          <div class="wf-view" data-view="general">
            <div class="wf-content-header"><div><h2>General</h2><p>Platform behaviour, privacy guards, and navigation.</p></div></div>
            <h3 class="wf-section-title">Platform</h3>
            <div class="wf-group-card wf-stagger">
              <div class="wf-group-row wf-opt-row">
                <div class="wf-opt-text"><span class="wf-plugin-name">Enable WhatsForge</span><p class="wf-plugin-desc">Master toggle for all hooks and features. Turn off to run 100% vanilla WhatsApp.</p></div>
                <label class="wf-switch"><input type="checkbox" checked onchange="masterToggle(this.checked)"><span class="wf-slider"></span></label>
              </div>
              <div class="wf-group-row wf-opt-row">
                <div class="wf-opt-text"><span class="wf-plugin-name">Telemetry blocker</span><p class="wf-plugin-desc">Suppresses Meta BinaryTransparency and ErrorGuard telemetry pings.</p></div>
                <label class="wf-switch"><input type="checkbox" checked><span class="wf-slider"></span></label>
              </div>
              <div class="wf-group-row wf-opt-row">
                <div class="wf-opt-text"><span class="wf-plugin-name">Developer mode</span><p class="wf-plugin-desc">Exposes __whatsforge in the console and enables module registry inspection.</p></div>
                <label class="wf-switch"><input type="checkbox"><span class="wf-slider"></span></label>
              </div>
            </div>
            <h3 class="wf-section-title">Danger zone</h3>
            <div class="wf-group-card danger">
              <div class="wf-group-row wf-opt-row">
                <div class="wf-opt-text"><span class="wf-plugin-name" style="color:var(--wf-danger)">Factory reset</span><p class="wf-plugin-desc">Reverts WhatsForge to its out-of-the-box defaults.</p></div>
                <button class="wf-btn-danger">Reset</button>
              </div>
            </div>
          </div>

          <!-- Backup -->
          <div class="wf-view" data-view="backup">
            <div class="wf-content-header"><div><h2>Backup &amp; restore</h2><p>Move your setup between machines as one JSON file.</p></div></div>
            <div class="wf-group-card wf-stagger">
              <div class="wf-group-row wf-opt-row">
                <div class="wf-opt-text"><span class="wf-plugin-name">Export</span><p class="wf-plugin-desc">Downloads every enabled plugin, theme preference, and custom CSS as one file.</p></div>
                <button class="wf-btn-primary">Export JSON</button>
              </div>
              <div class="wf-group-row wf-opt-row">
                <div class="wf-opt-text"><span class="wf-plugin-name">Import</span><p class="wf-plugin-desc">Loads a previously exported whatsforge-config file and applies it instantly.</p></div>
                <button class="wf-btn-secondary">Choose file</button>
              </div>
            </div>
            <h3 class="wf-section-title">Configuration preview</h3>
            <textarea class="wf-code-editor" rows="9" readonly>{ "general": { "enabled": true }, "plugins": { "anti-revoke": { "on": true } } }</textarea>
          </div>

          <!-- Diagnostics -->
          <div class="wf-view" data-view="dev">
            <div class="wf-content-header"><div><h2>Diagnostics</h2><p>Module registry, active hooks, and runtime health.</p></div></div>
            <h3 class="wf-section-title">Runtime</h3>
            <div class="wf-stats-grid">
              <div class="wf-stat-card"><span class="wf-stat-val">1,284</span><span class="wf-stat-label">Modules defined</span></div>
              <div class="wf-stat-card"><span class="wf-stat-val">6</span><span class="wf-stat-label">Active hooks</span></div>
              <div class="wf-stat-card"><span class="wf-stat-val" style="color:var(--wf-accent)">${buildId}</span><span class="wf-stat-label">Build hash</span></div>
            </div>
            <h3 class="wf-section-title">Active hooks</h3>
            <div class="wf-plugin-list wf-stagger">
              <div class="wf-plugin-card" style="--i:0"><div style="display:flex;justify-content:space-between;align-items:center"><div><span class="wf-plugin-name">ui.rail → WDSMenuBarItem.react</span><p class="wf-plugin-meta" style="margin-top:2px">Owner: core · Target: WDSMenuBarItem</p></div><span class="wf-risk-chip safe">Active</span></div></div>
              <div class="wf-plugin-card" style="--i:1"><div style="display:flex;justify-content:space-between;align-items:center"><div><span class="wf-plugin-name">msg.handle → Chat.handleIncomingMessage</span><p class="wf-plugin-meta" style="margin-top:2px">Owner: anti-revoke · Target: handleIncomingMessage</p></div><span class="wf-risk-chip safe">Active</span></div></div>
            </div>
          </div>

          <!-- About -->
          <div class="wf-view" data-view="about">
            <div class="wf-content-header"><div><h2>About</h2><p>A native plugin platform for official WhatsApp Desktop on Windows.</p></div></div>
            <div class="wf-about-banner">
              <span class="wf-about-logo">${logoSvg(44)}</span>
              <div>
                <h3 class="wf-about-banner-title">WhatsForge for WhatsApp Desktop</h3>
                <p class="wf-about-banner-sub">Version ${version} (${buildId})</p>
                <p class="wf-about-banner-meta">https://github.com/whatsforge/whatsforge · MIT license</p>
              </div>
            </div>
            <div class="wf-group-card">
              <div class="wf-group-row" style="display:flex;flex-direction:column;gap:12px">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
                  <div><span class="wf-plugin-name">Updates</span><p class="wf-plugin-desc">Up to date, as of today.</p></div>
                  <a href="#" class="wf-btn-secondary" onclick="return false">Releases</a>
                </div>
              </div>
            </div>
            <h3 class="wf-section-title">How it works</h3>
            <div class="wf-stats-grid wf-stagger">
              <div class="wf-stat-card" style="--i:0"><h4 style="font-size:13.5px;margin:0;font-weight:600">Stealth &amp; privacy</h4><p style="font-size:12px;color:var(--wf-text-secondary);margin:0;line-height:1.55">Injected at runtime over CDP. No WindowsApps binary or WhatsApp Web file is ever modified.</p></div>
              <div class="wf-stat-card" style="--i:1"><h4 style="font-size:13.5px;margin:0;font-weight:600">Theme parity</h4><p style="font-size:12px;color:var(--wf-text-secondary);margin:0;line-height:1.55">Every colour resolves through WhatsApp's own custom properties, so the panel never drifts from the host theme.</p></div>
            </div>
          </div>

        </section>
      </div>
    </div>

  </div>
</div>

<script>
const THEME_PRESETS = [
  ["default-dark", "WhatsApp dark", "#111b21", "#202c33", "#202c33", "#005c4b"],
  ["oled-black", "True black", "#000000", "#0a0a0a", "#141414", "#00a884"],
  ["catppuccin-mocha", "Catppuccin Mocha", "#1e1e2e", "#181825", "#313244", "#40603f"],
  ["dracula", "Dracula", "#282a36", "#21222c", "#44475a", "#4c3a6d"]
];
const ACCENTS = [["WhatsApp green","#00a884"],["Teal","#00b8d4"],["Blue","#5865f2"],["Amber","#f59f00"],["Pink","#e91e63"],["Purple","#9c27b0"]];

const grid = document.getElementById("theme-grid");
let selectedTheme = 0;
const renderThemes = () => {
    grid.innerHTML = THEME_PRESETS.map(([id, name, bg, rail, inc, out], i) => \`
  <button class="wf-theme-card\${i === selectedTheme ? " selected" : ""}" style="--i:\${i}">
    \${i === selectedTheme ? \`<span class="wf-theme-check">${ICONS.check}</span>\` : ""}
    <div class="wf-theme-preview" style="background:\${bg}">
      <div class="wf-theme-preview-rail" style="background:\${rail}"></div>
      <div class="wf-theme-preview-list"></div>
      <div class="wf-theme-preview-thread">
        <div class="wf-theme-preview-bubble in" style="background:\${inc}"></div>
        <div class="wf-theme-preview-bubble out" style="background:\${out}"></div>
      </div>
    </div>
    <span class="wf-theme-name">\${name}</span>
  </button>\`).join("");
};
renderThemes();
grid.addEventListener("click", e => {
  const card = e.target.closest(".wf-theme-card"); if (!card) return;
  selectedTheme = [...grid.children].indexOf(card);
  renderThemes();
});

document.getElementById("swatches").innerHTML = ACCENTS.map(([label, value], i) =>
  \`<button class="wf-color-swatch\${i === 0 ? " active" : ""}" style="background:\${value}" title="\${label}"></button>\`
).join("");
document.getElementById("swatches").addEventListener("click", e => {
  const sw = e.target.closest(".wf-color-swatch"); if (!sw) return;
  document.querySelectorAll(".wf-color-swatch").forEach(s => s.classList.remove("active"));
  sw.classList.add("active");
  document.documentElement.style.setProperty("--primary", getComputedStyle(sw).backgroundColor);
});

function showTab(id) {
  document.querySelectorAll("[data-tab]").forEach(t => t.classList.toggle("active", t.dataset.tab === id));
  document.querySelectorAll(".wf-view").forEach(v => {
    const on = v.dataset.view === id;
    v.classList.toggle("active", on);
    if (on) { v.style.animation = "none"; void v.offsetWidth; v.style.animation = ""; }
  });
  document.querySelector(".wf-nav-search").style.display = id === "plugins" ? "" : "none";
}
function pickCategory(chip) {
  document.querySelectorAll(".wf-filter-chip").forEach(c => c.classList.remove("active"));
  chip.classList.add("active");
  filterPlugins();
}
function filterPlugins() {
  const q = document.getElementById("search").value.trim().toLowerCase();
  const cat = document.querySelector(".wf-filter-chip.active").dataset.cat;
  let shown = 0;
  document.querySelectorAll("#plugin-list .wf-plugin-card").forEach(card => {
    const ok = (cat === "all" || card.dataset.cat === cat) && card.dataset.name.includes(q);
    card.style.display = ok ? "" : "none";
    if (ok) shown++;
  });
  document.getElementById("empty-state").style.display = shown ? "none" : "";
  document.getElementById("plugin-count").textContent = shown + " of " + ${PLUGINS.length} + " shown";
}
function toggleDetail(btn) {
  const card = btn.closest(".wf-plugin-card");
  const clip = card.querySelector(".wf-detail-clip");
  if (!clip) return;
  const open = btn.getAttribute("aria-expanded") === "true";
  btn.setAttribute("aria-expanded", String(!open));
  const name = card.querySelector(".wf-plugin-name")?.textContent || "plugin";
  btn.setAttribute("aria-label", (open ? "Show " : "Hide ") + name + " details");
  btn.title = (open ? "Show" : "Hide") + " details";
  clip.classList.toggle("open", !open);
}
function masterToggle(on) {
  document.getElementById("status-dot").classList.toggle("paused", !on);
  document.getElementById("status-sub").textContent = on ? "Running" : "Paused";
}
function setPanel(open) {
  document.body.classList.toggle("panel-open", open);
  const mount = document.getElementById("whatsforge-panel-mount");
  mount.style.display = open ? "" : "none";
  document.getElementById("panel-toggle").textContent = open ? "Close panel" : "Open panel";
  if (open) showTab(document.querySelector("[data-tab].active").dataset.tab);
}
document.getElementById("panel-toggle").onclick = () => setPanel(document.getElementById("whatsforge-panel-mount").style.display === "none");
document.getElementById("rail-forge").onclick = () => setPanel(true);

const toggleBtn = document.getElementById("theme-toggle");
toggleBtn.onclick = () => {
  const el = document.documentElement;
  const next = el.dataset.theme === "dark" ? "light" : "dark";
  el.dataset.theme = next;
  toggleBtn.textContent = next === "dark" ? "Switch to light" : "Switch to dark";
};
window.addEventListener("keydown", e => { if (e.key === "Escape") setPanel(false); });

// WhatsApp dark/light token sets for the panel's fallbacks to resolve against.
function applyWaTokens() {
  const dark = document.documentElement.dataset.theme === "dark";
  const t = dark
    ? { "--background-default": "#111b21", "--background-default-hover": "#182229", "--input-background": "#202c33",
        "--border-subtle": "#222e35", "--border-strong": "#2a3942",
        "--text-primary": "#e9edef", "--text-secondary": "#8696a0", "--text-muted": "#667781", "--primary": "#00a884" }
    : { "--background-default": "#ffffff", "--background-default-hover": "#f7f8fa", "--input-background": "#f0f2f5",
        "--border-subtle": "#e9edef", "--border-strong": "#d1d7db",
        "--text-primary": "#111b21", "--text-secondary": "#667781", "--text-muted": "#8696a0", "--primary": "#008069" };
  for (const [k, v] of Object.entries(t)) document.documentElement.style.setProperty(k, v);
}
applyWaTokens();
const themeToggleOld = toggleBtn.onclick;
toggleBtn.onclick = () => { themeToggleOld(); applyWaTokens(); };
showTab("plugins");
</script>
</body>
</html>
`;

writeFileSync(join(root, "demo/gui-preview.html"), html.replace(/[ \t]+$/gm, ""));
console.log("demo/gui-preview.html written");

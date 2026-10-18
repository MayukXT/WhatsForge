# WhatsForge — real panel design system

This document is the visual source of truth for the injected WhatsForge panel.
It applies to the real panel mounted inside WhatsApp Desktop. It does not apply
to `demo/gui-preview.html` or `demo/button-demo.html`; those are independent
preview artifacts and must not be changed as part of panel work.

## Plugin surfaces — approved repair contract (2026-10-08)

Plugin controls live in WhatsApp Desktop's existing action slots. A download action requires an identified viewer and current media; reactions are never Status viewers. Contact editors carry the drawer's represented contact, even while a different group is active.

Ghost uses the native unread badge's measured rectangle in both normal and archived lists. A green count means messages not yet read locally; amber `#f4c34e` with dark `#302400` text means locally read messages whose receipts remain held. New green counts take precedence: 20 amber + 3 arrivals shows 3 green, then 23 amber after reading. Labels explain the state without relying only on color. This second semantic color is intentional and independent of the selected action accent.

On row hover or keyboard focus, the double-tick action occupies that same badge slot. The native mute and chat-menu controls keep their own positions. The tick has a fixed 18px drawing, no dropdown affordance, and an accessible receipt-action label. Placement converts scaled viewport coordinates back to CSS coordinates. Disabling the plugin restores owned styles and removes controls.

Local reading pauses when the conversation is hidden or covered by the WhatsForge settings panel or a dialog. A group pinned-message strip also has a dialog role, but sits above the messages and must not pause reading. Check actual overlap with the message viewport. Returning to the conversation starts a fresh visible dwell before messages can become amber.

The confirmed reading rule (2026-10-09) is **read through the current position**: reaching a message counts earlier messages locally, including skipped or unloaded older history when the latest history boundary is known. Scrolling backward does not make already-read messages new again. The row timestamp uses the same green/amber state as its counter. This replaces the earlier requirement to count each individually viewed bubble.

IgnoreThem belongs beside Voice/Video/Search in a contact's action tile group and in the relevant message or individual chat menu. Header Close/Edit buttons, profile tabs and group-level actions are separate surfaces. Controls use native buttons, retain keyboard focus visibility, and recheck the represented person before applying a change.

The contact Ignore/Unignore action copies its neighbouring tile's presentational structure, sizing, label typography and theme classes. Both states use the same neutral surface as the native actions. Copy no identifiers, event handlers or native action properties. Menu contributions belong inside the vertical menu's scrolling item list, within its existing background. Preserve the list's initial height when adding rows; extra actions remain reachable by scroll and keyboard. The outer menu must not grow into the separately anchored reaction strip. Horizontal reaction menus receive no plugin rows; a second detached Ignore popup is never shown. Outside-click cleanup waits until click dispatch so the pointer target cannot move between press and release.

Ignored placeholders occupy the native message content container. Keep the avatar gutter, virtualized row and unread/date separators intact; stop grouping at a divider. One Show/Hide strip stays above the entire run in both states, with the revealed messages together below it. Recheck its position when native content rerenders. Show/Hide remains a real keyboard-accessible button. Rewind recognises the message model's deleted state, not only old icon markup; an unavailable local capture has an explicit empty state rather than a missing entry point. Deleted-message history resolves the preserved original key before deciding that a capture is missing.

Rewind uses a labeled history-icon button in a trailing action row inside the message's painted bubble. It never joins the timestamp or receipt metadata. Its row stays in normal flow, after the content and metadata, so narrow bubbles and adjacent media cannot overlap it. This control alone has the user's requested mint/green gradient and soft glow, with smooth hover/focus feedback and no idle animation. Reduced motion removes movement; the label, focus ring and open state remain visible. This is a scoped exception to the panel's flat-surface rule. Deleted and edited messages use the same recognizable Rewind action.

Plugin dialogs share a flat host-token surface, 25px corners, pill controls, a 2px focus outline, Escape, focus containment and restoration. They fit the viewport with internal scrolling. Inputs and preview/save failures remain visible. Sound uploads show file/duration limits, preview/stop, per-chat/default assignment, and device-only storage. Compact row height only changes after the native virtualizer receives the same height; CSS alone must not change row geometry.

Validation uses isolated synthetic fixtures before a separately approved test in the actual Desktop client. Fixture screenshots demonstrate layout, not successful native notifications or server receipts.

The attached `whatsapp.design.md` is the reference system. WhatsForge borrows
its restraint, regular-weight WhatsApp Sans hierarchy, pill chrome, generous
tiles, flat elevation, and one default voltage-green primary action. The real
panel uses a dark WhatsForge content surface with a slightly lifted dark
navigation sidebar. Appearance can recolour the WhatsApp client through stable
semantic tokens while leaving the host rail geometry and interaction intact. This
is a product settings surface, so the
marketing composition becomes a calm utility layout: every control has room to
breathe and every view has one clear axis.

## Product intent

The panel should feel like a considered WhatsForge surface, not a light demo or a
dark developer overlay. A person should be able to open it, understand what is
active, change a setting, and leave without deciphering a custom design language.

The product features remain unchanged:

- six navigation views: Plugins, Appearance, General, Backup & restore,
  Diagnostics, and About;
- plugin search, category filtering, enable/disable switches, expandable detail,
  permissions, caveats, and schema-driven options;
- host-wide theme presets, accent selection, bubble-radius control, a CSS themes
  folder, and custom CSS;
- general runtime controls and factory reset;
- JSON backup export/import;
- runtime diagnostics and release information.

The visual redesign must not change WhatsApp's shipped files, the injection
transport, plugin behavior, settings persistence, or the installer UI.

## Visual principles

1. **Host before ornament.** WhatsApp's outer rail geometry and interaction remain
   host-owned, while Appearance may recolour the whole client through a small
   semantic token map. The in-panel navigation remains a distinct dark charcoal
   step above the WhatsForge content surface.
2. **Size creates emphasis.** Use WhatsApp Sans Var or the system fallback at
   regular weight. Do not reach for bold or semibold to compensate for weak
   spacing.
3. **Pill or tile.** Interactive controls are pills, avatars are circles, and
   grouped surfaces are generous 25px tiles. There is no tight 4px/8px/12px
   radius tier.
4. **One signal colour.** `#25d366` is the default signal for primary actions and
   active state indicators. A selected Appearance accent becomes the single host
   and panel action colour; inactive controls stay neutral.
5. **Flat surfaces.** No gradients, glow, or drop shadows. Separation comes
   from dark surface steps, lifted navigation contrast, and 1px hairlines.
6. **Whitespace is functional.** Headers, helper text, controls, and rows stay
   in normal document flow. Nothing depends on negative margins or fixed
   heights that can overlap at the host viewport.
7. **Quiet motion.** Use short, interruptible transitions for state changes:
   the plugin disclosure is an accordion/collapse with a trigger-following
   chevron. Remove movement under reduced-motion preferences.

## Tokens

The panel tokens are namespaced to WhatsForge. Appearance also writes a curated
set of semantic WhatsApp/WDS tokens on the document root and body, because the
user explicitly expects the selected appearance to apply to WhatsApp as a whole.
Opaque component classes and the host rail's geometry remain untouched.

### Colour

| Token | Value | Use |
|---|---|---|
| `--wf-canvas` | `#111315` | dark content floor |
| `--wf-ink` | `#f5f2ec` | headings, body copy, active controls |
| `--wf-muted` | `#b9b4ac` | supporting text and metadata |
| `--wf-faint` | `#918c84` | placeholder and tertiary copy |
| `--wf-surface` | `#1b1e20` | cards, fields, grouped surfaces |
| `--wf-surface-raised` | `#24282a` | selects, logo tiles, raised controls |
| `--wf-mint` | `#1d3b2b` | selected/positive supporting surface |
| `--wf-green` | `#25d366` | primary action and active signal |
| `--wf-danger-surface` | `#3a2423` | destructive grouping |
| `--wf-danger-ink` | `#ffb9b2` | destructive text |
| `--wf-warning-surface` | `#3a301a` | caution copy |
| `--wf-hairline` | `rgb(255 255 255 / 14%)` | quiet dark-surface borders |
| `--wf-hairline-strong` | `rgb(255 255 255 / 30%)` | secondary pill outlines |

The navigation keeps its own fixed dark tokens: `#181b1d` canvas, `#24292b`
surface, `#f5f2ec` ink, `#b1ada6` muted copy, and `#1f3c2d` selected state.
There is intentionally no blue-green default panel palette. Risk labels and log
levels are communicated by text plus a semantic tinted surface, never colour alone.

### Shape and spacing

| Token | Value | Use |
|---|---:|---|
| `--wf-radius-tile` | `25px` | cards, grouped surfaces, editors |
| `--wf-radius-pill` | `9999px` | buttons, chips, fields, switches |
| `--wf-radius-full` | `50%` | marks, avatars, status dots |
| `--wf-space-1` | `7px` | compact text/icon gaps |
| `--wf-space-2` | `10px` | chip and row gaps |
| `--wf-space-3` | `14px` | field padding |
| `--wf-space-4` | `22px` | card padding and section rhythm |
| `--wf-space-5` | `28px` | view separation |
| `--wf-space-6` | `36px` | page inset |
| `--wf-space-7` | `56px` | large breathing room |

## Typography

```text
font-family: "WhatsApp Sans Var", "Segoe UI Variable", -apple-system,
  BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
font-weight: 400;
```

| Tier | Size / line height | Use |
|---|---|---|
| Display | `43px / 45px`, 400 | active view heading |
| Section | `20px / 26px`, 400 | section labels and card headings |
| Body large | `15px / 23px`, 400 | view description and lead copy |
| Body | `14px / 20px`, 400 | row labels and descriptions |
| Control | `14px / 20px`, 400 | buttons, nav labels, fields |
| Caption | `12px / 16px`, 400 | metadata, counts, build ids |

Weight is not the hierarchy mechanism. Use size, placement, contrast, and
generous spacing. `font-variant-numeric: tabular-nums` is allowed for counts,
versions, dates, and build ids. The JSON configuration preview is the one
intentional monospace surface because it is source-like data; the custom CSS
editor remains regular system sans. Plugin card names are the deliberate
exception: `600` weight gives the primary scan target a clear hierarchy without
making settings labels or navigation heavy.

## Layout

The panel occupies the WhatsApp main region beside the native rail.

```text
┌──────────────────────┬──────────────────────────────────────────┐
│ brand / close         │       title + search (Plugins only)      │
│ pill navigation       │       centered content column            │
│                       │       40px → 64px page inset             │
│                       │       max-width: 920px                   │
│ dark status footer    │                                          │
└──────────────────────┴──────────────────────────────────────────┘
```

- Navigation width: fixed at `288px` on desktop, `248px` below 760px, and
  `224px` below 560px; plugin category content never resizes it.
- If WhatsApp opens a conversation through a native chat action or notification,
  the panel closes automatically so the selected conversation remains visible;
  switching categories inside WhatsForge does not trigger this behavior.
- Main content: flexes to the available width, scrolls independently, and has
  `36px 42px 56px` padding at the reference viewport.
- Content column: `min(100%, 860px)`, centered. At narrow widths it uses the
  full available width and a 24px inset.
- Header gap: at least `10px` between title and description; section gap at
  least `20px`; card gap `10px`.
- Every grouped row uses `min-height: 76px` and `padding: 18px 22px`; controls do not
  overlap labels at a 320px content width.
- Lists use natural height. Scrolling is allowed; clipping is not.
- On screens below 760px of panel width, plugin cards stack actions under the
  identity and settings rows become a label/control column.

## Components

### Navigation

The brand block uses the real coloured WhatsForge mark at 32px in a raised dark
circular tile. The version is a caption beneath the name. Close is an icon-only
transparent circle with a visible focus ring.

Navigation labels are regular-weight, high-contrast text. The selected item is a
raised dark 25px tile with a quiet hairline and a small mint status mark; there is
no neon active bar. The plugin count is a neutral pill. The bottom footer uses
the same dark navigation surface with a quiet hairline and nav-coloured switch;
the old abrupt black slab is explicitly forbidden.

### Search and category filters

Search is a dark raised 46px pill in the Plugins content header, with a 1px
hairline, a 44px target, a leading search glyph, and a trailing clear action once
text exists. It is not duplicated in the navigation. Matching name fragments are
accent-coloured and bold so the reason a result matched is immediately visible.
Category filters are transparent outlined pills. The selected filter uses mint
fill and ink text. Every chip exposes `aria-pressed`.

### Plugin card

Each plugin is a dark 25px tile with 22px internal padding:

```text
○  Plugin name       caution/high-risk pill        switch  ›
   one-line description
```

The avatar is a 36px circle, not a square app tile. Name and description are
allowed to wrap. The switch and chevron stay in a stable right-hand action rail
until the narrow breakpoint. The card's detail is separated by a hairline and
uses the same tile; it must never overlay the row below. Permissions are plain
language. Risk labels say `Caution` or `High risk`, and safe plugins have no
badge. Caution badges expose a native hover/focus tooltip with the exact elevated
permission reason.

### Settings rows and fields

Settings are dark tile rows or a dark tile containing quiet hairline-divided
rows. Boolean switches are pill tracks. Selects, number inputs, and text fields
use raised dark surfaces with ink outlines and a dark native colour scheme so the
opened option list remains readable. Sliders use the selected accent as a native
value track inside Appearance; their value has a space before the unit (`30 days`).
When a plugin is off, its detail options remain visible with their stored/default
values but every control is disabled and the detail explains how to unlock them.
The custom CSS editor is a dark 25px tile, regular system sans, and never overlaps
its helper copy.

### Primary and secondary actions

- `wf-btn-primary`: only for a real Download action; `#25d366` fill, ink text,
  48px height, 50px radius, 14px/25px padding, 1px ink border.
- `wf-btn-secondary`: transparent, ink text, 40px height, 50px radius, 1px
  ink hairline.
- destructive actions use a soft red tile and text; reset remains explicit and
  confirmed.

### Product identity

About uses the same dark surface language as the rest of the content pane. The
real WhatsForge mark sits in a raised circular tile with ink contrast; there is no
isolated black banner or sudden white-to-black block. A green Download pill may
appear only when an update is available.

## View compositions

### Plugins

Header with its right-aligned search → filters → plugin list. The header says
`0 enabled · 17 available` at full scope and `N shown` under search/filter scope.
The list is the primary visual object, with generous cards and enough vertical
rhythm to scan.

### Appearance

Header → theme preview tiles → accent swatches with the themes-folder action →
discovered CSS themes → bubble-radius slider → custom CSS editor. Presets and
accent changes update WhatsApp and WhatsForge together. Preview tiles are flat
miniatures with 25px corners; the selected tile has an ink outline plus a mint
check surface, never a glowing teal ring.

### General

Header → Platform tile → Danger zone tile. Only settings that actually have a
runtime effect appear as switches. No dead or aspirational control is shown.

### Backup & restore

Header → neutral export/import rows → aligned, scrollable configuration preview
with an inline underlined “Open file” action in the section heading. Export and
choose file remain clear, named, and keyboard reachable. The installed loader
exposes a narrow CDP binding that writes the current JSON to
`%LOCALAPPDATA%\\WhatsForge\\backups` and opens it with the Windows default
editor; the panel disables that action when running without the resident loader.
The file picker input has an accessible name even though it is visually hidden.

### Diagnostics

Header → session-health summary → one flat runtime report (modules, hooks,
active plugins, measured hook-dispatch p95, build id) → active hooks list or a
centered empty state → local recent-log panel. Long build ids and log messages
wrap or ellipsize safely without moving adjacent content. Latency is labelled
as hook dispatch rather than total WhatsApp slowdown and uses a bounded in-memory
sample ring with p50, p95, and maximum values.

### About

Header → dark product identity tile with version/build/maintainer/license
metadata → GitHub and Releases links with a small arrow-up-right hover cue →
release status → numbered How it works steps. The explanation covers runtime
injection, local-first settings, and plugin-declared permissions; it does not
use the removed Theme parity card. Release links remain functional, and update
notes use normal wrapping with no overflow.

## Motion and interaction

- Panel entrance: `180ms cubic-bezier(0.32, 0.72, 0, 1)` using opacity and
  translateX only.
- View change: `180ms cubic-bezier(0.16, 1, 0.3, 1)` using opacity and a 6px
  translateY only.
- Pressed controls scale to `0.97` for at most `120ms`.
- Plugin detail uses an interruptible `Accordion / Collapse`: the chevron rotates
  from right to down, while the detail content uses a 180ms ease-out reveal from
  the plugin row. The inner content stays inert while collapsed so keyboard focus
  cannot enter hidden controls.
- No ambient loops, gradients, shadows, or bounce. Under
  `prefers-reduced-motion`, the disclosure keeps its state but drops movement.

## Accessibility and resilience

- All controls are actual buttons, links, inputs, selects, or textareas.
- Icon-only controls have explicit accessible names.
- Selected nav/filter/theme controls expose `aria-current` or `aria-pressed`.
- Focus is a 2px ink ring with a 3px mint offset; it is never removed.
- Text is readable on dark content and the lifted dark navigation without depending
  on colour alone.
- Long labels wrap; flex children use `min-width: 0`; lists scroll naturally.
- RTL and text scaling must not rely on absolute left/right content positioning.
- The panel must remain visually intact at the live WhatsApp viewport and at a
  narrow 760px panel width and browser zoom at 80%.

## Explicit exclusions

- Do not edit `demo/gui-preview.html` or `demo/button-demo.html`.
- Do not edit anything under `C:\Program Files\WindowsApps\`.
- Do not modify WhatsApp served resources or append script tags.
- Do not redesign the installer as part of this panel task.
- Do not add a second dark blue-green palette, heavy card shadow, gradient, or
  semibold-heavy type hierarchy.

## QA contract

Before release, verify the real mounted panel—not the demo preview—at the live
WhatsApp viewport:

1. all six views render without overlap or console errors;
2. Plugins shows 17 cards, search and filters change the count correctly, and
   expanded details collapse without covering the next card;
3. Appearance's helper text remains in flow and the editor does not clip;
4. General shows only implemented controls;
5. Backup's export/import controls are keyboard reachable and the hidden file
   picker has a name;
6. Diagnostics and About wrap long build/update text safely;
7. Escape closes the panel and reopening starts cleanly;
8. the final screenshot keeps the host rail intact, shows a contrasting dark
   WhatsForge navigation sidebar, reads as neutral dark content with no abrupt
   black slabs, and shows the real coloured product icon;
9. Appearance preset/accent changes update both WhatsApp and WhatsForge through
   semantic host tokens; no opaque host class or served resource is modified;
10. `pnpm typecheck`, `pnpm test`, `pnpm check`, and the installer build pass;
11. the built core id, installed files, registry record, loader log, and live
     CDP page all refer to the same release.

## Decision log

### Settings and native media controls — 2026-10-16

About retains the existing version and build fields. Mayuk XT links to the maintainer's GitHub profile; MIT links to the repository licence. Both are inline underlined links with a reserved arrow slot: hover, keyboard focus and activation tint the text with the accent and reveal the arrow without moving the metadata. Reduced motion removes the transition. Release status retains its View releases action; redundant banner links are removed.

The Reset action keeps a danger-coloured outline against a neutral button surface at rest, hover, focus and press. Hover raises the surface and strengthens the outline rather than adopting the surrounding danger card's background. Reset confirmation and data boundaries are unchanged.

Voice playback extends the existing speed pill, only where WhatsApp exposes that control. It cycles through 0.25×–4× in quarter steps, with keyboard speed shortcuts preserving the same range. No selector is added to message metadata. Native visibility, focus and player geometry remain owned by WhatsApp.

Mixed selection downloads use the existing toolbar action and prefer WhatsApp's Windows folder-saving flow. Browser folder writes remain a compatibility path. The selected attachments come from native selection models, including offscreen items; text and deleted placeholders are skipped. Active icon colour must reach the painted leaf. Redundant browser tooltips from decorative SVG titles are suppressed only in the selection toolbar; accessible button names and native tooltips remain intact. Delegating to native saving is reported as a handoff, never as verified file completion.

| Date | Decision | Why |
|---|---|---|
| 2026-08-26 | Used the supplied WhatsApp brief as the structural reference while separating a lifted dark navigation from dark WhatsForge content | The source brief gives the product its restraint, spacing, and shape language without requiring the host rail to change |
| 2026-08-26 | Kept the demo HTML and installer outside this redesign | The user explicitly separated the real UI from the demo and installer |
| 2026-08-26 | Reserved voltage green for primary actions and active state signals | A small, consistent chromatic signal is more legible than a blue-green wash |
| 2026-08-26 | Made tile/pill geometry the only shape vocabulary | Removes the overlapping, cramped feeling caused by tight dev-tool cards |
| 2026-08-26 | Kept settings and plugin behavior unchanged | The request is a full visual/UX transformation, not a feature migration |
| 2026-08-26 | Set the About identity mark to ink on its raised dark tile after screenshot review | The live banner inherited white text, making the mark disappear even though its geometry was correct |
| 2026-08-26 | Initially scoped theme presets to namespaced WhatsForge content tokens | This was the first safe baseline, but it was superseded when the product requirement changed Appearance to whole-WhatsApp theming |
| 2026-08-26 | Removed the light navigation contrast, moved search into the Plugins header, and inlined the real coloured mark | The live screenshot showed invisible navigation labels, a misplaced search field, and a monochrome outline where the product logo should be |
| 2026-08-26 | Added a local diagnostics log panel and tightened the density by roughly ten percent | Diagnostics needed useful runtime context, and the 80% screenshot exposed oversized spacing and weak responsive alignment |
| 2026-08-26 | Made plugin details an inert accordion with a direction-aware chevron | The inline SVG transform overrode the old CSS selector, so the disclosure never communicated open state |
| 2026-08-26 | Gave plugin names a restrained 600 weight and made caution badges explain their elevated permission | The list needed a clearer scan hierarchy and risk labels should be useful before a plugin is enabled |
| 2026-08-26 | Reframed Diagnostics as a flat runtime report with active-plugin counts and bounded hook-dispatch latency samples | The previous stat tiles looked ornamental and did not answer whether plugins were enabled, running, or adding observable dispatch work |
| 2026-08-26 | Rebuilt About around identity metadata, maintainer/repository actions, and numbered runtime explanations; removed Theme parity | A product surface should explain ownership and boundaries quickly without repeating a theme setting that belongs in Appearance |
| 2026-08-26 | Added a real loader binding for opening the live JSON configuration in Windows' default editor | A browser download cannot reliably invoke Notepad/VS Code; the native loader already owns safe shell-open capability and can mediate a fixed per-user preview path |
| 2026-08-26 | Promoted Appearance to host-wide semantic theming and added bounded CSS themes-folder discovery | The panel setting must visibly affect WhatsApp itself; body-level WDS tokens are the stable integration point, while the loader keeps arbitrary filesystem access out of the page |
| 2026-08-26 | Mapped WhatsApp's persistent-branded activity token to the selected accent | The native rail/status/channel/archive indicators used a separate green token, which made accent changes appear incomplete; contact-photo colours remain intentionally untouched |
| 2026-08-26 | Moved the editor action into the Configuration preview heading and disabled inactive plugin sub-controls | Inline actions keep the backup surface compact, and disabled-but-visible options make plugin state legible without changing stored defaults |
| 2026-09-03 | Integrated IgnoreThem into Contact Info horizontal action rail as a 44px circular button | Replaces misplaced text cards under phone numbers and danger lists with a native action matching Message/Voice/Video |
| 2026-09-03 | Ghost Mode chat-list unread badge swap with double-check action and tree-nested settings | Provides frictionless manual read receipts on hover/active while removing intrusive header checkmarks |
| 2026-09-03 | Scoped Media Vault avatar download strictly to the contact drawer hero avatar | Prevents avatar download buttons from appearing on common groups or participant thumbnails |



## Reliability and composer assistance

The master control explicitly switches plugins on/off; appearance and settings remain available. Disabled-plugin option changes must not enable the plugin. Imported or reset configuration updates live controls. Plugin buttons must reappear after re-enable and refresh when WhatsApp reuses a row. Direct Message must keep its form open and show an error on failure.

Proposed writing-assistance feature (Harper recommended for free, private checking on older PCs; implementation pending): underline issues only inside the active message composer, with an anchored hover/focus suggestion popover. No permanent panel or reserved chat space, no automatic replacement, and no automatic sending. Preserve wrapping, caret, selection, undo, mentions, emoji, and IME composition. Errors and optional style suggestions need distinct underlines plus text labels; colour alone must not convey meaning. No provider integration is included in this build.

## Proposed plugin integration repairs — 2026-10-06

Implementation pending. These requirements extend the native integration rules to
plugin actions inside WhatsApp. Earlier decision-log entries record design intent;
placement, keyboard behavior, and feature outcomes still require verification.

### Surface and action ownership

| Surface | Intended action and placement | Required identity |
|---|---|---|
| Status viewer | One contextual download action in the viewer's verified action area | Current Status item and available media |
| Chat row | Ghost's manual receipt action in the dedicated unread slot, visible on hover, active selection, or keyboard focus | Current row's chat; preserve mute, pin, time, and menu space |
| Contact/group info | Sound, ignore, or profile action in the relevant native action area | Entity represented by the drawer, including a member opened from a group |
| Message context menu | Inspector and applicable message actions through the native menu interaction | Selected message, revalidated when the action runs |
| Ignored content | Counted, accessible disclosure replacing the complete concealed content region | Current messages and senders; no revealed state carried into reused rows |

Generic dialogs, reaction details, reaction pickers, and ordinary media containers
must not receive Status actions. An unresolved surface or target remains untouched.
Controls belong to the current surface and must disappear when it closes or changes
identity. Repeated enable/disable cycles must produce one control and restore host
styles completely.

### Shared interaction and visual language

Preserve the current flat design, regular typography, single accent, and host
geometry. Use verified native components and semantic host tokens for plugin
actions. Shared editor primitives provide consistent fields, buttons, spacing,
overlay layers, and feedback; small native menus retain native sizing instead of
inheriting the panel's large tile geometry.

Every action needs a semantic button/menu contract, an accessible name, visible
focus, and keyboard activation. Editors need labeled fields, initial focus, focus
containment, Escape dismissal, and focus return to their trigger. Errors preserve
recoverable input. Loading, unavailable, requested-download, and completed states
must describe the actual outcome; enabling a plugin does not establish capability.

Verify narrow/full-width windows, long labels, light/dark/accent themes, reduced
motion, and 80/100/125/200% zoom. Row density changes must agree with virtualized
list geometry. Keep Ghost's existing suppression behavior while repairing its
placement. Cosmetic polish follows correct surface, identity, and action behavior.

## Local reading and selected downloads — 2026-10-09

Keep one count in the native unread slot: **20 yellow held → 3 green new → 23 yellow held**. Labels explain the state without relying on colour. Preserve locally observed message IDs and the saved viewport offset across reopening and restart. Ordinary chat entry resumes there, including when WhatsApp must load history; an explicit mention, quote or search jump takes precedence. Phone read-status sync retires held state.

When native mention consumption removes the chat-list `@`, a confirmed pending mention can retain a separate marker. It is green while unseen locally and yellow when read locally with receipts held. Keep confirmed mention IDs across unloaded history; never infer a mention from an unrelated unread count. The native jump-to-mention sequence continues to work.

| Surface | Behavior |
|---|---|
| Native selected-message toolbar | Enable its existing download button when selected attachments and native download support are available; keyboard and pointer use the same action |
| Folder chooser | Prefer WhatsApp's native Windows save flow, whose initial folder is host-owned. The browser fallback starts in Downloads |
| Download progress dialog | Native saving uses WhatsApp's feedback. The browser fallback shows destination, completed count, each file's state, Cancel, and retry of unsuccessful files only |
| Mixed selection | Expand available albums; accept image, video, voice, document and other native attachment formats; skip text-only messages |
| Filename conflict | Native saving follows WhatsApp's rules. The browser fallback preserves the extension and chooses a numbered name, keeping existing files |
| Failure and cancellation | Do not claim completion from a native handoff. The browser fallback counts a save only after its write closes, describes individual failures and removes newly created partial files |

The dialog uses existing shared focus containment, Escape dismissal and focus return. Failure labels retain readable text in both themes, with an accent border rather than pale error text. Phosphor SVG paths ship inside the bundle for offline use, with their licence. Generic component tokens are scoped to the panel to avoid changing WhatsApp's own variables. The earlier `shadcn-*` classes are compatibility styling, not a completed component-library migration; the deferred component redesign remains separate.

# WhatsForge — real panel design system

This document is the visual source of truth for the injected WhatsForge panel.
It applies to the real panel mounted inside WhatsApp Desktop. It does not apply
to `demo/gui-preview.html` or `demo/button-demo.html`; those are independent
preview artifacts and must not be changed as part of panel work.

## Product intent

The panel borrows WhatsApp Desktop's restraint, regular-weight WhatsApp Sans
hierarchy, pill chrome, generous tiles, flat elevation, and voltage-green primary
action. It uses a dark WhatsForge content surface (`#111315`) with a slightly
lifted dark navigation sidebar (`#181b1d`). Appearance presets can recolour the
WhatsApp client through stable semantic tokens while leaving host rail geometry
and interaction intact.

A person should be able to open the panel, understand what is active, change a
setting, and leave without deciphering a custom design language.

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
5. **Flat surfaces.** No gradients, glow, or drop shadows inside the panel — separation comes
   from dark surface steps, lifted navigation contrast, and 1px hairlines. Floating
   viewport overlays outside the panel (such as `toast-host.ts` and Rewind popovers)
   may use a quiet shadow so they separate cleanly from active chat content.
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
| `--wf-line` | `rgba(255, 255, 255, 0.09)` | quiet dark-surface hairlines and row dividers |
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
versions, dates, and build ids. The JSON configuration preview and Diagnostics
hook columns are intentional monospace surfaces for source-like data; the
custom CSS editor remains regular system sans. Plugin card names and the active
navigation item are the only `600`-weight exceptions; all other copy, labels,
eyebrows, and headings remain `400` regular (never `700` or `800`).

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
transparent circle with a visible focus ring. On WhatsApp's left navigation rail, active warnings (such as Rewind Storage
filling up or an available plugin error) render a compact circular red numbered
badge (`#e53935`, `16px`, white tabular digits `1`, `2`, `9+`) on the WhatsForge
icon itself, while an available OTA update places a small green circular
download badge (`#25d366`, `16px`) on the upper-right corner of the WhatsForge
icon (shifting the red warning counter cleanly below it when both are active).
Inside the panel's left sidebar directly above the `WhatsForge Running` footer
toggle, an available update shows a clickable banner reading
`New version of WhatsForge is available. Click here to download.`.
Important notices also appear cleanly as quiet bottom-right floating cards and
top alert banners inside the settings panel.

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
fill and ink text. Every chip exposes `aria-pressed`. Beside the standard
category chips sits a `Custom` filter bubble (showing `Custom` when none are
installed or `Custom · N` when custom plugins exist), paired on the right of
the filter bar with pill `Add plugin` (opens `%LOCALAPPDATA%\WhatsForge\plugins\`)
and `Refresh` controls to rescan disk plugins live.

### Plugin card

Each plugin is a dark 25px tile with 20px/22px internal padding:

```text
○  Plugin name   [caution/high-risk/status pill]      ›  switch
   one-line description
```

The avatar is a 34px circle, not a square app tile. Name and summary keep a
single calm header balance (`align-items: center`), with the chevron and switch
in a stable right-hand action rail (`switch` on the outer right edge). Runtime
feature paragraphs are never injected into `.wf-plugin-header` or
`.wf-plugin-body`; at most a short inline status badge (`Not running` or
`Attention`) appears beside the title when an enabled plugin fails or degrades.
Permissions are plain language. Risk labels say `Caution`, `High risk`, or
`Critical`, and safe plugins have no badge. Caution badges expose a native
hover/focus tooltip with the exact elevated permission reason.

### Drawer interior hierarchy

Expanded plugin cards reveal `.wf-plugin-drawer` separated from the header by a
`1px solid var(--wf-line)` hairline. The drawer opens calmly straight to its
settings rows:

- **Flat hairline rows, zero nested rounded boxes.** Never stack rounded
  "bubbles inside bubbles" inside a card tile. Caveats (`.wf-plugin-caveat`),
  disabled-option notes (`.wf-option-disabled-note`), and permission lists carry
  `border-radius: 0` and `background: transparent`, using `1px solid var(--wf-line)`
  horizontal dividers or a `2px` left accent border (`12px`–`16px` left inset).
- **Nested sub-options (`.wf-opt-row--nested`).** Dependent controls use a
  `2px solid var(--wf-line-strong)` left rule, `16px` left padding, `4px` left
  margin, `border-radius: 0`, and `background: transparent`.
- **Balanced option rows (`.wf-opt-row`).** Flex/grid layout (`min-height: 48px`,
  `padding: 13px 0`, `gap: 16px`) with `14px` `#f5f2ec` labels, `12.5px`
  `#8f959a` hints, right-aligned `flex-shrink: 0` controls, and responsive
  stacking on narrow viewports for multi-control rows while keeping switches
  aligned on the right.
- **Elevated embedded controls.** Text inputs, number inputs, custom dark
  select popovers (`SelectControl`), and search fields inside `--wf-surface`
  (`#1b1e20`) tiles use `background: var(--wf-surface-raised)` (`#24282a`),
  `border: 1px solid var(--wf-line-strong)`, `border-radius: 9999px` (or `25px`
  for multi-line `<textarea>` and `16px` for `.wf-select-menu`), and a single
  clean `var(--wf-accent)` border + subtle ring on `:focus-visible` / open
  states. Open `.wf-select-wrap.is-open` menus elevate their parent row and card
  above neighboring controls so option lists never clip or overlap underlying copy.
- **Active switches.** Active boolean switches use `var(--wf-accent)` track
  background with a `#111315` circular knob; inactive switches use
  `var(--wf-surface-raised)` with `1px solid var(--wf-line-strong)` and a muted
  knob, transitioning over `160ms`.
- **Collapsed-by-default `"Status & permissions"` disclosure.** Runtime feature
  availability, failure details, plain-language permissions, and plugin version
  metadata live under a quiet collapsed-by-default `"Status & permissions"`
  disclosure toggle at the foot of `.wf-plugin-drawer`.

### Settings rows and fields

Grouped settings outside plugins sit inside dark 25px `.wf-group-card` tiles
containing quiet `1px solid var(--wf-line)` hairline-divided rows. Custom dark
select popovers (`SelectControl`), number inputs, and text fields use raised
dark surfaces (`--wf-surface-raised`) and clean elevation stacking so opened
option lists stay readable and never overlap setting text below. Sliders use the
selected accent as a native value track; their value has a space before the
unit (`30 days`, `12 px`). When a plugin is off, its detail options remain
visible with their stored/default values, every control is disabled, and the
drawer explains how to unlock them with a quiet 2px left-rule note. The custom
CSS editor is a dark 25px tile, regular system sans, and never overlaps its
helper copy.

### Primary and secondary actions

- `wf-btn-primary`: only for a real Download action; `#25d366` fill, ink text,
  48px height, 50px radius, 14px/25px padding, 1px ink border.
- `wf-btn-secondary`: transparent, ink text, 40px height, 50px radius, 1px
  ink hairline.
- Factory reset uses a neutral surface and a danger-outline button. The action
  requires explicit confirmation.

### Product identity

About uses the same dark surface language as the rest of the content pane. The
real WhatsForge mark sits in a raised circular tile with ink contrast; there is no
isolated black banner or sudden white-to-black block. A green Download pill may
appear only when an update is available.

## View compositions

### Plugins

Header with its right-aligned search → filters → plugin list. The header says
`0 enabled · 17 available` (plus any custom disk plugins) at full scope and `N shown` under search/filter scope.
Enabled plugins appear at the top sorted alphabetically, followed by disabled
plugins sorted alphabetically; when both groups are present, quiet `Enabled · N`
and `Disabled · M` labels separate them. The list is the primary visual object,
with generous cards and enough vertical rhythm to scan.

### Appearance

Header → theme preview tiles → accent swatches with the themes-folder action →
discovered CSS themes → Bubble corners `.wf-group-card` tile → custom CSS
editor. Presets and accent changes update WhatsApp and WhatsForge together.
Preview tiles are flat miniatures with 25px corners; the selected tile has an
ink outline plus a mint check surface, never a glowing teal ring.

### General

The master switch leads in a single tile with a 22px label. Windows startup
and Developer tools each have a 20px heading, a 16px setting label and a 14px
description. The startup row prominently highlights `Please keep this enabled`
beside its explanation of the sign-in launch handoff and shows the loader
requirement or last error next to its switch. A hairline separates Factory reset
from the routine settings.

### Backup & restore

Create a backup and Restore a backup share the first tile. Export JSON and
Import JSON are native buttons with matching widths, height, icon placement,
focus treatment and neutral pill surfaces. The file picker opens directly from
the Import button. A status line reports the result of either transfer.
A disclosure below the pair lists portable and device-local data and explains
how older backups handle per-chat preferences.

The next section shows the Windows vault connection or browser fallback.
Configuration preview expands to show the current JSON and the editor action.
The installed Windows loader opens that snapshot in the default editor.
The final reset row uses the same description and confirmation as General.

### Diagnostics

Current plugin status leads. Each issue identifies the plugin, the affected
feature when available, and the reported reason. Failed starts precede feature
warnings. Two issues fit in the initial summary, with the rest and the list of
running plugins available on demand. Pausing the master switch has its own state.

The activity log shows up to 80 local events, newest first. When recent warnings
or errors exist, the view opens on that filter. All events includes informational
activity. Each entry keeps its message, severity, source and time visible at
narrow widths. New events update the list while the page is open and preserve
the selected filter. Technical details expands to the registry and hook counts,
measured hook-dispatch latency, build ID and active hook table.

### About

The product mark, name, installed version and build share a tile with the
release status. View releases includes a persistent up-right arrow. An available
update adds a Download action and can include expandable release notes.
The maintainer, source and licence links form one compact row on desktop and
stack in a narrow content pane. The numbered How it works section follows.

## Focus Mode visual grammar

When Focus Mode engages its full-window blackout/lock surface, it shares the
same restrained visual language:

- **Sidebar-matched `#1d1f1f` blackout canvas:** uses the elevated neutral
  charcoal (`#1d1f1f`, matching WhatsApp's side rail and `--WDS-background-elevated-wash-plain`)
  so the focus shield reads as an intentional native surface rather than an
  abrupt `#000` slab or translucent blur.
- **Thin circular timer ring:** SVG ring with a quiet hairline track (`rgba(255, 255, 255, 0.09)`),
  single-accent progress stroke (`var(--wf-accent)`), flat stroke caps, and a
  centered `tabular-nums` countdown readout (`400` regular weight).
- **3-tab progressive setup sheet:** a single rail-anchored `25px` tile (`#1b1e20`)
  presenting a 3-tab segmented pill switcher (`Timer`, `Pomodoro`, `Schedule`)
  that reveals only the controls for the active mode, using elevated `#24282a`
  pill inputs/selects, `1px solid var(--wf-line)` dividers, and zero neon glow
  or decorative gradients.

## Motion and interaction

- The settings panel fades and travels 12px when opened or dismissed by pointer.
  Allow 180ms to enter and 130ms to leave. A second click can reverse the motion.
  The selected sidebar tile glides to its row in 180ms. The destination view
  fades in with a 6px rise, and plugin rows are immediately readable.
- The Focus rail button toggles one setup sheet. Its charcoal surface opens from
  the rail in 200ms and retreats in 140ms. The close mark uses two centered
  strokes inside a 30px circle.
- Timer, Pomodoro, and Schedule share one sliding selection pill. Incoming and
  outgoing forms crossfade with a short horizontal movement toward the selected
  tab. The bottom edge stays anchored while the backing tile changes size over
  220ms. Text keeps its natural size and each tab remembers its draft.
- Plugin folder actions show a rotating arrow while Windows handles the request.
  Success fills the button with a quiet green tint and reveals a voltage-green
  check (`#25d366`) for 1.8 seconds. A failed request or plugin folder shows a
  readable error and allows an immediate retry.
- Pointer presses on buttons settle within 120ms. Keyboard navigation selects
  the destination immediately. Reduced motion keeps the selected color, check,
  error message, and accessible status text.
- Plugin detail uses an interruptible `Accordion / Collapse`: the chevron rotates
  from right to down, while the detail content uses a 180ms ease-out reveal from
  the plugin row. The inner content stays inert while collapsed so keyboard focus
  cannot enter hidden controls.
- A spinner only runs while its operation is pending. Idle controls are still.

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
2. Plugins shows all 17 built-in cards (plus any custom folders), search and filters change the count correctly, and
   expanded details collapse without covering the next card;
3. Appearance's helper text remains in flow and the editor does not clip;
4. General shows only implemented controls;
5. Backup’s matching transfer buttons work by keyboard and announce transfer results.
6. Diagnostics keeps full log messages readable at narrow widths. About wraps long build IDs and release notes.
7. Escape closes the panel and reopening starts cleanly;
8. the final screenshot keeps the host rail intact, shows a contrasting dark
   WhatsForge navigation sidebar, reads as neutral dark content with no abrupt
   black slabs, and shows the real coloured product icon;
9. Appearance preset/accent changes update both WhatsApp and WhatsForge through
   semantic host tokens; no opaque host class or served resource is modified;
10. `pnpm typecheck`, `pnpm test`, `pnpm check`, and the installer build pass;
11. the built core id, installed files, registry record, loader log, and live
     CDP page all refer to the same release.

## Plugin surfaces

Plugin controls integrate into WhatsApp Desktop's native action slots and respect host layout, keyboard focus, and theme tokens. All controls use accessible labels, visible `2px` focus outlines, Escape dismissal, and focus restoration, and unwrap cleanly on plugin disable.

### Shared interaction rules

- **Dialogs & popovers:** 25px corners on large sheets (`openDialog`) using host surface/text tokens, pill controls, viewport-fit internal scrolling, and preserved user input on validation or save errors. Phosphor SVG paths are bundled locally with their licence (`assets/licenses/Phosphor-LICENSE.txt`).
- **Menu & tile host integration:** Actions belong inside native scrolling menu lists or adjacent to native header/tile controls (`WDSMenuBarItem.react`, contact action tiles). Unresolved targets fail closed, reaction strips receive no plugin rows, and outside-click cleanup waits until click dispatch so native layout remains stable during pointer release.
- **Voice playback & unsaved chat:** Voice speed extends the native speed pill (`0.25x–4x` in quarter steps, keyboard shortcuts matching the same range). Direct Message renders beside `WAWebNewChatMenuBarItem.react.default` using `WDSMenuBarItem.react`.
- **Clean links:** Compact horizontal `"Links cleaned"` / Undo card (`8px` radius, `13px` text, `8px` above the composer left edge) using native surface/text/border tokens, zero idle motion, and non-stealing focus.

### Ghost Mode & local reading

- **Chat list unread slot:** Measured rectangle in both normal and archived lists. Green indicates unseen messages; amber (`#f4c34e` with `#302400` text) indicates locally read messages with held receipts. New unseen messages temporarily replace the amber count (`20 amber + 3 arrivals → 3 green → 23 amber after reading`), and the row timestamp mirrors the green/amber state.
- **Hover / focus quick-read action:** Replaces the badge slot with a fixed `18px` double-tick button on hover or keyboard focus while leaving mute and menu controls untouched.
- **Read-through & jump badge:** Reading through a message marks earlier messages locally when the tail boundary is known; scrolling backward does not un-read messages. The jump-to-bottom badge counts locally unseen messages only.
- **Mention & pause guards:** Confirmed pending mentions keep a separate green/amber marker until acknowledged. Local reading pauses when the viewport is hidden or covered by the settings panel or modal dialogs (ignoring non-covering pinned-message strips above the viewport).

### IgnoreThem & Media downloads

- **IgnoreThem:** Places Ignore/Unignore beside Voice/Video/Search in Contact Info (using neighboring neutral tile styling) and in message/chat context menus. Collapsed message runs keep avatars and unread/date dividers intact under a single accessible Show/Hide header strip.
- **Media downloads:** Status downloads sit inside verified Status viewer headers; profile avatar downloads scope strictly to the contact drawer hero avatar. Selected-message batch downloads enable the native selection toolbar button, prefer WhatsApp's Windows folder chooser (`selectFolderAndSaveFiles`), and fall back to browser `showDirectoryPicker` progress dialogs with retry support for failed items.

### Anti-revoke & reversible timestamps

- **Rewind message preview & inline swap.** The compact in-message button (`Rewind` followed by the history icon, scaled 20% smaller for quiet density) opens a matching 20% more compact anchored preview using WhatsApp's message, menu, and text colours. Alongside Copy and Close sits an upward-left arrow (`↖`) button—also present on every version card inside the Version history drawer—that swaps any saved deleted message or earlier edit directly inside the message bubble in place of `"This message was deleted"` or the latest edit, supporting multiple concurrently swapped bubbles for single screenshots. Once swapped inline, the bubble badge reads `Un-rewind` and restores the original native message bubble on click.
- **Rewind Storage.** Anti-Revoke's plugin card includes a plain-language **Rewind Storage** section showing how much space saved history and media are using, a **Storage Limit** selector (`1 GB`, `2 GB`, `4 GB`, `8 GB` default, or `Unlimited`), a **Never remove deleted media automatically** option, and **Back up Rewind history** / **Restore Rewind backup** buttons using native Windows `.wfrw` file dialogs.
- **Version history.** A focusable header close control and independently scrolling version list follow the pattern of a WhatsApp side panel. Versions are grouped by local date and retain their original order and numbering, with a `↖` inline-place action on every saved revision. A deletion is a separate event. Escape or the explicit close control returns focus to the originating Rewind button.
- **Attachment cards & progress:** Wrapped filename, MIME type, size, preview (with raster-header / `image/webp` fallback and `.wf-rewind-file--sticker` framing), Download/Save, and PDF viewer. Mid-revoke downloads show live `.wf-rewind-progress` updates before rendering the finished attachment card.
- **Detailed timestamps:** Rendered on a wrapping metadata line below message content without mutating the shared formatter, preserving edits, receipts, and Ghost colors and restoring native text immediately on stop.

### Windows setup

Both install and manage screens place **Windows startup apps** beside **Start WhatsForge when I sign in**, followed by **Start WhatsApp through WhatsForge at sign-in**, which disables WhatsApp's native startup task (`StartupTask`) and background push wakeups (`BackgroundAccessApplications`) while registering WhatsForge (`--loader --boot`, `RunOnce --boot-kickoff`, and `WhatsForge Boot` logon task) to launch first and start WhatsApp afterward.

## Decision log

| Theme | Decision | Rationale |
|---|---|---|
| Visual vocabulary | Lifted `#181b1d` navigation + `#111315` content canvas, `25px` tiles, pill controls, regular type hierarchy | Preserves restraint and legibility across desktop, narrow viewports, and 80–125% zoom |
| Drawer hierarchy | Flat `1px` hairline-divided rows inside cards (`zero` nested boxes), `2px` left rule for dependent options, collapsed-by-default `"Status & permissions"` disclosure | Eliminates "bubbles inside bubbles" clutter while keeping capabilities inspectable |
| Host theming | Curated body/root WDS semantic token overrides plus bounded loader CSS theme discovery | Applies theme presets and accents cleanly across WhatsApp without mutating shipped bundles or exposing filesystem APIs |
| Permanent loader bridges | Explicit narrow CDP bindings for config editor (`__whatsforge_open_config`), startup (`__whatsforge_set_managed_startup`), and disk vault (`__whatsforge_save_state` / sound bindings) | Keeps settings, Focus sessions, and Sound Board audio durable across account logouts and client updates |
| Destructive reset | Neutral button surface with danger outline; explicit confirmation only on Factory reset | Prevents accidental data loss while keeping destructive styling unambiguous in dark and light contexts |

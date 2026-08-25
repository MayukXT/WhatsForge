# WhatsForge — Design

## Overview

WhatsForge's interface has one goal: a person who has never heard of it should assume the WhatsForge panel is a WhatsApp feature. Every visual decision below follows from that, and most of them are decisions *not* to design something.

Surface inventory: a nav-rail entry, a settings panel with tabs, plugin rows with inline controls, a permission confirmation dialog, and per-plugin contributions inside chats.

The installer is the one exception and is designed the opposite way: it belongs to WhatsForge, not to WhatsApp, and has its own small palette. It is documented at the end of this file.

## Principles

1. **Inherit, don't invent.** Colour, type, spacing, radii, elevation, motion and focus treatment all come from WhatsApp's own CSS custom properties. WhatsForge ships no palette and no type scale.
2. **Reuse the component, not the look.** Panels, rows, switches, buttons and modals are WhatsApp's React components resolved at runtime — not lookalikes. A lookalike drifts on the next WhatsApp release; the real component does not.
3. **Absent beats approximate.** If a mount point cannot be resolved on the running build, that surface does not render. No fallback markup, ever. This is the specific failure that made the predecessor project feel bolted on.
4. **Plain language.** No jargon in user-facing text. "Stop sending typing notifications", not "suppress chatstate composing".
5. **Quiet by default.** No badges, banners, toasts or animations that WhatsApp would not itself show.

## Tokens

Read from the host at runtime; never hardcoded. Canonical set to bridge:

| Role | Source |
|---|---|
| Surface / panel / hover backgrounds | WhatsApp background custom properties |
| Primary + secondary text, icon colour | WhatsApp text custom properties |
| Accent (teal) and its hover/active states | WhatsApp primary custom properties |
| Danger | WhatsApp destructive custom property |
| Border / divider | WhatsApp border custom properties |
| Radii, elevation, spacing step | WhatsApp layout custom properties |
| Font family, size scale, weights | inherited, never overridden |

WhatsForge adds only namespaced aliases (`--wf-*`) that resolve to host tokens, so a token rename is one change in core. A literal colour value in plugin CSS is a review failure.

Dark, light, and system themes come for free. So do text scaling and RTL — nothing may assume left-to-right.

## Surfaces

### Nav rail entry

Rendered with the rail's own item component (`WDSMenuBarItem.react`), inserted as a sibling immediately before WhatsApp's own footer group. Same 40×40 icon box, same active indicator, same tooltip behaviour, same keyboard order — because it *is* the same component, given the same prop shape WhatsApp gives it.

Icon: a single-weight outline stroke in `currentColor`, no fill, no colour, no badge, `viewBox 0 0 24 24` to match its neighbours. Currently a bold **W** drawn as one open polyline. This is deliberately **not** the WhatsForge product logo: the logo is a gear-and-flame mark in three colours, and at 20px in one colour it collapses into a blob. Two marks, two jobs.

The rail entry is the only place a user can tell WhatsForge is installed, so its failure mode matters: it renders inside its own try/catch and returns nothing rather than throwing into WhatsApp's tree. An absent button is a bad day; a blank WhatsApp is someone's whole evening.

### Settings panel

Opens in the same region WhatsApp's settings occupy, not as a floating overlay. Structure:

- **Plugins** — searchable list, grouped by tag, each row: name, one-line description, risk chip, switch, and a chevron to per-plugin settings.
- **Plugin detail** — description, author, permission list in plain language, its settings schema rendered as native rows.
- **General** — WhatsForge on/off, update channel, developer mode.
- **Backup** — export settings to a file, import, reset.
- **About** — version, WhatsApp build detected, validated-range status, uninstall.

Empty and error states are first-class: "no plugins match", "this plugin needs a newer WhatsApp", "WhatsForge is paused because WhatsApp updated" — each with the one action that resolves it.

### Plugin rows

Risk chip uses WhatsApp's chip component. Three states only: no chip for `safe`, a neutral chip for `caution`, a destructive-toned chip for `risky`. Never a colour WhatsApp doesn't already use.

### Permission dialog

WhatsApp's own modal. Title names the plugin. Body is a short list of what it will be able to do, in sentences. Primary action is the cautious one; enabling something risky is the secondary action, never the default focus.

### In-chat contributions

Header buttons, composer buttons, hover actions, context-menu items and under-bubble accessories all render through the corresponding host component. Plugins get a slot, not a selector.

## Installer

The installer is a separate product surface: a frameless 560×648 WebView2 window, light only, fixed size, centred, DWM rounded corners. It cannot inherit WhatsApp's tokens because it runs before and outside WhatsApp, so it is the one place WhatsForge owns a palette.

It reads as a small Windows utility, not as a branded experience. Solid fills only — no gradient, no glow, no shadow beyond the window's own, nothing neon.

| Role | Value |
|---|---|
| Canvas | `#F7F7F5` |
| Surface (cards, fields) | `#FFFFFF` |
| Text | `#1C2B24` |
| Muted text | `#5E6B64` |
| Border / divider | `#E4E6E3` |
| Accent / primary button | `#2A3238` charcoal (hover `#3A444B`, active `#232A2F`) |
| Danger | `#A24B42` |
| Success mark | `#1F8B3A` |
| Radius | 8px |
| Type | `"Segoe UI Variable Display", "Segoe UI Variable Text", "Segoe UI", system-ui` |

Green appears only inside the logo mark. The accent is charcoal on purpose: a green primary button next to a green logo next to WhatsApp's green reads as an attempt to look like WhatsApp, which is the one thing an installer must not do.

Pages, in the order a person meets them: **ready** (what was detected, install folder, startup checkbox, an expandable *What this changes on your PC*) → **work** (a live step list) → **restart** (offered, skippable, skipped entirely when not needed) → **done**. Re-running on an installed machine goes to **installed** (repair, uninstall, startup toggle) instead; **remove** confirms uninstalling, and **blocked** is shown when WhatsApp Desktop is not there to install into.

Rules the installer holds to:

- **One prompt, once.** Elevation is asked for exactly one narrow job — writing three registry values — and the request comes with a sentence saying what it is for. The window itself runs unelevated.
- **Say what it does before how it works.** The three bullets under *What this changes on your PC* name a folder, a WhatsApp-only Windows setting and a startup entry. No registry paths, no command-line switches.
- **Status carries a shape, not only a colour.** ✓ / ✕ / · / spinner, because colour-only state is unreadable for a good number of people and grey-on-white is subtle even for everyone else.
- **A frameless window still behaves like a window.** The header and the brand block drag it, Escape closes it, Enter triggers the primary action only when nothing else is focused, focus rings are visible.
- **A refused prompt is a decision, not an error.** "Windows did not allow the change" in plain words, with the reason it was needed, and the install stays where it was.
- **The done page points at the W.** It draws a small mock of WhatsApp's rail with the W in it, so "look for the bold W" has something to compare against before the user goes hunting.

The Rust side owns all of it: every page is one view model computed in Rust and pushed into the page. The HTML is a renderer with no decisions in it.

## Motion

WhatsApp's durations and easings, taken from its tokens. No entrance animations on the panel beyond what the host surface already does. Nothing pulses, nothing bounces.

## Accessibility

- Keyboard reachable in the host's natural tab order; Escape closes panels and dialogs the way WhatsApp's do.
- Focus rings are the host's, never removed.
- Switches, chips and icon buttons carry accessible names; the risk chip is not colour-only — the label carries the meaning.
- Contrast is inherited, so it holds in both themes; anything custom must be checked against the resolved token, not a guess.
- Respect reduced-motion and text-scaling settings because we use the host's components; do not opt out.

## Decision log

| Date | Decision | Why |
|---|---|---|
| 2026-08-23 | UI is built from WhatsApp's own React components, resolved via module finders | Only way to guarantee theme/locale/RTL/density parity. Lookalike components drift every release. |
| 2026-08-23 | No WhatsForge palette or type scale; `--wf-*` aliases resolve to host tokens | One rename point when WhatsApp changes tokens; impossible for a plugin to look foreign. |
| 2026-08-23 | Unresolvable anchor renders nothing, with no fallback markup | Freeform injected markup is exactly what made the predecessor feel like an overlay. |
| 2026-08-23 | Nav-rail entry placed above the settings/profile group | Reads as a tool, not as an account surface; keeps WhatsApp's own bottom group intact. |
| 2026-08-23 | Risk communicated by chip + label, never colour alone | Accessibility, and colour-only warnings get ignored. |
| 2026-08-25 | Rail entry is a second, separate mark (bold W outline) rather than the product logo | The logo is three colours and a gear silhouette; at 20px in `currentColor` it reads as a smudge. The rail wants one stroke weight and no colour. |
| 2026-08-25 | Installer owns a small light-only palette instead of inheriting anything | It runs outside WhatsApp, before WhatsApp is even involved. Nothing to inherit from, and pretending otherwise would mean inventing a theme system for one window. |
| 2026-08-25 | Installer accent is charcoal, not green | Green primary + green logo + WhatsApp green reads as impersonating WhatsApp. The installer should look like a utility that touches WhatsApp, not like WhatsApp. |
| 2026-08-25 | Installer UI is HTML in WebView2, view model computed in Rust | WebView2 is guaranteed present (WhatsApp is WebView2), it is the only way to hit this look precisely, and keeping every decision in Rust means the page cannot drift into having its own state. |

## Open

- Icon: the bold W is a placeholder that works. The two outline marks the user added (`assets/logo/WhatsForge-Outline-*.svg`) are the real candidate — the *active* one is already single-colour and could become a `currentColor` rail icon; the *inactive* one has the dark app background traced into it and needs the background paths removed first. Decide after seeing both at 20px against the live rail.
- Settings panel surfaces are all still unbuilt; the rail entry currently opens nothing.

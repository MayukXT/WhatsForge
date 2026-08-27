# Safety

Honest version: your WhatsApp account is worth more than any feature in this repository. This page explains what the real risks are, and what WhatsForge does structurally — not as advice you have to remember — to keep them small.

## What actually gets WhatsApp accounts banned

Looking at what is publicly documented about WhatsApp enforcement, restrictions come from three places:

1. **Unofficial clients.** Modified builds of the app, and libraries that speak WhatsApp's protocol themselves, are fingerprinted and banned. This is the source of almost every ban story you will read.
2. **Automated or bulk messaging.** Unsolicited sends, blasts, scripted replies, mass group joins. Detected from behaviour, regardless of what software you use.
3. **Reports from other people.** Enough blocks and reports and enforcement follows anyway.

## Where WhatsForge sits

WhatsForge is not a client. WhatsApp's own signed application does every network operation, exactly as shipped. WhatsForge changes what the already-running interface does, inside your own machine. Nothing about the client identity, the version handshake, or the traffic WhatsApp sees is ours.

That places the baseline well below a modified app. It is not zero, and the honest statement is this: **the residual risk comes from what plugins do, not from WhatsForge existing.**

## What the design enforces

**No protocol involvement.** WhatsForge never builds, signs or sends WhatsApp protocol messages, and never talks to WhatsApp's servers itself. It only calls code the page already calls.

**Nothing WhatsApp ships is altered.** Not the installed package, not files on disk, not the JavaScript or CSS the servers send. WhatsApp's integrity verification continues to pass, which is both the point and a useful signal — if it ever stopped passing, that would be a bug.

**Sending is a permission, not an assumption.** No first-party plugin requests `messages:send`, and no shipped plugin calls WhatsApp's outgoing message action. The permission remains a separate high-risk surface that requires review before it is added.

**Risk is visible.** Every plugin shows a level — safe, caution, or risky — computed from declared permissions plus an explicit account-risk marker. The marker can only raise the warning: ghost mode is critical/high-risk, and local media/pin exceptions are caution-level.

**No pretending to WhatsApp's servers.** Features like hiding read receipts or online status are implemented only where WhatsApp itself supports suppressing that signal. Faking it locally while the server believes otherwise creates inconsistencies that are both detectable and user-hostile, so those features are not shipped.

**Failure contained.** Every hook catches its own errors. A plugin that misbehaves turns itself off; it does not break WhatsApp and does not generate error reports on WhatsApp's side.

**Compatibility gating.** Plugins that depend on private WhatsApp modules run a side-effect-free capability probe first. If an export or required shape is missing, the plugin stays installed with its settings intact but remains inert and the panel reports why. This is capability gating, not a promise that an unknown future WhatsApp build is supported.

**Settings recovery.** The local settings store keeps a last-good snapshot before each write. If a WebView/storage interruption or malformed state is encountered, the store restores that snapshot automatically; the panel's explicit export remains the portable backup.

**Local only.** No telemetry, no analytics, no crash reporting, no accounts. A plugin that wants network access must name the host it will contact, and you see it.

## What will not be accepted

Regardless of demand: bulk senders, broadcast tools, scheduled or automatic replies without a per-message user action, anything that re-requests content a sender deleted, and anything that runs multiple accounts or clones a session. These map directly onto the behaviours that get accounts banned.

## Your part

- Try WhatsForge on a spare number first if you can.
- Read the permissions before enabling a plugin.
- Be sceptical of third-party plugins. They run with the same access as the app.
- If something behaves oddly, disable WhatsForge from the panel and restart WhatsApp.

No guarantees are offered. See [LICENSE](../LICENSE).

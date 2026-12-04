# Safety

WhatsForge runs inside the official WhatsApp Desktop page. It does not replace WhatsApp's protocol implementation or change files in the installed WhatsApp package. Runtime modifications can still affect account behaviour, break after updates, and conflict with WhatsApp's terms. There is no measured account-safety guarantee.

## Current boundaries

- **Original resources stay intact.** The loader registers a document-start script through the local WebView2 debugging channel. It does not rewrite served JavaScript/CSS or add script elements to the page.
- **No automated message sending.** Core exposes no bulk or automated message-sending API. `Bypass ACP` declares `messages:send` solely because removing local ACP gates keeps WhatsApp's native forward action enabled inside ACP chats; no plugin sends messages automatically. Ghost Mode can suppress or manually send read receipts and change presence behaviour; this is labelled separately.
- **Visible permissions.** Risk labels come from declared permissions plus an account-risk marker that can only raise the warning. Declarations are not a sandbox: compiled plugins share access to the page. Review third-party source before building it.
- **Contained failures.** Core cleans up failed startup, guards callbacks registered through its helpers, and falls through when a hook wrapper fails. Exceptions from WhatsApp's own functions propagate normally. These protections cannot isolate arbitrary JavaScript or unmanaged async work.
- **Capability checks.** Missing required modules defer startup until later registrations; incompatible exports keep the plugin inactive with its settings intact. This does not certify an unknown WhatsApp version.
- **Bounded startup reloads.** The resident loader waits for page readiness and attempts at most one recovery reload per page target and core build during its session. Repeated attach failures cannot keep reloading the same page. Logs explain when a manual restart is needed.
- **Local data & update checks.** Settings, preferences, Focus schedules/sessions, and uploaded audio stay locally under `%LOCALAPPDATA%\WhatsForge\state\` (with a backup copy mirrored into `localStorage`), Anti-Revoke archives live under `%LOCALAPPDATA%\WhatsForge\rewind\` and IndexedDB, and custom plugins live in `%LOCALAPPDATA%\WhatsForge\plugins\`. There is no telemetry or cloud account. Update checks fetch `version.json` / GitHub Releases metadata over HTTPS, Discord Presence communicates strictly over the local machine's Discord IPC pipe without sharing phone numbers, and opening external links makes ordinary network requests.

The master switch stops plugins. It leaves appearance and the settings panel available; it is not an uninstall switch. Use the native installer to remove the loader and its Windows policy settings.

## Plugin limitations

AntiRevoke can retain only content observed locally; it cannot recover messages deleted before observation. Media downloads cannot recreate missing View Once media or defeat server expiry. Pin-limit changes can be rejected by WhatsApp or fail to sync. Bypass ACP removes local UI restrictions only: it keeps Chat Info privacy indicators intact, does not change shared chat settings, and cannot recover media or messages that are unavailable locally. Focus uses the current Windows hybrid notification and incoming-call hooks; compatibility and native delivery still need verification after client updates.

Ghost's local reading ledger stores message identifiers and reading anchors on this device, separately from WhatsApp receipts. Green means unseen locally; amber means locally read with receipts held. Observation does not send receipts. The manual action and optional mark-on-send behavior do. Settings backups/reset cover portable preferences, not this ledger, captured history, or uploaded sound bytes; those remain on the device.

## Using and testing

Use a spare account with synthetic contacts for behavioural tests. Keep exported settings before changing builds. Disable a misbehaving plugin and report the WhatsForge version, build ID, and capability error; do not include chat contents, phone numbers, tokens, or browser profile files.

Unsolicited bulk messaging and session cloning are outside the project's scope. No guarantees are offered. See [LICENSE](../LICENSE).

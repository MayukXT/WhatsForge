import { definePlugin } from "@whatsforge/core";
import { canonicalMessageId, createChatMessageIndex } from "../shared/message-model";
import { isMessageBubble, serializeKey } from "../shared/safety";
import { isVoiceSpeedControl } from "../shared/surfaces";

/**
 * Voice Note Playback Speed+.
 *
 * Extends voice note playback controls with custom speeds (0.25x to 4.0x with
 * 0.75x, 1.25x, 1.75x, 2.5x, 3.0x) and pitch preservation.
 *
 * Works directly on the underlying HTMLMediaElement playbackRate property with
 * preservesPitch enabled so fast playback does not sound squeaky or distorted.
 */
export default definePlugin({
    id: "audio-speed",
    name: "Voice note playback speed+",
    description: "Play voice notes at custom speeds (0.25x to 4x) with pitch preservation.",
    authors: ["WhatsForge"],
    version: "1.1.0",
    category: "media",
    tags: ["audio", "voice notes", "speed", "playback", "pitch"],
    searchTerms: ["speed", "playback", "faster", "slower", "voice message", "pitch", "audio speed"],
    permissions: ["ui"],

    settings: {
        rate: {
            type: "slider",
            label: "Default playback speed",
            hint: "Applies when voice notes start playing. Click their existing speed button to change it.",
            default: 1.25,
            min: 0.25,
            max: 4,
            step: 0.25,
            unit: "x"
        },
        preservePitch: {
            type: "boolean",
            label: "Keep voices sounding natural (Preserve pitch)",
            hint: "Keeps pitch natural at higher speeds instead of sounding high-pitched.",
            default: true
        }
    },

    start(ctx) {
        type AudioLike = Pick<
            HTMLMediaElement,
            "playbackRate" | "preservesPitch" | "addEventListener" | "removeEventListener"
        >;
        type Entry = {
            audio: AudioLike;
            refs: number;
            rate: number;
            pitch: boolean;
            applied: number | undefined;
            desired: number;
            released: boolean;
            cleanup: () => void;
        };
        const entries = new Map<string, Entry>();
        const bindings = new WeakSet<object>();
        const controls = new Map<
            HTMLElement,
            {
                id: string;
                text: Text;
                originalText: string;
                originalLabel: string | null;
                appliedText: string;
                appliedLabel: string;
                click: EventListener;
            }
        >();
        let stopped = false;
        let mainObserver: MutationObserver | undefined;
        let observedMain: Element | null = null;
        let scanTimer: ReturnType<typeof setTimeout> | undefined;
        let prefsRef: Record<string, any> | undefined = ctx.module?.("WAWebPttPrefs")?.PttPrefs as
            | Record<string, any>
            | undefined;

        const bindAudioStore = (mod: Record<string, unknown> | undefined) => {
            const store = mod?.MsgAudioStore as Record<string, unknown> | undefined;
            if (!store || typeof store.acquireAudio !== "function" || bindings.has(store)) return;
            ctx.wrap(
                store,
                "acquireAudio",
                (original, ...args) => {
                    const handle = original(...args) as
                        | { audio?: AudioLike; dispose?: () => void }
                        | undefined;
                    const id = serializeKey((args[0] as { id?: unknown } | undefined)?.id);
                    if (!id || !handle?.audio || typeof handle.dispose !== "function") return handle;
                    const entry = bind(id, handle.audio);
                    let disposed = false;
                    return {
                        ...handle,
                        dispose: () => {
                            if (!disposed) {
                                disposed = true;
                                if (--entry.refs <= 0) release(id, entry);
                            }
                            handle.dispose!();
                        }
                    };
                },
                "Native voice-note player"
            );
            bindings.add(store);
            ctx.reportFeature?.(
                "Voice-note speed",
                "ready",
                "Use WhatsApp's existing speed button for 0.25× to 4× playback."
            );
        };

        const bindPttPrefs = (mod: Record<string, unknown> | undefined) => {
            const prefs = mod?.PttPrefs as Record<string, any> | undefined;
            if (!prefs) return;
            prefsRef = prefs;
            if (bindings.has(prefs)) return;
            for (const [key, direction, loop] of [
                ["advancePlaybackRateFor", 1, true],
                ["increasePlaybackRateFor", 1, false],
                ["decreasePlaybackRateFor", -1, false]
            ] as const) {
                if (typeof prefs[key] !== "function") continue;
                ctx.wrap(
                    prefs,
                    key,
                    (original, ...args) => {
                        const id = serializeKey(args[0]);
                        const result = original(...args);
                        // Let the host reveal its control and schedule its normal dismissal.
                        // Its persisted rate still stays within the native 1 / 1.5 / 2 enum.
                        if (id) change(id, direction, loop);
                        return result;
                    },
                    "Native voice speed shortcut"
                );
            }
            bindings.add(prefs);
        };

        const scheduleScan = () => {
            if (stopped || scanTimer !== undefined) return;
            scanTimer = setTimeout(() => {
                scanTimer = undefined;
                if (!stopped) scan();
            }, 100);
        };

        const ensureMainObserver = (main: Element | null) => {
            const target = main ?? document.body ?? null;
            if (target === observedMain || typeof MutationObserver === "undefined") return;
            mainObserver?.disconnect();
            observedMain = target;
            if (!target || stopped) return;
            try {
                mainObserver = new MutationObserver(records => {
                    if (stopped) return;
                    if (entries.size === 0 && controls.size === 0) {
                        const relevant = records.some(rec => {
                            if (rec.type === "attributes" && rec.attributeName === "aria-hidden") return true;
                            for (const node of rec.addedNodes) {
                                if (
                                    node instanceof Element &&
                                    (node.tagName === "AUDIO" || node.querySelector("audio"))
                                ) {
                                    return true;
                                }
                            }
                            return false;
                        });
                        if (!relevant) return;
                    }
                    scheduleScan();
                });
                mainObserver.observe(target, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ["aria-hidden"]
                });
            } catch {
                mainObserver = undefined;
            }
        };

        const scan = () => {
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            bindAudioStore(ctx.module?.("WAWebPttMsgAudioStore"));
            bindPttPrefs(ctx.module?.("WAWebPttPrefs"));
            const main = document.querySelector("#main");
            ensureMainObserver(main);

            if (entries.size === 0 && controls.size === 0 && !main?.querySelector("audio")) {
                return;
            }

            const activeChat = (
                ctx.alias("chats") as
                    | { ChatCollection?: { getActive?: () => Record<string, any> } }
                    | undefined
            )?.ChatCollection?.getActive?.();
            const msgIndex = main ? createChatMessageIndex(activeChat) : undefined;
            const current = new Set<HTMLElement>();

            for (const bubble of main?.querySelectorAll<HTMLElement>("div[data-id]") ?? []) {
                if (!isMessageBubble(bubble)) continue;
                const domId = bubble.dataset.id!;
                const id = canonicalMessageId(ctx, domId, activeChat, msgIndex);
                if (!id) continue;
                const media = bubble.querySelector<HTMLMediaElement>("audio");
                if (media && !entries.has(id)) bind(id, media);
                const entry = entries.get(id);
                if (!entry) continue;
                for (const button of bubble.querySelectorAll<HTMLElement>("button, [role='button']")) {
                    if (!isVoiceSpeedControl(button)) continue;
                    const existing = controls.get(button);
                    if (existing && (existing.id !== id || !button.contains(existing.text))) restore(button);
                    if (!controls.has(button)) {
                        const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
                        let text: Text | undefined;
                        while (walker.nextNode()) {
                            if (/^\s*\d+(?:[.,]\d+)?[×x]\s*$/.test(walker.currentNode.textContent ?? "")) {
                                text = walker.currentNode as Text;
                                break;
                            }
                        }
                        if (!text) continue;
                        const click: EventListener = event => {
                            if (
                                stopped ||
                                bubble.dataset.id !== domId ||
                                canonicalMessageId(ctx, domId) !== id ||
                                !isVoiceSpeedControl(button) ||
                                !entries.has(id)
                            )
                                return;
                            event.preventDefault();
                            event.stopImmediatePropagation();
                            prefsRef?.delayClearPlaybackRateControl?.();
                            change(id, 1, true);
                        };
                        controls.set(button, {
                            id,
                            text,
                            originalText: text.nodeValue ?? "",
                            originalLabel: button.getAttribute("aria-label"),
                            appliedText: "",
                            appliedLabel: "",
                            click
                        });
                        button.addEventListener("click", click, true);
                        button.dataset.wfAudioSpeed = "true";
                    }
                    current.add(button);
                }
            }
            for (const button of controls.keys()) if (!current.has(button)) restore(button);
            paint();
            for (const [id, entry] of entries) {
                if (entry.audio instanceof HTMLMediaElement && !entry.audio.isConnected) release(id, entry);
            }
        };
        refreshAudio = () => {
            sessionRate = undefined;
            for (const entry of entries.values()) apply(entry, rate());
            scan();
        };
        ctx.onModule?.("WAWebPttMsgAudioStore", exports => bindAudioStore(exports));
        ctx.onModule?.("WAWebPttPrefs", exports => bindPttPrefs(exports));
        ctx.interval(scan, 1500);
        ctx.listen(
            document,
            "play",
            event => {
                scan();
                for (const entry of entries.values())
                    if ((entry.audio as unknown) === event.target && entry.applied === undefined)
                        apply(entry);
            },
            { capture: true }
        );
        scan();
        ctx.dispose(() => {
            stopped = true;
            if (scanTimer !== undefined) clearTimeout(scanTimer);
            scanTimer = undefined;
            mainObserver?.disconnect();
            mainObserver = undefined;
            observedMain = null;
            for (const [id, entry] of entries) release(id, entry);
            for (const button of controls.keys()) restore(button);
            refreshAudio = undefined;
        });
        let sessionRate: number | undefined;
        const rate = () => sessionRate ?? Math.min(4, Math.max(0.25, Number(ctx.settings.rate) || 1));
        const apply = (entry: Entry, speed = entry.desired) => {
            entry.desired = speed;
            entry.applied = speed;
            entry.audio.preservesPitch = ctx.settings.preservePitch === true;
            if (entry.audio.playbackRate !== speed) entry.audio.playbackRate = speed;
        };
        const paint = () => {
            for (const [button, control] of controls) {
                const entry = entries.get(control.id);
                if (!entry) continue;
                if (control.text.nodeValue !== control.appliedText)
                    control.originalText = control.text.nodeValue ?? "";
                const label = button.getAttribute("aria-label");
                if (label !== control.appliedLabel) control.originalLabel = label;
                control.appliedText = `${entry.desired}×`;
                control.appliedLabel = `Change playback speed, currently ${entry.desired}× (0.25× to 4×)`;
                if (control.text.nodeValue !== control.appliedText)
                    control.text.nodeValue = control.appliedText;
                if (label !== control.appliedLabel) button.setAttribute("aria-label", control.appliedLabel);
            }
        };
        const change = (id: string, direction: number, loop: boolean) => {
            const entry = entries.get(id);
            if (!entry) return false;
            const next = Math.round(entry.desired * 4) + direction;
            const nextSpeed = (loop ? ((next - 1 + 16) % 16) + 1 : Math.max(1, Math.min(16, next))) / 4;
            sessionRate = nextSpeed;
            apply(entry, nextSpeed);
            paint();
            return true;
        };
        const restore = (button: HTMLElement) => {
            const control = controls.get(button);
            if (!control) return;
            button.removeEventListener("click", control.click, true);
            if (control.text.nodeValue === control.appliedText) control.text.nodeValue = control.originalText;
            if (button.getAttribute("aria-label") === control.appliedLabel) {
                if (control.originalLabel === null) button.removeAttribute("aria-label");
                else button.setAttribute("aria-label", control.originalLabel);
            }
            delete button.dataset.wfAudioSpeed;
            controls.delete(button);
        };
        const release = (id: string, entry: Entry) => {
            if (entry.released) return;
            entry.released = true;
            entry.cleanup();
            try {
                if (entry.audio.playbackRate === entry.applied) entry.audio.playbackRate = entry.rate;
                if (entry.audio.preservesPitch === (ctx.settings.preservePitch === true))
                    entry.audio.preservesPitch = entry.pitch;
            } catch {
                /* A host player may have already been disposed. */
            }
            if (entries.get(id) === entry) entries.delete(id);
        };
        const bind = (id: string, audio: AudioLike): Entry => {
            const current = entries.get(id);
            if (current?.audio === audio) {
                current.refs++;
                return current;
            }
            if (current) release(id, current);
            const entry: Entry = {
                audio,
                refs: 1,
                rate: audio.playbackRate,
                pitch: audio.preservesPitch,
                applied: undefined,
                desired: rate(),
                released: false,
                cleanup: () => undefined
            };
            const play = () => {
                if (!stopped) apply(entry);
            };
            const changed = () => {
                // WhatsApp reapplies its three-value preference on resume and in React effects.
                // Keep its enum valid; the extended rate belongs to this player only.
                if (!stopped && entry.applied !== undefined && audio.playbackRate !== entry.applied) {
                    entry.rate = audio.playbackRate;
                    apply(entry);
                }
            };
            audio.addEventListener("play", play);
            audio.addEventListener("playing", play);
            audio.addEventListener("ratechange", changed);
            entry.cleanup = () => {
                audio.removeEventListener("play", play);
                audio.removeEventListener("playing", play);
                audio.removeEventListener("ratechange", changed);
            };
            entries.set(id, entry);
            return entry;
        };
    },

    settingsChanged(_ctx) {
        refreshAudio?.();
    }
});

let refreshAudio: (() => void) | undefined;

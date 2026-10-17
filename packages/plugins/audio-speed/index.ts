import { definePlugin } from "@whatsforge/core";
import { isMessageBubble, serializeKey } from "../shared/safety";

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
            hint: "Applies to voice notes and video messages as they start playing.",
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
            released: boolean;
            cleanup: () => void;
        };
        const entries = new Map<string, Entry>();
        const bindings = new WeakSet<object>();
        let stopped = false;
        const rate = () => Math.min(4, Math.max(0.25, Number(ctx.settings.rate) || 1));
        const apply = (entry: Entry, speed = rate()) => {
            entry.applied = speed;
            entry.audio.preservesPitch = ctx.settings.preservePitch === true;
            entry.audio.playbackRate = speed;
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
                released: false,
                cleanup: () => undefined
            };
            const play = () => {
                if (!stopped && entry.applied === undefined) apply(entry);
            };
            const changed = () => {
                // Accept native speed changes. Polling must never overwrite them.
                if (audio.playbackRate !== entry.applied) {
                    entry.rate = audio.playbackRate;
                    entry.applied = audio.playbackRate;
                }
            };
            audio.addEventListener("play", play);
            audio.addEventListener("ratechange", changed);
            entry.cleanup = () => {
                audio.removeEventListener("play", play);
                audio.removeEventListener("ratechange", changed);
            };
            entries.set(id, entry);
            return entry;
        };
        const scan = () => {
            const store = ctx.module?.("WAWebPttMsgAudioStore")?.MsgAudioStore as
                | Record<string, unknown>
                | undefined;
            if (store && typeof store.acquireAudio === "function" && !bindings.has(store)) {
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
                    "Attached to WhatsApp's voice-note player; use the inline speed selector."
                );
            }
            const main = document.querySelector("#main");
            if (!main) return;
            for (const bubble of main.querySelectorAll<HTMLElement>("div[data-id]")) {
                if (!isMessageBubble(bubble)) continue;
                const id = bubble.dataset.id!;
                const media = bubble.querySelector<HTMLMediaElement>("audio, video");
                if (media && !entries.has(id)) bind(id, media);
                const entry = entries.get(id);
                let select = bubble.querySelector<HTMLSelectElement>(".wf-audio-rate");
                if (!entry) {
                    select?.remove();
                    continue;
                }
                if (select && select.dataset.messageId !== id) {
                    select.remove();
                    select = null;
                }
                if (!select) {
                    const host = bubble.querySelector(
                        "[data-testid*='msg-meta'], [data-testid*='message-meta']"
                    );
                    if (!host) continue;
                    select = document.createElement("select");
                    select.className = "wf-audio-rate";
                    select.dataset.messageId = id;
                    select.setAttribute("aria-label", "Playback speed for this message");
                    for (let speed = 0.25; speed <= 4; speed += 0.25) {
                        const option = document.createElement("option");
                        option.value = String(speed);
                        option.textContent = `${speed}×`;
                        select.append(option);
                    }
                    const control = select;
                    control.addEventListener("click", event => event.stopPropagation());
                    control.addEventListener("change", event => {
                        event.stopPropagation();
                        const current = entries.get(id);
                        if (bubble.dataset.id === id && current) apply(current, Number(control.value));
                    });
                    host.append(select);
                }
                select.value = String(entry.applied === undefined ? rate() : entry.audio.playbackRate);
            }
            for (const [id, entry] of entries) {
                if (entry.audio instanceof HTMLMediaElement && !entry.audio.isConnected) release(id, entry);
            }
        };
        refreshAudio = () => {
            for (const entry of entries.values()) apply(entry);
            scan();
        };
        ctx.interval(scan, 800);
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
        ctx.style(
            `.wf-audio-rate { margin-inline-start:6px; max-width:64px; border:0; border-radius:6px; padding:2px; font:inherit; color:var(--text-secondary,#8696a0); background:var(--background-default,#202c33); } .wf-audio-rate:focus-visible { outline:2px solid var(--primary,#25d366); outline-offset:2px; }`
        );
        scan();
        ctx.dispose(() => {
            stopped = true;
            for (const [id, entry] of entries) release(id, entry);
            document.querySelectorAll(".wf-audio-rate").forEach(control => {
                control.remove();
            });
            refreshAudio = undefined;
        });
    },

    settingsChanged(_ctx) {
        refreshAudio?.();
    }
});

let refreshAudio: (() => void) | undefined;

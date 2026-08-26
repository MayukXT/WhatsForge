import { definePlugin } from "@whatsforge/core";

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
        const touched = new Map<HTMLMediaElement, { rate: number; preservesPitch: boolean }>();
        const boundedRate = () => {
            const requested = Number(ctx.settings.rate);
            return Number.isFinite(requested) ? Math.min(4, Math.max(0.25, requested)) : 1;
        };
        const applyTo = (audio: HTMLMediaElement) => {
            if (!touched.has(audio)) {
                touched.set(audio, { rate: audio.playbackRate, preservesPitch: audio.preservesPitch });
            }
            try {
                audio.preservesPitch = ctx.settings.preservePitch === true;
                audio.playbackRate = boundedRate();
            } catch {
                // A media element can be torn down between the event and this
                // assignment. It must never affect WhatsApp's event loop.
            }
        };

        const playing = new Set<HTMLMediaElement>();
        const refresh = () => {
            for (const media of playing) {
                if (media.isConnected && !media.paused) applyTo(media);
                else playing.delete(media);
            }
        };
        refreshAudio = refresh;

        ctx.listen(
            document,
            "play",
            event => {
                const target = event.target;
                if (!(target instanceof HTMLAudioElement) && !(target instanceof HTMLVideoElement)) return;
                if (!target.closest("#main")) return;
                playing.add(target);
                applyTo(target);
            },
            { capture: true }
        );

        ctx.listen(
            document,
            "pause",
            event => {
                const target = event.target;
                if (target instanceof HTMLMediaElement) playing.delete(target);
            },
            { capture: true }
        );

        ctx.interval(() => {
            refresh();
        }, 1000);

        ctx.dispose(() => {
            for (const [media, state] of touched) {
                if (!media.isConnected) continue;
                try {
                    media.playbackRate = state.rate;
                    media.preservesPitch = state.preservesPitch;
                } catch {
                    // The element may have been removed during teardown.
                }
            }
            playing.clear();
            touched.clear();
            if (refreshAudio === refresh) refreshAudio = undefined;
        });
    },

    settingsChanged(_ctx) {
        refreshAudio?.();
    }
});

let refreshAudio: (() => void) | undefined;

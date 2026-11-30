import {
    definePlugin,
    isRecentIncoming,
    notificationsBlocked,
    notifyHostStateChanged,
    onNotificationPolicyChange,
    type PluginContext,
    SCOPE_OPTIONS
} from "@whatsforge/core";
import { closeDialog, openDialog } from "../shared/dialog";
import { jidLookupValue } from "../shared/identity";
import { watchModules } from "../shared/modules";
import { jidOf, safeJid, serializeKey } from "../shared/safety";
import { decodeSound, MAX_SOUND_BYTES, type SoundAsset, SoundAssets } from "./assets";
import { hookNativeTonePicker } from "./native-tone";

/**
 * Custom notification sounds.
 *
 * Assign a chime globally or per contact, from WhatsApp's own Contact Info drawer.
 *
 * Presets are synthesized; uploaded MP3/WAV bytes stay in a bounded local library.
 */
export default definePlugin({
    id: "sound-board",
    name: "Custom notification sounds",
    description: "Assign custom notification chimes per contact or globally.",
    authors: ["WhatsForge"],
    version: "1.1.0",
    category: "utility",
    tags: ["sound", "notifications", "audio", "chime", "soundboard"],
    searchTerms: ["sound", "notification sound", "custom chime", "ringtone", "audio alert", "custom sound"],
    // messages:read because the trigger is "a message arrived" — it used to listen
    // on WA-JS's global, which WhatsForge never loads, so it never made a sound.
    permissions: ["ui", "messages:read"],

    settings: {
        globalSound: {
            type: "select",
            label: "Default notification chime",
            default: "marimba",
            hint: "Manage uploads from any chat's Notification sound dialog. Uploaded files stay on this device.",
            choices: [
                { value: "uploaded", label: "Uploaded sound (saved default)" },
                { value: "whatsapp-default", label: "WhatsApp's own sound" },
                { value: "marimba", label: "Marimba — warm, two notes" },
                { value: "pop", label: "Pop — short and bright" },
                { value: "bell", label: "Bell — glassy, long tail" },
                { value: "pulse", label: "Pulse — soft electronic" },
                { value: "harp", label: "Harp — quiet arpeggio" }
            ]
        },
        volume: {
            type: "slider",
            label: "Notification volume",
            default: 70,
            min: 10,
            max: 100,
            step: 5,
            unit: "%"
        },
        soundInActiveChat: {
            type: "boolean",
            label: "Play for the chat I'm looking at",
            hint: "Off means only chats you are not currently reading make a sound.",
            default: false
        },
        ...SCOPE_OPTIONS
    },

    start(ctx) {
        const library = new SoundAssets();
        soundLibrary = library;
        void library
            .list()
            .then(async assets => {
                for (const asset of assets) {
                    if (soundLibrary !== library) return;
                    savedSounds.set(asset.id, asset);
                    try {
                        const buffer = await decodeSound(asset.bytes);
                        if (soundLibrary === library) decodedSounds.set(asset.id, buffer);
                    } catch {
                        ctx.reportFeature?.(
                            "Uploaded sounds",
                            "degraded",
                            "A saved sound could not be decoded; choose another sound."
                        );
                    }
                }
            })
            .catch(() =>
                ctx.reportFeature?.("Uploaded sounds", "degraded", "Local sound storage is unavailable.")
            );
        ctx.dispose(() => {
            library.close();
            if (soundLibrary === library) {
                soundLibrary = undefined;
                savedSounds.clear();
                decodedSounds.clear();
            }
        });
        hookIncomingMessageSound(ctx);
        const unlockOnGesture = () => {
            const engine = ensureAudio();
            if (engine?.ctx.state === "suspended") {
                void engine.ctx.resume().catch(() => undefined);
            }
        };
        if (typeof document !== "undefined") {
            ctx.listen(document, "pointerdown", unlockOnGesture, { once: true, capture: true });
            ctx.listen(document, "keydown", unlockOnGesture, { once: true, capture: true });
        }
        ctx.dispose(
            onNotificationPolicyChange(() => {
                if (notificationsBlocked()) closeAudio();
            })
        );
        hookContactSoundSettings(ctx);
        injectStyles(ctx);
        ctx.dispose(closeAudio);
        ctx.dispose(() => {
            closeDialog(activeSoundModal);
            activeSoundModal = null;
        });
    }
});

const SOUND_STORAGE_KEY = "whatsforge.custom_sounds";
const GLOBAL_SOUND_STORAGE_KEY = "whatsforge.global_sound";
const LEGACY_GLOBAL_SOUND_KEY = "default@whatsforge.local";
const MAX_CHAT_SOUND_PREFS = 5_000;
let soundLibrary: SoundAssets | undefined;
const savedSounds = new Map<string, SoundAsset>();
const decodedSounds = new Map<string, AudioBuffer>();
const validSound = (sound: string) =>
    /^(whatsapp-default|marimba|pop|bell|pulse|harp|asset:[a-z0-9-]+)$/.test(sound);
const defaultSound = (ctx: PluginContext) =>
    ctx.settings.globalSound === "uploaded"
        ? getGlobalUploadedSound() || "whatsapp-default"
        : String(ctx.settings.globalSound || "marimba");
let activeSoundModal: HTMLElement | null = null;

function getGlobalUploadedSound(): string {
    try {
        const direct = localStorage.getItem(GLOBAL_SOUND_STORAGE_KEY);
        if (direct && validSound(direct)) return direct;
        const legacy = JSON.parse(localStorage.getItem(SOUND_STORAGE_KEY) || "{}") as Record<string, unknown>;
        const legacyVal = legacy?.[LEGACY_GLOBAL_SOUND_KEY];
        return typeof legacyVal === "string" && validSound(legacyVal) ? legacyVal : "";
    } catch {
        return "";
    }
}

function saveGlobalUploadedSound(sound: string): void {
    if (sound && !validSound(sound)) throw Error("Choose a valid notification sound.");
    if (sound) localStorage.setItem(GLOBAL_SOUND_STORAGE_KEY, sound);
    else localStorage.removeItem(GLOBAL_SOUND_STORAGE_KEY);
    const list = getContactSounds();
    if (LEGACY_GLOBAL_SOUND_KEY in list) {
        delete list[LEGACY_GLOBAL_SOUND_KEY];
        localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify(list));
    }
    notifyHostStateChanged(true);
}

function getContactSounds(): Record<string, string> {
    try {
        const value = JSON.parse(localStorage.getItem(SOUND_STORAGE_KEY) || "{}");
        if (!value || typeof value !== "object" || Array.isArray(value)) return {};
        return Object.entries(value)
            .slice(0, MAX_CHAT_SOUND_PREFS)
            .reduce<Record<string, string>>((out, [jid, sound]) => {
                if (
                    jid !== LEGACY_GLOBAL_SOUND_KEY &&
                    safeJid(jid) &&
                    typeof sound === "string" &&
                    validSound(sound)
                ) {
                    out[jid] = sound;
                }
                return out;
            }, {});
    } catch {
        return {};
    }
}

function saveContactSound(jid: string, sound: string): void {
    if (!safeJid(jid) || (sound && !validSound(sound))) throw Error("Choose a valid notification sound.");
    const list = getContactSounds();
    if (sound) list[jid] = sound;
    else delete list[jid];
    if (Object.keys(list).length > MAX_CHAT_SOUND_PREFS)
        throw Error(
            `The sound preference limit is ${MAX_CHAT_SOUND_PREFS.toLocaleString()} chats. Clear an unused preference first.`
        );
    localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify(list));
    notifyHostStateChanged(true);
}

/* =========================================================================
   Synthesis
   ========================================================================= */

/**
 * One AudioContext for the life of the plugin.
 *
 * There used to be a `new AudioContext()` per notification, which is a real bug
 * and not just waste: Chromium caps concurrent contexts at six, so the seventh
 * notification threw and every notification after it was silent.
 */
let audio: AudioContext | undefined;
let master: GainNode | undefined;
let lastPlayed = 0;

function ensureAudio(): { ctx: AudioContext; out: GainNode } | undefined {
    try {
        return openAudio();
    } catch {
        return undefined;
    }
}

function openAudio(): { ctx: AudioContext; out: GainNode } | undefined {
    const Ctor =
        typeof AudioContext !== "undefined"
            ? AudioContext
            : (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return undefined;

    if (!audio || audio.state === "closed") {
        audio = new Ctor();
        master = undefined;
    }
    // A suspended context must never suppress the native notification sound.
    if (audio.state === "suspended") void audio.resume().catch(() => undefined);

    if (!master) {
        master = audio.createGain();
        // A gentle shelf off the top: pure sine partials above ~7kHz read as hiss
        // through laptop speakers, and this is the difference between "chime" and
        // "notification beep".
        const tame = audio.createBiquadFilter();
        tame.type = "lowpass";
        tame.frequency.value = 7200;
        tame.Q.value = 0.4;
        master.connect(tame);
        tame.connect(audio.destination);
    }
    return { ctx: audio, out: master };
}

function closeAudio(): void {
    master = undefined;
    const open = audio;
    audio = undefined;
    if (open && open.state !== "closed") void open.close().catch(() => undefined);
}

interface Partial {
    /** Multiple of the fundamental. Non-integers are what make a bell a bell. */
    ratio: number;
    /** Relative level, before the master gain. */
    gain: number;
    /** Seconds to fall to silence. Higher partials should die first. */
    decay: number;
    type?: OscillatorType;
}

/**
 * Plays one note as a stack of partials with a percussive envelope.
 *
 * Two things here do most of the work. Real instruments are a fundamental plus
 * quieter overtones at instrument-specific ratios — a marimba's strong fourth
 * partial, a bell's deliberately inharmonic 2.76 — and a single oscillator has
 * none of that, which is why one sine wave always sounds like a test tone. And
 * the envelope is a 4ms attack into an exponential decay, because anything
 * slower reads as a synth pad rather than as something being struck.
 */
function voice(
    ctx: AudioContext,
    out: GainNode,
    at: number,
    frequency: number,
    level: number,
    partials: readonly Partial[]
): void {
    for (const partial of partials) {
        const osc = ctx.createOscillator();
        osc.type = partial.type ?? "sine";
        osc.frequency.value = frequency * partial.ratio;

        // A few cents of detune per partial. Perfectly locked harmonics sound
        // synthetic; a little disagreement is what "acoustic" is.
        osc.detune.value = ((partial.ratio * 7) % 11) - 5;

        const env = ctx.createGain();
        const peak = Math.max(0.0001, level * partial.gain);
        env.gain.setValueAtTime(0.0001, at);
        env.gain.exponentialRampToValueAtTime(peak, at + 0.004);
        env.gain.exponentialRampToValueAtTime(0.0001, at + partial.decay);

        osc.connect(env);
        env.connect(out);
        osc.start(at);
        osc.stop(at + partial.decay + 0.02);
    }
}

/** Marimba: fundamental with the strong two-octave partial that defines the bar. */
const MARIMBA: readonly Partial[] = [
    { ratio: 1, gain: 1, decay: 0.5 },
    { ratio: 3.99, gain: 0.32, decay: 0.28 },
    { ratio: 9.2, gain: 0.1, decay: 0.14 }
];

/** Tubular bell ratios. Inharmonic on purpose — that is the shimmer. */
const BELL: readonly Partial[] = [
    { ratio: 0.5, gain: 0.5, decay: 1.9 },
    { ratio: 1, gain: 1, decay: 1.7 },
    { ratio: 2.76, gain: 0.4, decay: 1.1 },
    { ratio: 5.4, gain: 0.16, decay: 0.6 },
    { ratio: 8.93, gain: 0.07, decay: 0.32 }
];

const POP: readonly Partial[] = [
    { ratio: 1, gain: 1, decay: 0.17, type: "triangle" },
    { ratio: 2, gain: 0.3, decay: 0.1 },
    { ratio: 3, gain: 0.12, decay: 0.06 }
];

const PULSE: readonly Partial[] = [
    { ratio: 1, gain: 0.9, decay: 0.22, type: "sine" },
    { ratio: 1.5, gain: 0.35, decay: 0.16, type: "triangle" },
    { ratio: 4, gain: 0.08, decay: 0.08 }
];

const HARP: readonly Partial[] = [
    { ratio: 1, gain: 1, decay: 0.9 },
    { ratio: 2, gain: 0.28, decay: 0.5 },
    { ratio: 3, gain: 0.12, decay: 0.3 },
    { ratio: 5, gain: 0.05, decay: 0.16 }
];

/** Note names would be nicer; frequencies keep it dependency-free. */
const D5 = 587.33;
const A5 = 880.0;
const F5 = 698.46;
const C6 = 1046.5;
const E5 = 659.25;
const A4 = 440.0;

/** Each chime as a short motif: frequency, offset in seconds, relative level. */
const CHIMES: Record<string, { partials: readonly Partial[]; notes: readonly [number, number, number][] }> = {
    // Rising major sixth. Two notes read as "something happened"; one reads as a beep.
    marimba: {
        partials: MARIMBA,
        notes: [
            [D5, 0, 0.9],
            [A5, 0.075, 0.75]
        ]
    },
    pop: {
        partials: POP,
        notes: [
            [A5, 0, 0.75],
            [C6, 0.045, 0.5]
        ]
    },
    bell: { partials: BELL, notes: [[F5, 0, 0.42]] },
    pulse: {
        partials: PULSE,
        notes: [
            [E5, 0, 0.6],
            [E5, 0.11, 0.34]
        ]
    },
    // Quiet enough to sit under a conversation.
    harp: {
        partials: HARP,
        notes: [
            [A4, 0, 0.5],
            [E5, 0.055, 0.42],
            [C6, 0.11, 0.3]
        ]
    }
};

export function playChime(type: string, volumePercent: number): void {
    if (type === "whatsapp-default") return;
    const chime = CHIMES[type];
    const buffer = decodedSounds.get(type);
    if (!chime && !buffer) return;

    // A burst of messages should not stack into a chord.
    const now = Date.now();
    if (now - lastPlayed < 220) return;
    lastPlayed = now;

    const engine = ensureAudio();
    if (engine?.ctx.state !== "running") return;

    try {
        const level = Math.min(1, Math.max(0.05, volumePercent / 100)) * 0.42;
        const start = engine.ctx.currentTime + 0.01;
        if (buffer) {
            const source = engine.ctx.createBufferSource();
            const gain = engine.ctx.createGain();
            source.buffer = buffer;
            gain.gain.value = Math.min(1, Math.max(0, volumePercent / 100));
            source.connect(gain);
            gain.connect(engine.out);
            source.onended = () => {
                source.disconnect();
                gain.disconnect();
            };
            source.start(start);
            return;
        }
        for (const [frequency, offset, noteLevel] of chime!.notes) {
            voice(engine.ctx, engine.out, start + offset, frequency, level * noteLevel, chime!.partials);
        }
    } catch (err) {
        // A dead AudioContext must not stop WhatsApp delivering the message.
        void err;
    }
}

/* =========================================================================
   Triggers and UI
   ========================================================================= */

function activeChatJid(ctx: PluginContext): string {
    const chats = ctx.alias("chats");
    const collection = (chats as Record<string, unknown> | undefined)?.ChatCollection;
    const current = (collection as { getActive?: () => Record<string, unknown> } | undefined)?.getActive?.();
    return jidOf(current?.id) || jidOf(current);
}

function hookIncomingMessageSound(ctx: PluginContext): void {
    const started = Date.now();
    const bound = new WeakSet<object>();
    let replacingTone = 0;
    let playbackIssue = false;
    watchModules(
        ctx,
        [
            "WAWebWindowsNotificationHelpers",
            "WAWebWindowsNotificationSettingsHelpers",
            "WAWebNotificationHelpers"
        ],
        modules => {
            const windows = modules.get("WAWebWindowsNotificationHelpers");
            const tones = modules.get("WAWebWindowsNotificationSettingsHelpers");
            const helpers = modules.get("WAWebNotificationHelpers");
            if (
                !windows ||
                typeof windows.showMessageNotification !== "function" ||
                !tones ||
                typeof tones.isCustomNotificationTonesEnabled !== "function" ||
                typeof helpers?.shouldPlaySoundGranular !== "function"
            ) {
                ctx.reportFeature?.(
                    "Custom notification playback",
                    "waiting",
                    "Waiting for native alert eligibility and sound replacement support."
                );
                return;
            }
            if (!bound.has(tones)) {
                const installed = ctx.wrap(tones, "isCustomNotificationTonesEnabled", (original, ...args) =>
                    replacingTone ? true : original(...args)
                );
                if (installed === false) {
                    ctx.reportFeature?.(
                        "Custom notification playback",
                        "unsupported",
                        "WhatsApp refused the native tone hook."
                    );
                    return;
                }
                bound.add(tones);
            }
            if (!bound.has(windows)) {
                const installed = ctx.wrap(
                    windows,
                    "showMessageNotification",
                    (original, ...args) => {
                        const event = args[0] as Record<string, any> | undefined;
                        const chat = event?.chat;
                        const jid = jidOf(chat?.id);
                        const key = String(event?.key ?? "");
                        const msg = key.startsWith("msg:")
                            ? (ctx.alias("messages") as any)?.MsgCollection?.get?.(key.slice(4))
                            : undefined;
                        if (
                            notificationsBlocked() ||
                            !event ||
                            !chat ||
                            !jid ||
                            !msg ||
                            event.suppressBanner ||
                            msg.id?.fromMe === true ||
                            serializeKey(msg.id).startsWith("true_") ||
                            !isRecentIncoming(msg, started) ||
                            !ctx.inScope(chat) ||
                            (ctx.settings.soundInActiveChat !== true && jid === activeChatJid(ctx)) ||
                            !(helpers.shouldPlaySoundGranular as (chat: unknown) => boolean)(chat)
                        )
                            return original(...args);
                        const chosen = jidLookupValue(ctx, jid, getContactSounds()) || defaultSound(ctx);
                        if (chosen === "whatsapp-default") return original(...args);
                        if (
                            (!CHIMES[chosen] && !decodedSounds.has(chosen)) ||
                            ensureAudio()?.ctx.state !== "running"
                        ) {
                            playbackIssue = true;
                            ctx.reportFeature?.(
                                "Custom notification playback",
                                "degraded",
                                "Custom sound is not ready. The native sound remains enabled; preview a sound to enable audio."
                            );
                            return original(...args);
                        }
                        // This host function is synchronous and reads only chat.toneId.
                        // Use a temporary view; never mutate the stored chat preference.
                        playbackIssue = false;
                        const silentChat = Object.create(chat, { toneId: { value: 0 } });
                        replacingTone++;
                        try {
                            const result = original({ ...event, chat: silentChat }, ...args.slice(1));
                            if (!notificationsBlocked()) playChime(chosen, Number(ctx.settings.volume) || 70);
                            return result;
                        } finally {
                            replacingTone--;
                        }
                    },
                    "Replace eligible native message chime"
                );
                if (installed === false) {
                    ctx.reportFeature?.(
                        "Custom notification playback",
                        "unsupported",
                        "WhatsApp refused the native alert hook."
                    );
                    return;
                }
                bound.add(windows);
            }
            if (!playbackIssue)
                ctx.reportFeature?.(
                    "Custom notification playback",
                    "ready",
                    "Uses native alert eligibility and replaces the Windows chime; Focus takes priority."
                );
        }
    );
}

function hookContactSoundSettings(ctx: PluginContext): void {
    hookNativeTonePicker(ctx, {
        label: jid => {
            const sound = jidLookupValue(ctx, jid, getContactSounds());
            if (!sound || sound === "whatsapp-default") return undefined;
            return savedSounds.get(sound)?.name || `Custom: ${sound}`;
        },
        open: jid => openSoundPickerModal(ctx, jid),
        native: jid => {
            try {
                saveContactSound(jid, "whatsapp-default");
            } catch (error) {
                ctx.reportFeature?.(
                    "Notification sound settings",
                    "degraded",
                    error instanceof Error ? error.message : "Could not update chat sound."
                );
            }
        }
    });
}

function openSoundPickerModal(ctx: PluginContext, jid: string): void {
    closeDialog(activeSoundModal);
    const library = soundLibrary;
    const backdrop = document.createElement("div");
    backdrop.className = "wf-sb-backdrop";
    backdrop.innerHTML = `
        <div class="wf-sb-modal">
            <div class="wf-sb-header"><h3>Notification sound</h3><button type="button" class="wf-sb-close" aria-label="Close">&#10005;</button></div>
            <div class="wf-sb-body">
                <label>Apply to <select class="wf-sound-target"><option value="chat">This chat</option><option value="default">Uploaded default for all chats</option></select></label>
                <div class="wf-sound-options"></div>
                <label>Upload audio (MP3, WAV, OGG, M4A, WebM — up to 10 MB, 15 seconds)<input class="wf-sound-upload" type="file" accept="audio/*,.mp3,.wav,.ogg,.m4a,.opus,.webm" /></label>
                <p class="wf-sound-hint">Files stay on this device and are excluded from settings backups.</p>
                <div class="wf-sound-preview"><button type="button" class="wf-sound-play">Preview</button> <button type="button" class="wf-sound-stop">Stop</button> <button type="button" class="wf-sound-delete">Delete selected upload</button></div>
                <p class="wf-sound-result" role="status" aria-live="polite"></p>
            </div>
            <div class="wf-sb-actions"><button type="button" class="wf-sb-btn-cancel">Cancel</button><button type="button" class="wf-sb-btn-save">Save</button></div>
        </div>`;
    const target = backdrop.querySelector<HTMLSelectElement>(".wf-sound-target")!;
    const result = backdrop.querySelector<HTMLElement>(".wf-sound-result")!;
    const options = backdrop.querySelector<HTMLElement>(".wf-sound-options")!;
    const selected = () => options.querySelector<HTMLInputElement>("input:checked")?.value || "global";
    const currentChoice = () =>
        target.value === "default"
            ? getGlobalUploadedSound() || "global"
            : jidLookupValue(ctx, jid, getContactSounds()) || "global";
    const render = (choice = currentChoice()) => {
        options.replaceChildren();
        const presets: [string, string][] =
            target.value === "default"
                ? [["global", "Clear uploaded default"]]
                : [
                      ["global", "Use default chime"],
                      ["whatsapp-default", "WhatsApp's own sound"],
                      ["marimba", "Marimba"],
                      ["pop", "Pop"],
                      ["bell", "Bell"],
                      ["pulse", "Pulse"],
                      ["harp", "Harp"]
                  ];
        for (const [value, label] of [
            ...presets,
            ...[...savedSounds.values()].map(
                asset => [asset.id, `${asset.name} (${asset.duration.toFixed(1)} s)`] as [string, string]
            )
        ]) {
            const row = document.createElement("label");
            const radio = document.createElement("input");
            radio.type = "radio";
            radio.name = "sound-opt";
            radio.value = value;
            radio.checked = value === choice;
            row.append(radio, document.createTextNode(label));
            options.append(row);
        }
        if (!options.querySelector("input:checked"))
            options.querySelector<HTMLInputElement>("input")!.checked = true;
    };
    target.addEventListener("change", () => {
        render();
        result.textContent =
            target.value === "default"
                ? "After saving, choose Uploaded sound in Default notification chime in plugin settings."
                : "";
    });
    render();
    openDialog(backdrop, "Notification sound", () => {
        closeAudio();
        if (activeSoundModal === backdrop) activeSoundModal = null;
    });
    activeSoundModal = backdrop;
    const close = () => closeDialog(backdrop);
    backdrop.querySelector(".wf-sb-close")!.addEventListener("click", close);
    backdrop.querySelector(".wf-sb-btn-cancel")!.addEventListener("click", close);
    const fail = (error: unknown) => {
        if (backdrop.isConnected)
            result.textContent = error instanceof Error ? error.message : "Sound could not be saved.";
    };
    backdrop.querySelector(".wf-sound-stop")!.addEventListener("click", closeAudio);
    backdrop.querySelector(".wf-sound-play")!.addEventListener("click", () => {
        if (notificationsBlocked()) {
            result.textContent = "Focus is muting sounds. Turn off message muting to preview.";
            return;
        }
        closeAudio();
        const engine = ensureAudio();
        if (!engine) {
            result.textContent = "Audio playback is unavailable.";
            return;
        }
        void engine.ctx
            .resume()
            .then(() => {
                if (!backdrop.isConnected || notificationsBlocked()) return;
                const sound = selected() === "global" ? defaultSound(ctx) : selected();
                if (sound === "whatsapp-default") {
                    result.textContent = "WhatsApp controls this sound; select a custom sound to preview.";
                    return;
                }
                lastPlayed = 0;
                playChime(sound, Number(ctx.settings.volume) || 70);
                result.textContent = "Playing preview.";
            })
            .catch(fail);
    });
    const upload = backdrop.querySelector<HTMLInputElement>(".wf-sound-upload")!;
    upload.addEventListener("change", async () => {
        const file = upload.files?.[0];
        if (!file || !library) return;
        upload.disabled = true;
        try {
            if (file.size > MAX_SOUND_BYTES) throw Error("Choose an audio file no larger than 10 MB.");
            const bytes = await file.arrayBuffer();
            const buffer = await decodeSound(bytes);
            if (!backdrop.isConnected || soundLibrary !== library) return;
            const asset: SoundAsset = {
                id: `asset:${crypto.randomUUID()}`,
                name: file.name.slice(0, 100),
                bytes,
                duration: buffer.duration
            };
            await library.put(asset);
            if (soundLibrary !== library) return;
            savedSounds.set(asset.id, asset);
            decodedSounds.set(asset.id, buffer);
            if (backdrop.isConnected) {
                render(asset.id);
                result.textContent = "Uploaded locally. Preview it, then Save to assign it.";
            }
        } catch (error) {
            fail(error);
        } finally {
            upload.disabled = false;
            upload.value = "";
        }
    });
    backdrop.querySelector(".wf-sound-delete")!.addEventListener("click", async () => {
        const id = selected();
        if (!id.startsWith("asset:") || !library) {
            result.textContent = "Select an uploaded sound to delete.";
            return;
        }
        try {
            // Clear references first: a failure keeps the bytes available, never a dangling silent choice.
            const mapping = getContactSounds();
            for (const [key, value] of Object.entries(mapping)) if (value === id) delete mapping[key];
            localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify(mapping));
            if (getGlobalUploadedSound() === id) localStorage.removeItem(GLOBAL_SOUND_STORAGE_KEY);
            notifyHostStateChanged(true);
            await library.remove(id);
            savedSounds.delete(id);
            decodedSounds.delete(id);
            closeAudio();
            if (backdrop.isConnected) {
                render();
                result.textContent = "Deleted. Chats using it now use their default sound.";
            }
        } catch (error) {
            fail(error);
        }
    });
    backdrop.querySelector(".wf-sb-btn-save")!.addEventListener("click", () => {
        try {
            const chosen = selected() === "global" ? "" : selected();
            if (target.value === "default") {
                saveGlobalUploadedSound(chosen);
                result.textContent =
                    "Default saved. Choose Uploaded sound in Default notification chime in plugin settings.";
            } else {
                saveContactSound(jid, chosen);
                close();
            }
        } catch (error) {
            fail(error);
        }
    });
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-sound-options { display: flex; flex-direction: column; gap: 2px; }
.wf-sound-options label {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 13.5px;
    color: var(--text-primary, #e9edef);
    cursor: pointer;
    padding: 8px 10px;
    border-radius: 8px;
    transition: background-color 120ms ease;
}
.wf-sound-options label:hover { background-color: var(--background-default-hover, rgba(255, 255, 255, 0.06)); }
.wf-sound-options input { accent-color: var(--wf-green, var(--WDS-accent, #00a884)); }
.wf-sound-hint { margin: 10px 0 0; font-size: 12px; color: var(--text-muted, #667781); }

/* The picker owns its styles so it works independently of other plugins. */
.wf-sb-backdrop {
    position: fixed;
    inset: 0;
    z-index: 10006;
    background: rgba(0, 0, 0, 0.65);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
}
.wf-sb-modal {
    width: 400px;
    max-width: 100%;
    background: var(--background-default, #111b21);
    border: 1px solid var(--border-subtle, #222e35);
    border-radius: 12px;
    box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45);
    color: var(--text-primary, #e9edef);
    overflow: hidden;
    animation: wf-sb-in 180ms cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes wf-sb-in {
    from { opacity: 0; transform: scale(0.95); }
    to { opacity: 1; transform: scale(1); }
}
@media (prefers-reduced-motion: reduce) {
    .wf-sb-modal { animation: none; }
}
.wf-sb-header {
    height: 54px;
    padding: 0 18px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    background: var(--panel-header-background, #202c33);
    border-bottom: 1px solid var(--border-subtle, #222e35);
}
.wf-sb-header h3 { margin: 0; font-size: 14.5px; font-weight: 600; }
.wf-sb-close {
    background: transparent;
    border: none;
    color: var(--text-secondary, #8696a0);
    cursor: pointer;
    font-size: 14px;
    padding: 6px;
    border-radius: 50%;
}
.wf-sb-close:hover { color: var(--text-primary, #e9edef); background: var(--background-default-hover, rgba(255,255,255,0.06)); }
.wf-sb-body { padding: 14px 12px 16px; }
.wf-sb-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding: 14px 18px;
    background: var(--panel-header-background, #202c33);
    border-top: 1px solid var(--border-subtle, #222e35);
}
.wf-sb-btn-cancel {
    height: 34px;
    padding: 0 14px;
    border-radius: 6px;
    border: 1px solid var(--border-subtle, #222e35);
    background: transparent;
    color: var(--text-primary, #e9edef);
    font-size: 12.5px;
    cursor: pointer;
}
.wf-sb-btn-save {
    height: 34px;
    padding: 0 16px;
    border-radius: 6px;
    border: none;
    background: var(--wf-green, var(--WDS-accent, #00a884));
    color: var(--background-default, #111b21);
    font-weight: 600;
    font-size: 12.5px;
    cursor: pointer;
}
.wf-sb-btn-cancel:active, .wf-sb-btn-save:active { transform: scale(0.96); }
`);
}

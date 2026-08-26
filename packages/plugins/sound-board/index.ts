import { definePlugin, type PluginContext, SCOPE_OPTIONS } from "@whatsforge/core";
import { jidOf, safeJid } from "../shared/safety";

/**
 * Custom notification sounds.
 *
 * Assign a chime globally or per contact, from WhatsApp's own Contact Info drawer.
 *
 * The sounds are synthesised rather than shipped as audio files: the runtime is a
 * single injected script with no asset pipeline, and a base64 WAV per chime would
 * cost more bundle than the whole rest of core. What makes them sound like
 * instruments rather than beeps is in `voice()` below.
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
    compatibility: ctx =>
        ctx.alias("messages")?.MsgCollection ? true : "WhatsApp's message collection is unavailable",

    settings: {
        globalSound: {
            type: "select",
            label: "Default notification chime",
            default: "marimba",
            choices: [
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
        hookIncomingMessageSound(ctx);
        hookContactSoundSettings(ctx);
        injectStyles(ctx);
        ctx.dispose(closeAudio);
        ctx.dispose(() => {
            activeSoundModal?.remove();
            activeSoundModal = null;
        });
    }
});

const SOUND_STORAGE_KEY = "whatsforge.custom_sounds";
const NOTIFICATION_TYPES = new Set(["chat", "image", "video", "ptt", "audio", "document", "sticker"]);
let activeSoundModal: HTMLElement | null = null;
const BELL_ICON_SVG = `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><path d="M12 22c1.1 0 2-.9 2-2h-4a2 2 0 0 0 2 2Zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2Z"/></svg>`;

function getContactSounds(): Record<string, string> {
    try {
        const value = JSON.parse(localStorage.getItem(SOUND_STORAGE_KEY) || "{}");
        if (!value || typeof value !== "object" || Array.isArray(value)) return {};
        const allowed = new Set(["whatsapp-default", "marimba", "pop", "bell", "pulse", "harp"]);
        return Object.entries(value)
            .slice(0, 500)
            .reduce<Record<string, string>>((out, [jid, sound]) => {
                if (safeJid(jid) && typeof sound === "string" && allowed.has(sound)) out[jid] = sound;
                return out;
            }, {});
    } catch {
        return {};
    }
}

function saveContactSound(jid: string, sound: string): void {
    if (!safeJid(jid)) return;
    if (sound && !new Set(["whatsapp-default", "marimba", "pop", "bell", "pulse", "harp"]).has(sound)) return;
    const list = getContactSounds();
    if (sound) list[jid] = sound;
    else delete list[jid];
    try {
        localStorage.setItem(SOUND_STORAGE_KEY, JSON.stringify(list));
    } catch {
        // Storage quota/private-mode failures should only lose this preference.
    }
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
    const Ctor =
        typeof AudioContext !== "undefined"
            ? AudioContext
            : (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return undefined;

    if (!audio || audio.state === "closed") {
        audio = new Ctor();
        master = undefined;
    }
    // Autoplay policy parks the context until the page has been interacted with.
    // By the time a message arrives the user has almost always clicked something,
    // so resuming here is enough and there is no need to ask for a gesture.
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
    if (!chime) return;

    // A burst of messages should not stack into a chord.
    const now = Date.now();
    if (now - lastPlayed < 220) return;
    lastPlayed = now;

    const engine = ensureAudio();
    if (!engine) return;

    try {
        const level = Math.min(1, Math.max(0.05, volumePercent / 100)) * 0.42;
        const start = engine.ctx.currentTime + 0.01;
        for (const [frequency, offset, noteLevel] of chime.notes) {
            voice(engine.ctx, engine.out, start + offset, frequency, level * noteLevel, chime.partials);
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
    ctx.onMessage("added", msg => {
        const id = msg.id as Record<string, unknown> | undefined;
        if (id?.fromMe !== false) return;

        // Notifications are for messages, not for the protocol chatter WhatsApp
        // also puts in the collection.
        const type = String(msg.type ?? "");
        if (!NOTIFICATION_TYPES.has(type)) return;

        const jid = jidOf(id?.remote) || jidOf(msg.from);
        if (!jid) return;
        if (ctx.settings.soundInActiveChat !== true && jid === activeChatJid(ctx)) return;
        if (!ctx.inScope(jid)) return;

        const chosen = getContactSounds()[jid] || String(ctx.settings.globalSound || "marimba");
        playChime(chosen, Number(ctx.settings.volume) || 70);
    });
}

function hookContactSoundSettings(ctx: PluginContext): void {
    const scan = () => {
        const contactDrawer = document.querySelector(
            "#app [role='region']:has(header span[dir='auto']), div[data-testid='contact-info-drawer'], div[data-testid='chat-info-drawer']"
        );
        if (!contactDrawer) return;

        const jid = activeChatJid(ctx);
        if (!jid) return;

        const existing = contactDrawer.querySelector<HTMLElement>(".wf-contact-sound-row");
        if (existing?.dataset.wfJid === jid) return;
        existing?.remove();

        const container = contactDrawer.querySelector("div[role='list'], div:has(> div[role='button'])");
        if (!container) return;

        const row = document.createElement("div");
        row.className = "wf-contact-sound-row";
        row.dataset.wfJid = jid;
        row.setAttribute("role", "button");
        row.innerHTML = `
            <div class="wf-row-icon">${BELL_ICON_SVG}</div>
            <div class="wf-row-content">
                <span class="wf-row-title">Notification sound</span>
                <span class="wf-row-subtitle">Choose a chime just for this chat</span>
            </div>
        `;

        row.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            openSoundPickerModal(ctx, jid);
        });

        container.appendChild(row);
    };

    ctx.interval(scan, 1000);

    ctx.dispose(() => {
        for (const r of document.querySelectorAll(".wf-contact-sound-row")) r.remove();
    });
}

function openSoundPickerModal(ctx: PluginContext, jid: string): void {
    activeSoundModal?.remove();
    const current = getContactSounds()[jid] || "global";
    const options: readonly [string, string][] = [
        ["global", "Use the default chime"],
        ["marimba", "Marimba — warm, two notes"],
        ["pop", "Pop — short and bright"],
        ["bell", "Bell — glassy, long tail"],
        ["pulse", "Pulse — soft electronic"],
        ["harp", "Harp — quiet arpeggio"],
        ["whatsapp-default", "Silent (leave it to WhatsApp)"]
    ];

    const backdrop = document.createElement("div");
    backdrop.className = "wf-sb-backdrop";
    backdrop.innerHTML = `
        <div class="wf-sb-modal">
            <div class="wf-sb-header">
                <h3>Notification sound</h3>
                <button type="button" class="wf-sb-close" aria-label="Close">&#10005;</button>
            </div>
            <div class="wf-sb-body">
                <div class="wf-sound-options">
                    ${options
                        .map(
                            ([value, label]) =>
                                `<label><input type="radio" name="sound-opt" value="${value}"${current === value ? " checked" : ""}/> <span>${label}</span></label>`
                        )
                        .join("")}
                </div>
                <p class="wf-sound-hint">Pick one to hear it.</p>
            </div>
            <div class="wf-sb-actions">
                <button type="button" class="wf-sb-btn-cancel">Cancel</button>
                <button type="button" class="wf-sb-btn-save">Save</button>
            </div>
        </div>
    `;

    document.body.appendChild(backdrop);
    activeSoundModal = backdrop;

    const close = () => {
        backdrop.remove();
        if (activeSoundModal === backdrop) activeSoundModal = null;
    };
    backdrop.addEventListener("click", e => {
        if (e.target === backdrop) close();
    });
    backdrop.querySelector(".wf-sb-close")?.addEventListener("click", close);
    backdrop.querySelector(".wf-sb-btn-cancel")?.addEventListener("click", close);

    for (const radio of backdrop.querySelectorAll<HTMLInputElement>("input[name='sound-opt']")) {
        radio.addEventListener("change", () => {
            const preview =
                radio.value === "global" ? String(ctx.settings.globalSound || "marimba") : radio.value;
            // Preview ignores the anti-stacking throttle: clicking through the list
            // quickly should let you hear each one.
            lastPlayed = 0;
            playChime(preview, Number(ctx.settings.volume) || 70);
        });
    }

    backdrop.querySelector(".wf-sb-btn-save")?.addEventListener("click", () => {
        const selected =
            backdrop.querySelector<HTMLInputElement>("input[name='sound-opt']:checked")?.value || "global";
        saveContactSound(jid, selected === "global" ? "" : selected);
        close();
    });
}

function injectStyles(ctx: PluginContext): void {
    ctx.style(`
.wf-contact-sound-row {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 12px 18px;
    cursor: pointer;
    transition: background-color 120ms ease;
}
.wf-contact-sound-row:hover {
    background-color: var(--background-default-hover, rgba(255, 255, 255, 0.06));
}
.wf-contact-sound-row .wf-row-icon {
    color: var(--text-secondary, #8696a0);
    display: flex;
    align-items: center;
}
.wf-contact-sound-row .wf-row-content { display: flex; flex-direction: column; gap: 2px; }
.wf-contact-sound-row .wf-row-title { font-size: 14px; color: var(--text-primary, #e9edef); font-weight: 500; }
.wf-contact-sound-row .wf-row-subtitle { font-size: 12px; color: var(--text-muted, #667781); }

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
.wf-sound-options input { accent-color: var(--primary, #00a884); }
.wf-sound-hint { margin: 10px 0 0; font-size: 12px; color: var(--text-muted, #667781); }

/* The picker's own modal.
 *
 * These used to be the wf-wp-* classes, which only custom-wallpapers defines — so
 * with that plugin switched off this dialog rendered as unstyled markup dumped over
 * the chat. A plugin's UI has to stand up on its own. */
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
    background: var(--primary, #00a884);
    color: var(--background-default, #111b21);
    font-weight: 600;
    font-size: 12.5px;
    cursor: pointer;
}
.wf-sb-btn-cancel:active, .wf-sb-btn-save:active { transform: scale(0.96); }
`);
}

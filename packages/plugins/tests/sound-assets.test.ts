// @vitest-environment jsdom
import { IDBFactory } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import focus from "../focus-mode";
import sounds from "../sound-board";
import { decodeSound, MAX_SOUND_BYTES, SoundAssets } from "../sound-board/assets";
import { domContext } from "./dom-context";

const cleanup: Array<() => void> = [];
afterEach(() => {
    for (const stop of cleanup.splice(0).reverse()) stop();
    vi.unstubAllGlobals();
    localStorage.clear();
    document.body.innerHTML = "";
});

it("persists uploaded sounds with a transactional library limit and explicit deletion", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const library = new SoundAssets();
    cleanup.push(() => library.close());
    for (let i = 0; i < 50; i++)
        await library.put({ id: `asset:${i}`, name: "sound.wav", bytes: new ArrayBuffer(12), duration: 1 });
    await expect(
        library.put({ id: "asset:full", name: "overflow.wav", bytes: new ArrayBuffer(12), duration: 1 })
    ).rejects.toThrow("full");
    expect(await library.list()).toHaveLength(50);
    await library.remove("asset:0");
    const next = new SoundAssets();
    cleanup.push(() => next.close());
    expect(await next.list()).toHaveLength(49);
    await expect(
        next.put({
            id: "asset:huge",
            name: "huge.wav",
            bytes: new ArrayBuffer(MAX_SOUND_BYTES + 1),
            duration: 1
        })
    ).rejects.toThrow();
    expect(await next.list()).toHaveLength(49);
});

it("validates size, file signature and decoded duration instead of trusting a filename", async () => {
    let duration = 1;
    const decode = vi.fn(async () => ({ duration, numberOfChannels: 2 }));
    vi.stubGlobal(
        "OfflineAudioContext",
        class {
            decodeAudioData = decode;
        }
    );
    await expect(decodeSound(new ArrayBuffer(MAX_SOUND_BYTES + 1))).rejects.toThrow("10 MB");
    await expect(decodeSound(new TextEncoder().encode("not an audio file").buffer)).rejects.toThrow(
        "Choose an audio file"
    );
    expect(decode).not.toHaveBeenCalled();
    const wav = new TextEncoder().encode("RIFFxxxxWAVEdata").buffer;
    expect((await decodeSound(wav)).duration).toBe(1);
    const ogg = new TextEncoder().encode("OggS\x00\x02data").buffer;
    expect((await decodeSound(ogg)).duration).toBe(1);
    const m4a = new TextEncoder().encode("\x00\x00\x00\x20ftypM4A ").buffer;
    expect((await decodeSound(m4a)).duration).toBe(1);
    duration = 16;
    await expect(decodeSound(wav)).rejects.toThrow("15 seconds");
});

it("merges missing host sounds even when IndexedDB already contains entries", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const sampleB64 = btoa("RIFFxxxxWAVEdata");
    (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.host_sounds")] = [
        { id: "asset:existing", name: "one.wav", duration: 1, base64: sampleB64 },
        { id: "asset:recovered", name: "two.wav", duration: 2, base64: sampleB64 }
    ];
    const first = new SoundAssets();
    cleanup.push(() => first.close());
    await first.put({
        id: "asset:existing",
        name: "one.wav",
        bytes: new TextEncoder().encode("RIFFxxxxWAVEdata").buffer,
        duration: 1
    });
    const merged = await first.list();
    expect(merged.map(a => a.id).sort()).toEqual(["asset:existing", "asset:recovered"]);
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.host_sounds")];
});

it.each([false, true])(
    "replaces only eligible native tones and gives Focus priority (suspended=%s)",
    async suspended => {
        vi.stubGlobal("indexedDB", new IDBFactory());
        const oscillators = vi.fn();
        const gain = () => ({
            gain: {
                value: 1,
                setValueAtTime() {
                    return undefined;
                },
                exponentialRampToValueAtTime() {
                    return undefined;
                }
            },
            connect() {
                return undefined;
            },
            disconnect() {
                return undefined;
            }
        });
        vi.stubGlobal(
            "AudioContext",
            class {
                state = suspended ? "suspended" : "running";
                currentTime = 0;
                destination = {};
                createGain = gain;
                createBiquadFilter = () => ({
                    type: "",
                    frequency: { value: 0 },
                    Q: { value: 0 },
                    connect() {
                        return undefined;
                    }
                });
                createOscillator = () => {
                    oscillators();
                    return {
                        type: "",
                        frequency: { value: 0 },
                        detune: { value: 0 },
                        connect() {
                            return undefined;
                        },
                        start() {
                            return undefined;
                        },
                        stop() {
                            return undefined;
                        }
                    };
                };
                resume = async () => undefined;
                close = async () => {
                    this.state = "closed";
                };
            }
        );
        const tones = { isCustomNotificationTonesEnabled: () => false };
        const nativeTone = vi.fn();
        const banner = vi.fn((event: any) => {
            if (!tones.isCustomNotificationTonesEnabled() || event.chat.toneId !== 0) nativeTone();
        });
        const native = { showMessageNotification: banner, playTone: vi.fn() };
        let eligible = true;
        const helpers = { shouldPlaySoundGranular: () => eligible };
        const message = { id: "false_person@c.us_NEW", t: Date.now() / 1000, isNewMsg: true };
        const event = { key: `msg:${message.id}`, chat: { id: "person@c.us", toneId: 4 } };
        const h = domContext(sounds);
        h.ctx.module = name =>
            ({
                WAWebWindowsNotificationHelpers: native,
                WAWebWindowsNotificationSettingsHelpers: tones,
                WAWebNotificationHelpers: helpers
            })[name as "WAWebWindowsNotificationHelpers"];
        h.ctx.alias = name => (name === "messages" ? { MsgCollection: { get: () => message } } : undefined);
        h.start();
        cleanup.push(h.stop);
        native.showMessageNotification(event);
        expect(banner).toHaveBeenCalledTimes(1);
        expect(nativeTone).toHaveBeenCalledTimes(suspended ? 1 : 0);
        expect(oscillators.mock.calls.length > 0).toBe(!suspended);
        expect(event.chat.toneId).toBe(4);
        expect(tones.isCustomNotificationTonesEnabled()).toBe(false);
        eligible = false;
        native.showMessageNotification(event);
        expect(nativeTone).toHaveBeenCalledTimes(suspended ? 2 : 1);
        const f = domContext(focus, { alwaysMute: true });
        f.ctx.module = h.ctx.module;
        f.ctx.alias = () => undefined;
        f.start();
        cleanup.push(f.stop);
        const calls = banner.mock.calls.length;
        native.showMessageNotification(event);
        expect(banner).toHaveBeenCalledTimes(calls);
        f.stop();
        h.stop();
        expect(native.showMessageNotification).toBe(banner);
    }
);

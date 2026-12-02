import { definePlugin, type PluginContext } from "@whatsforge/core";

const CALL_FLAG_MODULES = ["WAWebVoipConfig", "WAWebCallingGk", "WAWebGkConfig"] as const;
const BOOLEAN_CALL_FLAGS = [
    "isWinHybridPlusEnabled",
    "isWebCallingUiEnabled",
    "isWinWebCallingEnabled",
    "allowVirtualDevices"
] as const;

const RELAXED_VIDEO_KEYS = ["width", "height", "frameRate"] as const;

function hasExactVideoConstraint(constraints: MediaStreamConstraints | undefined): boolean {
    if (
        !constraints ||
        typeof constraints !== "object" ||
        !constraints.video ||
        typeof constraints.video !== "object"
    ) {
        return false;
    }
    const v = constraints.video as Record<string, unknown>;
    return RELAXED_VIDEO_KEYS.some(key => {
        const val = v[key];
        return Boolean(val && typeof val === "object" && "exact" in (val as Record<string, unknown>));
    });
}

function relaxConstraints(constraints: MediaStreamConstraints | undefined): MediaStreamConstraints {
    if (!constraints || typeof constraints !== "object") return constraints ?? {};
    const copy: MediaStreamConstraints = { ...constraints };
    if (copy.video && typeof copy.video === "object") {
        const v = { ...(copy.video as Record<string, unknown>) };
        for (const key of RELAXED_VIDEO_KEYS) {
            const val = v[key];
            if (val && typeof val === "object" && "exact" in (val as Record<string, unknown>)) {
                const exact = (val as Record<string, unknown>).exact;
                v[key] = { ideal: exact };
            }
        }
        copy.video = v as MediaTrackConstraints;
    }
    return copy;
}

function patchFlagModule(
    ctx: PluginContext,
    mod: Record<string, unknown>,
    restores: Array<() => void>
): void {
    for (const key of BOOLEAN_CALL_FLAGS) {
        if (typeof mod[key] === "function") {
            ctx.wrap(mod, key, () => true);
        } else if (typeof mod[key] === "boolean" && mod[key] !== true) {
            const prev = mod[key];
            try {
                mod[key] = true;
                restores.push(() => {
                    try {
                        mod[key] = prev;
                    } catch {
                        // Ignore frozen flag modules on teardown.
                    }
                });
            } catch {
                // Non-writable flag property.
            }
        }
    }
}

export default definePlugin({
    id: "allow-virtual-devices",
    name: "Allow Virtual Input Devices",
    description:
        "Use OBS Virtual Camera, DroidCam, VB-Cable, VoiceMeeter, and other virtual cameras or microphones directly in WhatsApp calls.",
    authors: ["WhatsForge"],
    version: "1.0.0",
    category: "media",
    tags: ["obs", "camera", "microphone", "virtual", "voip", "calls"],
    searchTerms: [
        "obs virtual camera",
        "virtual camera",
        "virtual mic",
        "vb cable",
        "voicemeeter",
        "droidcam"
    ],
    permissions: ["ui", "native"],
    caveat: "Switches WhatsApp calls onto its built-in web call window so Windows DirectShow/virtual cameras and audio cables work without third-party bridges.",

    settings: {
        relaxCameraConstraints: {
            type: "boolean",
            label: "Auto-adjust strict camera resolutions",
            hint: "Prevents virtual cameras from failing when WhatsApp asks for a fixed resolution or frame rate.",
            default: true
        },
        useWebCallingEngine: {
            type: "boolean",
            label: "Route calls through built-in web call engine",
            hint: "Enables OBS Virtual Camera and virtual audio device selection inside WhatsApp calls.",
            default: true,
            reloadNeeded: true
        }
    },

    start(ctx) {
        const restores: Array<() => void> = [];

        if (ctx.settings.useWebCallingEngine !== false) {
            for (const name of CALL_FLAG_MODULES) {
                const mod = ctx.module(name);
                if (mod) patchFlagModule(ctx, mod, restores);
                ctx.onModule?.(name, loaded => patchFlagModule(ctx, loaded, restores));
            }
        }

        if (
            typeof navigator !== "undefined" &&
            navigator.mediaDevices &&
            typeof navigator.mediaDevices.getUserMedia === "function"
        ) {
            const devices = navigator.mediaDevices as unknown as Record<string, unknown>;
            ctx.wrap(devices, "getUserMedia", async function (this: unknown, orig, constraints) {
                try {
                    return await (orig as (c?: MediaStreamConstraints) => Promise<MediaStream>).call(
                        this,
                        constraints as MediaStreamConstraints
                    );
                } catch (err) {
                    const name = (err as { name?: string } | undefined)?.name;
                    if (
                        ctx.settings.relaxCameraConstraints === false ||
                        name !== "OverconstrainedError" ||
                        !hasExactVideoConstraint(constraints as MediaStreamConstraints)
                    ) {
                        throw err;
                    }
                    const relaxed = relaxConstraints(constraints as MediaStreamConstraints);
                    return await (orig as (c?: MediaStreamConstraints) => Promise<MediaStream>).call(
                        this,
                        relaxed
                    );
                }
            });
        }

        ctx.dispose(() => {
            for (const restore of restores.reverse()) restore();
        });
    }
});

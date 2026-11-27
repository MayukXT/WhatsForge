import { blockNotifications, type PluginContext, refreshNotificationPolicy } from "@whatsforge/core";
import { watchModules } from "../shared/modules";

const FOCUS_TITLE = "WhatsApp — Focus Mode";
type ModuleRecord = Record<string, unknown>;

const WATCHED_MODULES = [
    "WAWebWindowsNotificationHelpers",
    "WAWebNotificationBackend",
    "WAWebNotificationController",
    "WAWebWindowsTaskbarController",
    "WAWebWindowsHybridBridgeFactory",
    "WAWebVoipStackInterfaceWindows",
    "WAWebVoipStackInterface",
    "WAWebVoipBridgeCallReachabilityHandlers",
    "WAWebIncomingOfferNoticeVoipHandlerAction",
    "WAWebCallNotificationBus",
    "WAWebNotificationsCallNotification",
    "WAWebCallRingtone",
    "WAWebMuteCollection",
    "WAWebVoipGatingUtils",
    "WAWebSoundCollection",
    "WAWebChatCollection"
] as const;

export interface FocusSuppressor {
    refresh: () => void;
    syncWindowState: (engaged: boolean) => void;
}

type Installer = (
    target: ModuleRecord | undefined,
    method: string,
    shouldIntercept: (...args: unknown[]) => boolean,
    replacement: (original: (...args: unknown[]) => unknown, ...args: unknown[]) => unknown
) => boolean;

function asRecord(value: unknown): ModuleRecord | undefined {
    return value && typeof value === "object" ? (value as ModuleRecord) : undefined;
}

function isCallSoundArg(args: unknown[]): boolean {
    const first = args[0];
    if (typeof first === "string") return /ring|call/i.test(first);
    const obj = asRecord(first);
    if (!obj) return false;
    const raw =
        (typeof obj.sound === "string" && obj.sound) ||
        (typeof obj.id === "string" && obj.id) ||
        (typeof obj.name === "string" && obj.name) ||
        (typeof obj.asset === "string" && obj.asset) ||
        "";
    return /ring|call/i.test(raw);
}

export function isIncomingOfferPayload(args: unknown[]): boolean {
    for (const arg of args) {
        const record = asRecord(arg);
        if (!record) continue;
        const type = typeof record.type === "string" ? record.type.toLowerCase() : "";
        const tag = typeof record.tag === "string" ? record.tag.toLowerCase() : "";
        if (type === "offer" || tag === "offer") return true;
        const attrs = asRecord(record.attrs);
        const attrType = typeof attrs?.type === "string" ? attrs.type.toLowerCase() : "";
        if (attrType === "offer") return true;
        if (Array.isArray(record.content)) {
            for (const child of record.content) {
                if (isIncomingOfferPayload([child])) return true;
            }
        }
    }
    return false;
}

function isAlertCallEvent(args: unknown[]): boolean {
    const first = args[0];
    if (typeof first === "string") return first === "alert_call";
    const obj = asRecord(first);
    if (!obj) return false;
    return obj.type === "alert_call" || obj.event === "alert_call" || obj.name === "alert_call";
}

function hookMessageNotificationModules(
    modules: ReadonlyMap<string, ModuleRecord>,
    install: Installer,
    isMessagesSilenced: () => boolean
): boolean {
    const windows = modules.get("WAWebWindowsNotificationHelpers");
    const banner = install(
        windows,
        "showMessageNotification",
        () => isMessagesSilenced(),
        () => undefined
    );
    install(
        windows,
        "playTone",
        () => isMessagesSilenced(),
        () => undefined
    );

    const backend = modules.get("WAWebNotificationBackend");
    let messageHooks = 0;
    for (const method of [
        "showMsgNotification",
        "showReactionNotification",
        "showCommentNotification",
        "showPollVoteNotification",
        "showStatusNotification"
    ]) {
        if (
            install(
                backend,
                method,
                () => isMessagesSilenced(),
                () => Promise.resolve()
            )
        ) {
            messageHooks++;
        }
    }

    const notifMod = modules.get("WAWebNotificationController");
    const notifController = asRecord(notifMod?.WANotificationController) ?? notifMod;
    const triggerHooked = install(
        notifController,
        "triggerNotification",
        () => isMessagesSilenced(),
        () => Promise.resolve(undefined)
    );

    const taskbarMod = modules.get("WAWebWindowsTaskbarController");
    const taskbarController = asRecord(taskbarMod?.WATaskbarController) ?? taskbarMod;
    install(
        taskbarController,
        "UpdateTaskbarBadge",
        () => isMessagesSilenced(),
        (original, ...args) => original(0, ...args.slice(1))
    );

    return banner || messageHooks > 0 || triggerHooked;
}

function hookVoipAndBridgeModules(
    ctx: PluginContext,
    modules: ReadonlyMap<string, ModuleRecord>,
    bindings: WeakMap<object, Set<string>>,
    install: Installer,
    isCallsSilenced: () => boolean,
    isMessagesSilenced: () => boolean
): boolean {
    const wrapVoipStack = (stack: unknown): boolean => {
        const record = asRecord(stack);
        if (!record) return false;
        const offerHooked = install(
            record,
            "handleIncomingSignalingOffer",
            () => isCallsSilenced(),
            () => Promise.resolve()
        );
        const msgHooked = install(
            record,
            "handleIncomingSignalingMessage",
            (...args) => isCallsSilenced() && isIncomingOfferPayload(args),
            () => Promise.resolve()
        );
        return offerHooked || msgHooked;
    };

    const wrapWindowsBridge = (bridge: unknown): boolean => {
        const record = asRecord(bridge);
        if (!record) return false;
        let hooked = false;

        const sys = asRecord(record.systemIntegrationsBridge);
        if (sys) {
            if (
                install(
                    sys,
                    "showMessageNotification",
                    () => isMessagesSilenced(),
                    () => undefined
                )
            ) {
                hooked = true;
            }
            if (
                install(
                    sys,
                    "playTone",
                    () => isMessagesSilenced(),
                    () => undefined
                )
            ) {
                hooked = true;
            }
            if (
                install(
                    sys,
                    "updateTaskbarBadge",
                    () => isMessagesSilenced(),
                    (original, ...args) => original(0, ...args.slice(1))
                )
            ) {
                hooked = true;
            }
        }

        const voip = asRecord(record.voip);
        if (voip && wrapVoipStack(voip)) hooked = true;
        return hooked;
    };

    const wrapFactoryMethod = (
        target: ModuleRecord | undefined,
        method: string,
        onReturn: (value: unknown) => void
    ): boolean => {
        if (!target || typeof target[method] !== "function") return false;
        const bound = bindings.get(target) ?? new Set<string>();
        bindings.set(target, bound);
        if (bound.has(method)) return true;
        const installed = ctx.wrap(
            target,
            method,
            (original, ...args) => {
                const value = original(...args);
                onReturn(value);
                return value;
            },
            `Focus ${method}`
        );
        if (installed === false) return false;
        bound.add(method);
        return true;
    };

    const bridgeFactory = modules.get("WAWebWindowsHybridBridgeFactory");
    let bridgeHooked = false;
    if (bridgeFactory) {
        if (wrapWindowsBridge(bridgeFactory)) bridgeHooked = true;
        if (wrapWindowsBridge(bridgeFactory.bridge)) bridgeHooked = true;
        if (typeof bridgeFactory.getCachedWindowsBridge === "function") {
            try {
                if (wrapWindowsBridge((bridgeFactory.getCachedWindowsBridge as () => unknown)())) {
                    bridgeHooked = true;
                }
            } catch {
                // Bridge may not be initialized yet.
            }
        }
        if (wrapFactoryMethod(bridgeFactory, "getWindowsBridge", wrapWindowsBridge)) {
            bridgeHooked = true;
        }
    }

    const voipWin = modules.get("WAWebVoipStackInterfaceWindows");
    let voipStackHooked = wrapFactoryMethod(voipWin, "createWAWebVoipStackInterface", wrapVoipStack);

    const voipIface = modules.get("WAWebVoipStackInterface");
    if (voipIface && typeof voipIface.getCachedVoipStackInterface === "function") {
        try {
            if (wrapVoipStack((voipIface.getCachedVoipStackInterface as () => unknown)())) {
                voipStackHooked = true;
            }
        } catch {
            // Stack not cached yet.
        }
        wrapFactoryMethod(voipIface, "getCachedVoipStackInterface", wrapVoipStack);
    }

    const reachabilityMod = modules.get("WAWebVoipBridgeCallReachabilityHandlers");
    const reachabilityHandlers =
        asRecord(reachabilityMod?.VoipBridgeCallReachabilityHandlers) ?? reachabilityMod;
    install(
        reachabilityHandlers,
        "getVoipCallReachability",
        () => isCallsSilenced(),
        (original, ...args) => {
            const res = asRecord(original(...args));
            return {
                ...(res ?? {}),
                callNotifications: false,
                callSound: false
            };
        }
    );

    const offerNotice = modules.get("WAWebIncomingOfferNoticeVoipHandlerAction");
    install(
        offerNotice,
        "default",
        () => isCallsSilenced(),
        () => Promise.resolve()
    );

    const callBusMod = modules.get("WAWebCallNotificationBus");
    const callBus = asRecord(callBusMod?.CallNotificationBus) ?? callBusMod;
    install(
        callBus,
        "trigger",
        (...args) => isCallsSilenced() && isAlertCallEvent(args),
        () => undefined
    );

    const callNotification = modules.get("WAWebNotificationsCallNotification");
    install(
        callNotification,
        "showCallNotification",
        () => isCallsSilenced(),
        () => Promise.resolve()
    );
    install(
        callNotification,
        "showMissedCallNotification",
        () => isCallsSilenced(),
        () => Promise.resolve()
    );

    const ring = install(
        modules.get("WAWebCallRingtone"),
        "playCallRingtone",
        () => isCallsSilenced(),
        () => undefined
    );

    const mutes = asRecord(modules.get("WAWebMuteCollection")?.MuteCollection);
    const callBanner = install(
        mutes,
        "getGlobalCallNotifications",
        () => isCallsSilenced(),
        () => false
    );
    install(
        mutes,
        "getGlobalCallRingtone",
        () => isCallsSilenced(),
        () => false
    );

    const popout = install(
        modules.get("WAWebVoipGatingUtils"),
        "isWinHybridPlusIncomingPopoutEnabled",
        () => isCallsSilenced(),
        () => false
    );

    return ring || callBanner || popout || voipStackHooked || bridgeHooked;
}

function hookSoundModules(
    modules: ReadonlyMap<string, ModuleRecord>,
    install: Installer,
    isCallsSilenced: () => boolean,
    isMessagesSilenced: () => boolean
): void {
    const soundMod = modules.get("WAWebSoundCollection");
    const soundCollection = asRecord(soundMod?.SoundCollection);
    for (const target of [soundCollection, soundMod]) {
        for (const method of ["play", "playSound"]) {
            install(
                target,
                method,
                (...args) => (isCallSoundArg(args) ? isCallsSilenced() : isMessagesSilenced()),
                () => undefined
            );
        }
    }
}

export function createSuppressor(
    ctx: PluginContext,
    isCallsSilenced: () => boolean,
    isMessagesSilenced: () => boolean
): FocusSuppressor {
    ctx.dispose(blockNotifications(() => isMessagesSilenced()));

    const bindings = new WeakMap<object, Set<string>>();
    const cachedModules = new Map<string, ModuleRecord>();
    let disposed = false;

    const install: Installer = (target, method, shouldIntercept, replacement) => {
        if (!target || typeof target[method] !== "function") return false;
        const descriptor = Object.getOwnPropertyDescriptor(target, method);
        if (descriptor && !descriptor.writable && !descriptor.configurable) return false;
        const bound = bindings.get(target) ?? new Set<string>();
        bindings.set(target, bound);
        if (!bound.has(method)) {
            const installed = ctx.wrap(
                target,
                method,
                (original, ...args) =>
                    shouldIntercept(...args) ? replacement(original, ...args) : original(...args),
                `Focus ${method}`
            );
            if (installed === false) return false;
            bound.add(method);
        }
        return true;
    };

    const refreshModules = watchModules(ctx, WATCHED_MODULES, modules => {
        for (const [name, mod] of modules) cachedModules.set(name, mod);

        const msgReady = hookMessageNotificationModules(modules, install, isMessagesSilenced);
        const callReady = hookVoipAndBridgeModules(
            ctx,
            modules,
            bindings,
            install,
            isCallsSilenced,
            isMessagesSilenced
        );
        hookSoundModules(modules, install, isCallsSilenced, isMessagesSilenced);

        ctx.reportFeature?.(
            "Message alerts",
            !isMessagesSilenced() ? "inactive" : msgReady ? "ready" : "waiting",
            msgReady
                ? "Windows notification bridge, controller, and message alerts are intercepted."
                : "Waiting for WhatsApp's native notification modules."
        );
        ctx.reportFeature?.(
            "Incoming call alerts",
            !isCallsSilenced() ? "inactive" : callReady ? "ready" : "waiting",
            callReady
                ? "Incoming VoIP signaling, ringing, and automatic call popouts are intercepted."
                : "Waiting for WhatsApp's call sound and VoIP stack modules."
        );
    });

    hookDesktopNotifications(ctx, isMessagesSilenced);

    let savedTitle: string | null = null;
    let windowEngaged = false;
    let titleObserver: MutationObserver | undefined;

    const canTouchTitle = (): boolean =>
        typeof document !== "undefined" && typeof document.title === "string";

    const stopTitleObserver = () => {
        titleObserver?.disconnect();
        titleObserver = undefined;
    };

    const applyMaskedTitle = () => {
        if (!canTouchTitle() || !windowEngaged) return;
        if (document.title !== FOCUS_TITLE) {
            if (savedTitle === null) savedTitle = document.title;
            document.title = FOCUS_TITLE;
        }
    };

    const startTitleObserver = () => {
        if (titleObserver || typeof document === "undefined" || typeof MutationObserver === "undefined") {
            return;
        }
        const head = document.head;
        if (!head) return;
        try {
            titleObserver = new MutationObserver(() => {
                if (windowEngaged) applyMaskedTitle();
            });
            titleObserver.observe(head, { childList: true, subtree: true, characterData: true });
        } catch {
            titleObserver = undefined;
        }
    };

    const resolveModule = (name: string): ModuleRecord | undefined =>
        ctx.module?.(name) ?? cachedModules.get(name);

    const syncWindowState = (engaged: boolean) => {
        if (disposed) return;

        if (engaged) {
            const wasEngaged = windowEngaged;
            windowEngaged = true;
            if (!wasEngaged && canTouchTitle()) {
                savedTitle = document.title !== FOCUS_TITLE ? document.title : (savedTitle ?? "WhatsApp");
            }
            applyMaskedTitle();
            startTitleObserver();

            if (!wasEngaged) {
                try {
                    const notifMod = resolveModule("WAWebNotificationController");
                    const ctrl = asRecord(notifMod?.WANotificationController) ?? notifMod;
                    if (typeof ctrl?.closeOrCancelAllNotifications === "function") {
                        (ctrl.closeOrCancelAllNotifications as () => unknown)();
                    }
                } catch {
                    // Best-effort native banner cleanup.
                }
                try {
                    const taskbarMod = resolveModule("WAWebWindowsTaskbarController");
                    const taskbar = asRecord(taskbarMod?.WATaskbarController) ?? taskbarMod;
                    if (typeof taskbar?.ResetTaskbarBadge === "function") {
                        (taskbar.ResetTaskbarBadge as () => unknown)();
                    }
                } catch {
                    // Best-effort taskbar reset.
                }
            }
            return;
        }

        const wasEngaged = windowEngaged;
        windowEngaged = false;
        stopTitleObserver();
        if (wasEngaged) {
            if (canTouchTitle() && savedTitle !== null) {
                document.title = savedTitle;
            }
            savedTitle = null;

            try {
                const chatsMod = ctx.alias?.("chats") ?? resolveModule("WAWebChatCollection");
                const chatCollection = asRecord(chatsMod?.ChatCollection);
                const unread =
                    typeof chatCollection?.getUnreadCount === "function"
                        ? (chatCollection.getUnreadCount as () => number)()
                        : 0;
                const taskbarMod = resolveModule("WAWebWindowsTaskbarController");
                const taskbar = asRecord(taskbarMod?.WATaskbarController) ?? taskbarMod;
                if (typeof taskbar?.UpdateTaskbarBadge === "function") {
                    (taskbar.UpdateTaskbarBadge as (count: number) => unknown)(
                        typeof unread === "number" && Number.isFinite(unread) ? unread : 0
                    );
                }
            } catch {
                // Best-effort taskbar restore.
            }
        }
    };

    ctx.dispose(() => {
        disposed = true;
        stopTitleObserver();
        if (windowEngaged && canTouchTitle() && savedTitle !== null) {
            document.title = savedTitle;
        }
        windowEngaged = false;
        savedTitle = null;
        cachedModules.clear();
    });

    return {
        refresh: () => {
            refreshNotificationPolicy();
            refreshModules();
            if (windowEngaged) applyMaskedTitle();
        },
        syncWindowState
    };
}

function hookDesktopNotifications(ctx: PluginContext, isMessagesSilenced: () => boolean): void {
    if (typeof window === "undefined") return;
    const original = window.Notification;
    if (original) {
        const proxy = new Proxy(original, {
            construct(target, args) {
                if (!isMessagesSilenced()) return Reflect.construct(target, args);
                // The host still owns the notification lifecycle, even when no
                // toast is displayed. A bare EventTarget has no close() method.
                const notification = new EventTarget();
                const options = (args[1] ?? {}) as NotificationOptions;
                return Object.assign(notification, {
                    title: String(args[0] ?? ""),
                    body: options.body ?? "",
                    tag: options.tag ?? "",
                    data: options.data ?? null,
                    onclick: null,
                    onclose: null,
                    onerror: null,
                    onshow: null,
                    close() {
                        /* No native toast was created. */
                    }
                });
            },
            get(target, key) {
                if (key === "requestPermission") return target.requestPermission.bind(target);
                return Reflect.get(target, key, target);
            }
        });
        try {
            window.Notification = proxy;
            ctx.dispose(() => {
                if (window.Notification === proxy) window.Notification = original;
            });
        } catch (err) {
            ctx.log.warn("desktop notifications cannot be intercepted in this build", err);
        }
    }

    if (typeof ServiceWorkerRegistration !== "undefined") {
        const prototype = ServiceWorkerRegistration.prototype;
        if (typeof prototype.showNotification === "function") {
            ctx.wrap(
                prototype as unknown as Record<string, unknown>,
                "showNotification",
                (originalShow, ...args) => (isMessagesSilenced() ? Promise.resolve() : originalShow(...args))
            );
        }
    }
}

/**
 * WhatsForge's entry in WhatsApp's left rail, and the panel it opens.
 *
 * The entry is WhatsApp's own `WDSMenuBarItem`, given the prop shape WhatsApp
 * gives it, inserted as a sibling of the rail's other items. The panel is a
 * second React root mounted inside `.two` — WhatsApp's main region — so the
 * title bar, the drag region and the rail itself keep working while it is open.
 */
import { guarded } from "../guard";
import { type HookHandle, wrap } from "../hooks/engine";
import { log } from "../log";
import { onActiveChatChange, readActiveChat } from "../modules/chats";
import { resolve } from "../modules/find";
import { addTransform, type Factory, type ModuleRecord, onDefine } from "../modules/registry";
import { getWarningAlertCount, subscribeAlerts } from "../notifications";
import { settingsStore } from "../state/settings";
import { getUpdateInfo, subscribeUpdates } from "../updater";
import { component, h, type Node, react, reactDom } from "./host";
import { DownloadIcon, ForgeMark } from "./icons";
import { injectPanelStyles } from "./panel/styles";
import { returnToChats, WhatsForgePanel } from "./panel/WhatsForgePanel";
import {
    getRailButtons,
    type RailButtonDef,
    railButtonTarget,
    registerRailButton,
    subscribeRailButtons,
    updateRailButton
} from "./rail-buttons";

const OWNER = "core";
const MOUNT_ID = "whatsforge-panel-mount";

interface Anchor {
    readonly module: string;
    readonly export: string;
}

const ANCHORS: readonly Anchor[] = [
    { module: "WAWebFeedbackNavBarItem.react", export: "FeedbackNavBarItem" },
    { module: "WAWebMeTabNavBarItem.react", export: "MeTabNavBarItem" },
    { module: "WAWebSettingsNavBarItem.react", export: "SettingsNavBarItem" },
    { module: "WAWebProfileNavBarItem.react", export: "ProfileNavBarItem" }
];

const EXPORTS_ARG = 6;
const CHAT_COLLECTION_MODULE = "WAWebChatCollection";

export { type RailButtonDef, registerRailButton, updateRailButton };

/** Fallback rail width, used only if `.two > header` cannot be measured. */
const RAIL_WIDTH_FALLBACK = 64;

let hook: HookHandle | undefined;
let removeTransform: (() => void) | undefined;
let menuBarItem: unknown;
let panelRoot: { render: (el: unknown) => void; unmount: () => void } | undefined;
let disposeListeners: (() => void) | undefined;
let panelObserver: MutationObserver | undefined;
let cancelPanelRepair: (() => void) | undefined;
let panelRailWidth: number | undefined;
let panelRegion: HTMLElement | undefined;
let mountedPanel: HTMLElement | undefined;
let panelAnimation: Animation | undefined;
let panelPointer = false;
let removeActiveChatListener: (() => void) | undefined;
let removeChatDefineListener: (() => void) | undefined;
let chatAttachTimer: number | undefined;
let cancelActiveChatCheck: (() => void) | undefined;
let conversationObserver: MutationObserver | undefined;
let cancelConversationCheck: (() => void) | undefined;
let conversationBaseline: string | null | undefined;
let conversationBaselineReady = false;
let activeChatBaseline: unknown;
let activeChatBaselineReady = false;

/** WhatsApp's main region: everything except the title bar. */
function mainRegion(): HTMLElement | null {
    return document.querySelector<HTMLElement>(".two");
}

function railWidth(region: HTMLElement): number {
    const rail = region.querySelector<HTMLElement>(":scope > header");
    const width = rail?.getBoundingClientRect().width;
    return Math.round(width && width > 0 ? width : RAIL_WIDTH_FALLBACK);
}

function dropMount(): void {
    panelAnimation?.cancel();
    panelAnimation = undefined;
    if (panelRoot) {
        try {
            panelRoot.unmount();
        } catch {
            // Already unmounted, or the container went away with a WhatsApp
            // re-render. Either way there is nothing left to tear down.
        }
        panelRoot = undefined;
    } else if (mountedPanel) {
        reactDom()?.unmountComponentAtNode?.(mountedPanel);
    }
    mountedPanel?.remove();
    mountedPanel = undefined;
    panelRailWidth = undefined;
    panelRegion = undefined;
}

function setPanelInput(pointer: boolean): void {
    panelPointer = pointer;
    const mount = document.getElementById(MOUNT_ID);
    if (mount) mount.dataset.motion = pointer ? "pointer" : "instant";
}

function showPanelMount(mount: HTMLElement, open: boolean): void {
    // Reversals start at the frame currently on screen. The closing surface
    // gives pointer and keyboard access back to WhatsApp immediately.
    const animate =
        panelPointer &&
        typeof mount.animate === "function" &&
        window.matchMedia?.("(prefers-reduced-motion: no-preference)").matches;
    const current = panelAnimation && animate ? getComputedStyle(mount) : undefined;
    const hidden = { opacity: "0", transform: "translateX(12px)" };
    const visible = { opacity: "1", transform: "none" };
    const from = current
        ? { opacity: current.opacity, transform: current.transform }
        : open
          ? hidden
          : visible;
    panelAnimation?.cancel();
    panelAnimation = undefined;
    mount.inert = !open;
    mount.toggleAttribute("data-closing", !open);
    if (!animate) {
        if (!open) dropMount();
        return;
    }
    const animation = mount.animate([from, open ? visible : hidden], {
        duration: open ? 180 : 130,
        easing: "cubic-bezier(0.23, 1, 0.32, 1)",
        fill: "both"
    });
    panelAnimation = animation;
    animation.onfinish = () => {
        if (panelAnimation !== animation) return;
        if (!open) dropMount();
        else {
            panelAnimation = undefined;
            animation.cancel();
        }
    };
}

/** True when an open panel still belongs to the current WhatsApp main region. */
function panelMountIsAttached(): boolean {
    if (!settingsStore.isOpen()) return true;
    const region = mainRegion();
    const mount = document.getElementById(MOUNT_ID);
    return !!region && mount?.parentElement === region;
}

/**
 * Repairs a mount removed by WhatsApp's own React tree on the next paint.  The
 * observer never runs while the panel is closed, and unrelated host mutations
 * are ignored once the mount is known to be attached.
 */
function schedulePanelRepair(): void {
    if (!settingsStore.isOpen() || cancelPanelRepair) return;

    const repair = () => {
        cancelPanelRepair = undefined;
        if (!settingsStore.isOpen() || panelMountIsAttached()) return;
        syncPanelMount();
    };

    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        const frame = window.requestAnimationFrame(repair);
        cancelPanelRepair = () => window.cancelAnimationFrame(frame);
        return;
    }

    if (typeof window === "undefined") return;
    const timer = window.setTimeout(repair, 0);
    cancelPanelRepair = () => window.clearTimeout(timer);
}

function stopPanelReconciler(): void {
    cancelPanelRepair?.();
    cancelPanelRepair = undefined;
    panelObserver?.disconnect();
    panelObserver = undefined;
}

/** A stable identity for the visible conversation, used only as a fallback. */
function conversationIdentity(): string | null {
    const header = document.querySelector<HTMLElement>("#main [data-testid='conversation-info-header']");
    if (!header) return null;

    // Current WhatsApp builds put the chat's internal tab identity here. It is
    // intentionally kept in memory only; it is never logged or shown to users.
    const tab = header.getAttribute("data-tab");
    if (tab) return `tab:${tab}`;

    // Older builds may omit data-tab. The title is less precise, but still safer
    // than observing every message mutation and closing on ordinary new messages.
    const title = (header.textContent ?? "").replace(/\s+/g, " ").trim();
    return title ? `title:${title}` : "conversation-header";
}

function stopConversationObserver(): void {
    cancelConversationCheck?.();
    cancelConversationCheck = undefined;
    conversationObserver?.disconnect();
    conversationObserver = undefined;
    conversationBaseline = undefined;
    conversationBaselineReady = false;
}

function stopActiveChatCheck(): void {
    cancelActiveChatCheck?.();
    cancelActiveChatCheck = undefined;
}

function scheduleConversationCheck(): void {
    if (!settingsStore.isOpen() || !conversationBaselineReady || cancelConversationCheck) return;

    const check = () => {
        cancelConversationCheck = undefined;
        if (!settingsStore.isOpen() || !conversationBaselineReady) return;

        const next = conversationIdentity();
        if (next === conversationBaseline) return;

        conversationBaseline = next;
        closePanel();
    };

    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        const frame = window.requestAnimationFrame(check);
        cancelConversationCheck = () => window.cancelAnimationFrame(frame);
        return;
    }

    if (typeof window === "undefined") return;
    const timer = window.setTimeout(check, 0);
    cancelConversationCheck = () => window.clearTimeout(timer);
}

function mutationIsInsidePanel(record: MutationRecord): boolean {
    const target = record.target instanceof Element ? record.target : record.target.parentElement;
    if (target?.closest(`#${MOUNT_ID}`)) return true;

    return Array.from(record.addedNodes).some(node => {
        const element = node instanceof Element ? node : node.parentElement;
        return !!element?.closest(`#${MOUNT_ID}`);
    });
}

/**
 * DOM fallback for a future build that renames or removes ChatCollection's
 * event interface. It observes the conversation region only, never the panel
 * mount, and compares a header identity rather than message content.
 */
function startConversationObserver(): void {
    if (
        conversationObserver ||
        typeof document === "undefined" ||
        typeof MutationObserver === "undefined" ||
        !settingsStore.isOpen()
    )
        return;

    const target =
        document.querySelector<HTMLElement>("#main") ?? document.querySelector<HTMLElement>(".two");
    if (!target) return;

    try {
        conversationObserver = new MutationObserver(records => {
            if (!settingsStore.isOpen() || records.every(mutationIsInsidePanel)) return;
            scheduleConversationCheck();
        });
        conversationObserver.observe(target, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["data-tab"]
        });
    } catch (err) {
        conversationObserver = undefined;
        log.warn("ui", "conversation navigation fallback could not observe WhatsApp's DOM", err);
    }
}

function captureNavigationBaseline(): void {
    const active = readActiveChat();
    activeChatBaselineReady = active.available;
    activeChatBaseline = active.value;

    conversationBaseline = conversationIdentity();
    conversationBaselineReady = true;
}

function scheduleActiveChatCheck(): void {
    if (!settingsStore.isOpen() || !activeChatBaselineReady || cancelActiveChatCheck) return;

    const check = () => {
        cancelActiveChatCheck = undefined;
        if (!settingsStore.isOpen() || !activeChatBaselineReady) return;

        const active = readActiveChat();
        // A temporary host read failure is not navigation. The DOM fallback, or
        // a later model event, gets another chance without closing the panel.
        if (!active.available) return;

        const changed = active.value !== activeChatBaseline;
        activeChatBaseline = active.value;
        if (changed) closePanel();
    };

    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        const frame = window.requestAnimationFrame(check);
        cancelActiveChatCheck = () => window.cancelAnimationFrame(frame);
        return;
    }

    if (typeof window === "undefined") return;
    const timer = window.setTimeout(check, 0);
    cancelActiveChatCheck = () => window.clearTimeout(timer);
}

function handleActiveChatChange(active: unknown): void {
    if (!settingsStore.isOpen()) {
        activeChatBaseline = active;
        activeChatBaselineReady = true;
        return;
    }

    if (!activeChatBaselineReady) {
        activeChatBaseline = active;
        activeChatBaselineReady = true;
        return;
    }

    // WhatsApp normally emits one event for the old chat and one for the new
    // chat. Check after the current turn so that a transient no-active-chat
    // state cannot close the panel by itself.
    scheduleActiveChatCheck();
}

const safeActiveChatChange = guarded("ui.chat-navigation", handleActiveChatChange);

function attachChatNavigation(): void {
    if (removeActiveChatListener) return;

    const unsubscribe = onActiveChatChange(safeActiveChatChange);
    if (!unsubscribe) return;
    removeActiveChatListener = unsubscribe;

    // The collection may become available after the rail anchor. Capture the
    // current value only after the subscription is attached, so a subsequent
    // change cannot be mistaken for a stale baseline.
    const active = readActiveChat();
    activeChatBaselineReady = active.available;
    activeChatBaseline = active.value;
}

function scheduleChatNavigationAttach(): void {
    if (removeActiveChatListener || chatAttachTimer !== undefined || typeof window === "undefined") return;
    chatAttachTimer = window.setTimeout(() => {
        chatAttachTimer = undefined;
        attachChatNavigation();
    }, 0);
}

function startPanelReconciler(): void {
    if (panelObserver || typeof document === "undefined" || typeof MutationObserver === "undefined") return;

    const target = document.body ?? document.documentElement;
    if (!target) return;

    try {
        panelObserver = new MutationObserver(() => {
            if (!panelMountIsAttached()) schedulePanelRepair();
        });
        panelObserver.observe(target, { childList: true, subtree: true });
    } catch (err) {
        panelObserver = undefined;
        log.warn("ui", "panel mount reconciler could not observe WhatsApp's DOM", err);
    }
}

/**
 * Brings the panel's DOM in line with the store.
 *
 * The important half is the refusal: if there is no host ReactDOM, or no `.two`
 * to mount into, the element is *not* created. It used to be created first and
 * rendered into afterwards, so a failed ReactDOM lookup left an empty
 * full-region layer at `z-index: 9999` — invisible, and swallowing every click
 * in the app. Nothing beats something-that-is-not-the-panel.
 */
export function syncPanelMount(): void {
    if (typeof document === "undefined") return;

    if (!settingsStore.isOpen()) {
        const mount = document.getElementById(MOUNT_ID);
        if (!mount) dropMount();
        else if (!mount.hasAttribute("data-closing")) showPanelMount(mount, false);
        return;
    }

    const rd = reactDom();
    const region = mainRegion();
    if (!rd?.createRoot && !rd?.render) {
        log.warn("ui", "no host ReactDOM — the panel cannot open");
        dropMount();
        settingsStore.closePanel();
        return;
    }
    if (!region) {
        log.warn("ui", "WhatsApp's main region (.two) is not in the page — the panel cannot open");
        dropMount();
        settingsStore.closePanel();
        return;
    }

    // Category changes re-render the panel, but they are not layout changes in
    // WhatsApp's native rail.  Keep one measurement for the open session so a
    // transient host layout read cannot make the panel's left edge move.
    let mount = document.getElementById(MOUNT_ID);
    // React owns `.two`'s children, so our node can be dropped on one of its
    // re-renders. Re-attaching beats a MutationObserver: this runs on every
    // store change anyway, and a detached root renders into nothing.
    if (!mount || mount.parentElement !== region) {
        dropMount();
        mount?.remove();
        mount = document.createElement("div");
        mount.id = MOUNT_ID;
        // Before it goes in the tree — the element's own geometry is in there, and
        // an unstyled mount is a stray block at the bottom of the region.
        injectPanelStyles();
        region.append(mount);
        mountedPanel = mount;
        setPanelInput(panelPointer);
        mount.addEventListener("pointerdown", () => setPanelInput(true), true);
        mount.addEventListener("keydown", () => setPanelInput(false), true);
        showPanelMount(mount, true);
    } else if (mount.hasAttribute("data-closing")) {
        showPanelMount(mount, true);
    }

    // Geometry lives in the stylesheet; only the rail's measured width comes from
    // here, because it is the one part CSS cannot work out for itself.
    if (panelRegion !== region) {
        panelRegion = region;
        panelRailWidth = undefined;
    }
    panelRailWidth ??= railWidth(region);
    mount.style.setProperty("--wf-rail-width", `${panelRailWidth}px`);

    const element = h(WhatsForgePanel, {
        onClose: () => {
            settingsStore.closePanel();
            syncPanelMount();
        },
        onUpdate: () => syncPanelMount()
    });

    if (rd.createRoot) {
        panelRoot ??= rd.createRoot(mount);
        panelRoot.render(element);
    } else {
        rd.render?.(element, mount);
    }
}

/**
 * Toggling, once per click.
 *
 * Two paths can reach this — the item's own `onClick` and the capture listener
 * below — and both are kept because only the listener is confirmed to fire on
 * every build. The WeakSet is what stops a click that both of them see from
 * toggling twice and looking like nothing happened.
 */
const handledClicks = new WeakSet<Event>();

const railActivated = guarded("ui.rail.click", (event?: Event) => {
    if (event) {
        if (handledClicks.has(event)) return;
        handledClicks.add(event);
    }
    setPanelInput(event instanceof MouseEvent && event.detail > 0);
    settingsStore.togglePanel();
    syncPanelMount();
});

function closePanel(): void {
    settingsStore.closePanel();
    syncPanelMount();
}

function installGlobalListeners(): void {
    if (disposeListeners || typeof window === "undefined") return;

    removeChatDefineListener = onDefine(record => {
        if (record.name === CHAT_COLLECTION_MODULE) scheduleChatNavigationAttach();
    });
    attachChatNavigation();
    if (settingsStore.isOpen()) {
        captureNavigationBaseline();
        startConversationObserver();
    }

    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || !settingsStore.isOpen()) return;
        setPanelInput(false);
        event.preventDefault();
        event.stopPropagation();
        const active = document.activeElement as HTMLElement | null;
        if (active?.closest?.("#whatsforge-panel-host")) {
            active.blur?.();
        }
        closePanel();
        if (settingsStore.getGeneral().collapseOnNav) returnToChats();
    };

    const onResize = () => {
        if (!settingsStore.isOpen()) return;
        panelRailWidth = undefined;
        syncPanelMount();
    };

    // Capture, because WhatsApp's own rail items handle their click and we want
    // to know about it either way. Nothing here cancels an event: cancelling a
    // click on WhatsApp's own button is how you break its navigation.
    const onClick = (event: MouseEvent) => {
        const target = event.target as HTMLElement | null;
        if (!target?.closest) return;

        const mine = target.closest('[aria-label^="WhatsForge"], .wf-rail-mark-wrap, .wf-rail-icon');
        if (mine) {
            railActivated(event);
            return;
        }

        for (const def of getRailButtons()) {
            const match = railButtonTarget(target, def);
            if (match) {
                if (handledClicks.has(event)) return;
                handledClicks.add(event);
                if (settingsStore.isOpen()) closePanel();
                guarded(`ui.rail.${def.id}`, def.onClick)(event);
                return;
            }
        }

        // Any other rail item means the user has navigated away, so get out of
        // the way — which is what WhatsApp's own panels do.
        if (settingsStore.isOpen() && target.closest('[data-navbar-item="true"]')) closePanel();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    document.addEventListener("click", onClick, true);
    let panelWasOpen = settingsStore.isOpen();
    const unsubscribe = settingsStore.subscribe(() => {
        const panelIsOpen = settingsStore.isOpen();
        if (panelIsOpen && !panelWasOpen) {
            attachChatNavigation();
            captureNavigationBaseline();
            startConversationObserver();
        }
        syncPanelMount();
        if (panelIsOpen) startPanelReconciler();
        else {
            stopPanelReconciler();
            stopActiveChatCheck();
            stopConversationObserver();
            activeChatBaselineReady = false;
        }
        panelWasOpen = panelIsOpen;
    });

    disposeListeners = () => {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("resize", onResize);
        document.removeEventListener("click", onClick, true);
        unsubscribe();
        stopPanelReconciler();
        stopActiveChatCheck();
        stopConversationObserver();
        removeActiveChatListener?.();
        removeActiveChatListener = undefined;
        removeChatDefineListener?.();
        removeChatDefineListener = undefined;
        if (chatAttachTimer !== undefined) {
            window.clearTimeout(chatAttachTimer);
            chatAttachTimer = undefined;
        }
    };
}

/**
 * The rail entry.
 *
 * It subscribes to the store rather than only reading it: the item lives inside
 * WhatsApp's tree, so without this it re-renders when WhatsApp happens to
 * re-render and the icon stays outline with `aria-pressed="false"` after the
 * panel is already open.
 */
export function WhatsForgeRailItem(): Node {
    try {
        const host = react();
        menuBarItem ??= component("WDSMenuBarItem.react");
        if (!host || !menuBarItem) return null;

        let isOpen = settingsStore.isOpen();
        let alertCount = getWarningAlertCount();
        let hasUpdate = getUpdateInfo().updateAvailable;
        if (host.useState && host.useEffect) {
            const [open, setOpen] = host.useState(isOpen);
            const [alerts, setAlerts] = host.useState(alertCount);
            const [upd, setUpd] = host.useState(hasUpdate);
            isOpen = open;
            alertCount = alerts;
            hasUpdate = upd;
            host.useEffect(() => settingsStore.subscribe(() => setOpen(settingsStore.isOpen())), []);
            host.useEffect(() => subscribeAlerts(() => setAlerts(getWarningAlertCount())), []);
            host.useEffect(() => subscribeUpdates(info => setUpd(info.updateAvailable)), []);
        }

        const iconNode =
            alertCount > 0 || hasUpdate
                ? h(
                      "span",
                      {
                          className: "wf-rail-mark-wrap",
                          style: { position: "relative", display: "inline-flex" }
                      },
                      ForgeMark({ active: isOpen }),
                      hasUpdate
                          ? h(
                                "span",
                                {
                                    className: "wf-rail-update-badge",
                                    "aria-label": "Update available to download",
                                    style: {
                                        position: "absolute",
                                        top: "-4px",
                                        right: "-6px",
                                        width: "16px",
                                        height: "16px",
                                        borderRadius: "999px",
                                        background: "#25d366",
                                        color: "#0b141a",
                                        display: "inline-flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        boxSizing: "border-box",
                                        boxShadow: "0 0 0 1.5px #1d1f1f",
                                        pointerEvents: "none"
                                    }
                                },
                                DownloadIcon({ size: 10 })
                            )
                          : null,
                      alertCount > 0
                          ? h(
                                "span",
                                {
                                    className: "wf-rail-alert-badge",
                                    "aria-label": `${alertCount} warning${alertCount === 1 ? "" : "s"}`,
                                    style: {
                                        position: "absolute",
                                        ...(hasUpdate ? { bottom: "-4px" } : { top: "-4px" }),
                                        right: "-6px",
                                        minWidth: "16px",
                                        height: "16px",
                                        padding: "0 4px",
                                        borderRadius: "999px",
                                        background: "#e53935",
                                        color: "#ffffff",
                                        fontSize: "10px",
                                        fontWeight: "700",
                                        lineHeight: "16px",
                                        textAlign: "center",
                                        fontVariantNumeric: "tabular-nums",
                                        boxSizing: "border-box",
                                        boxShadow: "0 0 0 1.5px #1d1f1f",
                                        pointerEvents: "none"
                                    }
                                },
                                alertCount > 9 ? "9+" : String(alertCount)
                            )
                          : null
                  )
                : ForgeMark({ active: isOpen });

        const titleParts = ["WhatsForge"];
        if (hasUpdate) titleParts.push("update available");
        if (alertCount > 0) titleParts.push(`${alertCount} warning${alertCount === 1 ? "" : "s"}`);

        return h(menuBarItem, {
            icon: () => iconNode,
            title:
                titleParts.length > 1 ? `${titleParts[0]} (${titleParts.slice(1).join(", ")})` : "WhatsForge",
            testid: "whatsforge-navbar-item",
            isActive: isOpen,
            onClick: (event?: { nativeEvent?: Event }) => railActivated(event?.nativeEvent ?? window.event),
            delayTooltipMs: 0,
            tooltipPosition: "end"
        });
    } catch (err) {
        log.error("ui", "rail entry failed to render", err);
        return null;
    }
}

function PluginRailItems(): Node {
    try {
        const host = react();
        menuBarItem ??= component("WDSMenuBarItem.react");
        if (!host || !menuBarItem) return null;

        const [, bump] = host.useState ? host.useState(0) : [0, () => undefined];
        if (host.useEffect) {
            host.useEffect(() => {
                const onChange = () => (bump as (fn: (n: number) => number) => void)(n => n + 1);
                return subscribeRailButtons(onChange);
            }, []);
        }

        const list = getRailButtons();
        if (!list.length) return null;

        return list.map(def =>
            h(menuBarItem, {
                key: `wf-rail-${def.id}`,
                icon: () => def.icon(Boolean(def.active)),
                title: def.title,
                testid: def.testid ?? `wf-rail-${def.id}`,
                isActive: Boolean(def.active),
                onClick: (event?: { nativeEvent?: MouseEvent }) => {
                    const native =
                        event?.nativeEvent ?? (window.event instanceof MouseEvent ? window.event : undefined);
                    if (native) {
                        if (handledClicks.has(native)) return;
                        handledClicks.add(native);
                    }
                    if (settingsStore.isOpen()) closePanel();
                    guarded(`ui.rail.${def.id}`, def.onClick)(native);
                },
                delayTooltipMs: 0,
                tooltipPosition: "end"
            })
        );
    } catch (err) {
        log.error("ui", "plugin rail items failed to render", err);
        return null;
    }
}

/** Wraps one anchor export. Returns whether the entry is now mounted. */
function claim(anchor: Anchor, exports: Record<string, unknown> | undefined): boolean {
    if (hook) return true;
    if (!exports || typeof exports[anchor.export] !== "function") return false;

    const host = react();
    if (!host) {
        log.warn("ui", "host React unavailable at rail mount — the entry stays absent");
        return false;
    }

    const label = `${anchor.module}.${anchor.export}`;
    hook = wrap(
        OWNER,
        exports,
        anchor.export,
        (original, props) => {
            const theirs = (original as (p: unknown) => unknown)(props);
            return h(
                host.Fragment,
                null,
                h(PluginRailItems, { key: "wf-plugin-rail" }),
                h(WhatsForgeRailItem, { key: "whatsforge" }),
                theirs
            );
        },
        label
    );

    log.info("ui", `rail entry mounted at ${label}`);
    // The rail icon's open-state colour lives in the panel stylesheet, so it has
    // to be on the page before the panel has ever been opened.
    injectPanelStyles();
    installGlobalListeners();
    removeTransform?.();
    removeTransform = undefined;
    return true;
}

const onExecute = guarded("ui.rail", (anchor: Anchor, args: unknown[]) => {
    claim(anchor, args[EXPORTS_ARG] as Record<string, unknown> | undefined);
});

function transform(record: ModuleRecord, factory: Factory): Factory {
    const anchor = ANCHORS.find(candidate => candidate.module === record.name);
    if (!anchor) return factory;

    return function (this: unknown, ...args: unknown[]) {
        const result = factory.apply(this, args);
        if (!hook) onExecute(anchor, args);
        return result;
    };
}

const attachNow = guarded("ui.rail", () => {
    for (const anchor of ANCHORS) {
        const found = resolve({ byName: anchor.module });
        if (claim(anchor, found.exports)) return;
    }
});

export function mount(): void {
    if (hook) return;
    removeTransform ??= addTransform(OWNER, transform);
    attachNow();
}

export function unmount(): void {
    hook?.unhook();
    hook = undefined;
    removeTransform?.();
    removeTransform = undefined;
    disposeListeners?.();
    disposeListeners = undefined;
    if (settingsStore.isOpen()) settingsStore.closePanel();
    dropMount();
}

export function mounted(): boolean {
    return hook !== undefined;
}

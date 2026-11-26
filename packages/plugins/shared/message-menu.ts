import type { PluginContext } from "@whatsforge/core";
import { nativeActionButton } from "./native-actions";
import {
    appendNativeMenuItem,
    dismissNativeMenu,
    type NativeActionMenu,
    nativeActionMenu
} from "./native-menu";
import { isMessageBubble } from "./safety";

const MENU_ACTION_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"><path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-15-2 18"/></svg>';

/** Current Desktop puts the trigger on a role=button div, outside its SVG. */
export function isMessageMenuTrigger(element: Element | null | undefined): boolean {
    return Boolean(
        element?.closest(
            "[data-js-context-icon], [data-testid='icon-down-context'], [data-icon='down-context'], [data-testid='msg-menu']"
        )
    );
}

/**
 * React closes the native menu and restores its prior focus after click returns.
 * Wait until the menu node leaves the DOM before opening another focus scope.
 */
function waitForMenuDismissal(
    ctx: PluginContext,
    host: NativeActionMenu,
    isStillValid: () => boolean,
    label: string,
    onReady: () => void,
    attempt = 0
): void {
    if (!isStillValid()) return;
    if (!host.root.isConnected) {
        ctx.timeout(() => {
            if (isStillValid() && !nativeActionMenu()) onReady();
        }, 0);
        return;
    }
    if (attempt < 40) {
        ctx.timeout(() => waitForMenuDismissal(ctx, host, isStillValid, label, onReady, attempt + 1), 25);
        return;
    }
    ctx.reportFeature?.(
        label,
        "waiting",
        "WhatsApp's message menu has not finished closing. Close it and try again."
    );
}

/** Contributes only after an identified message opens a native menu. */
export function messageMenuAction(
    ctx: PluginContext,
    className: string,
    label: string,
    invoke: (id: string, bubble: HTMLElement) => void,
    options: { waitForDismissal?: boolean } = {}
): void {
    let target: { id: string; bubble: HTMLElement } | undefined;
    let menu: NativeActionMenu | undefined;
    let removeItem: (() => void) | undefined;
    let menuObserver: MutationObserver | undefined;
    let activation = 0;

    const stopObserver = () => {
        menuObserver?.disconnect();
        menuObserver = undefined;
    };

    const clear = () => {
        stopObserver();
        activation++;
        removeItem?.();
        removeItem = undefined;
        target = undefined;
        menu = undefined;
    };

    const mount = () => {
        if (!target) return;
        if (
            !target.bubble.isConnected ||
            target.bubble.dataset.id !== target.id ||
            (menu && !menu.list.isConnected)
        ) {
            clear();
            return;
        }
        const host = menu ?? nativeActionMenu();
        if (!host || host.list.querySelector(`.${className}`)) return;
        menu = host;

        const item = nativeActionButton(
            host.template,
            MENU_ACTION_ICON_SVG,
            className,
            "wf-message-action-label"
        );
        item.setAttribute("role", "menuitem");
        item.querySelector(".wf-message-action-label")!.textContent = label;
        item.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            const current = target;
            clear();
            dismissNativeMenu(host);
            const token = activation;
            const valid = () =>
                token === activation &&
                Boolean(current?.bubble.isConnected && current.bubble.dataset.id === current.id);
            if (!valid() || !current) return;
            if (!options.waitForDismissal) {
                invoke(current.id, current.bubble);
                return;
            }
            ctx.timeout(() => {
                waitForMenuDismissal(ctx, host, valid, label, () => invoke(current.id, current.bubble));
            }, 0);
        });

        removeItem = appendNativeMenuItem(host, item);
        ctx.reportFeature?.(label, "ready", "Available in the native message context menu.");
    };

    ctx.style(`
.wf-native-action-fallback {
    display: flex;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 40px;
    padding: 8px 16px;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: start;
    cursor: pointer;
}
.wf-native-action-fallback:hover,
.wf-native-action-fallback:focus-visible {
    background: var(--background-default-hover, rgba(128, 128, 128, 0.12));
}
`);

    const startObserver = () => {
        if (menuObserver || typeof MutationObserver === "undefined" || !document.body) return;
        menuObserver = new MutationObserver(() => {
            if (!target) {
                stopObserver();
                return;
            }
            mount();
        });
        menuObserver.observe(document.body, { childList: true, subtree: true });
    };

    const select = (event: Event) => {
        clear();
        const element = event.target instanceof Element ? event.target : undefined;
        const bubble = element?.closest<HTMLElement>("div[data-id]");
        if (!bubble || !isMessageBubble(bubble) || !bubble.closest("#main")) return;
        target = { id: bubble.dataset.id!, bubble };
        startObserver();
        mount();
        ctx.timeout(mount, 250);
    };

    ctx.listen(document, "contextmenu", select, { capture: true });
    ctx.listen(
        document,
        "click",
        event => {
            const element = event.target instanceof Element ? event.target : undefined;
            if (isMessageMenuTrigger(element)) {
                select(event);
            } else if (target && !menu?.root.contains(element ?? null)) {
                // Removing a row on pointerdown can move a reaction under the pointer
                // before click dispatch. Leave the native layout stable until click.
                clear();
            }
        },
        { capture: true }
    );
    ctx.listen(
        options.waitForDismissal ? window : document,
        "keydown",
        event => {
            if ((event as KeyboardEvent).key === "Escape") clear();
        },
        { capture: options.waitForDismissal === true }
    );
    if (options.waitForDismissal) {
        ctx.listen(
            document,
            "pointerdown",
            () => {
                activation++;
            },
            { capture: true }
        );
    }
    if (typeof window !== "undefined") ctx.listen(window, "blur", clear);
    ctx.dispose(clear);
}

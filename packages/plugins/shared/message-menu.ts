import type { PluginContext } from "@whatsforge/core";
import {
    appendNativeMenuItem,
    dismissNativeMenu,
    type NativeActionMenu,
    nativeActionMenu
} from "./native-menu";
import { isMessageBubble } from "./safety";

/** Current Desktop puts the trigger on a role=button div, outside its SVG. */
export function isMessageMenuTrigger(element: Element | null | undefined): boolean {
    return Boolean(
        element?.closest(
            "[data-js-context-icon], [data-testid='icon-down-context'], [data-icon='down-context'], [data-testid='msg-menu']"
        )
    );
}

/** Contributes only after an identified message opens a native menu. */
export function messageMenuAction(
    ctx: PluginContext,
    className: string,
    label: string,
    invoke: (id: string, bubble: HTMLElement) => void
): void {
    let target: { id: string; bubble: HTMLElement } | undefined;
    let menu: NativeActionMenu | undefined;
    let removeItem: (() => void) | undefined;
    const clear = () => {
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
        )
            return clear();
        const host = menu ?? nativeActionMenu();
        if (!host || host.list.querySelector(`.${className}`)) return;
        menu = host;
        const item = document.createElement("button");
        item.type = "button";
        item.className = className;
        item.setAttribute("role", "menuitem");
        item.textContent = label;
        item.style.cssText =
            "display:flex;align-items:center;width:100%;min-height:40px;padding:8px 16px;border:0;background:transparent;color:inherit;font:inherit;text-align:start;cursor:pointer";
        item.addEventListener("click", () => {
            const current = target;
            clear();
            dismissNativeMenu(host);
            if (current?.bubble.isConnected && current.bubble.dataset.id === current.id)
                invoke(current.id, current.bubble);
        });
        removeItem = appendNativeMenuItem(host, item);
        ctx.reportFeature?.(label, "ready", "Available in the native message context menu.");
    };
    const select = (event: Event) => {
        clear();
        const element = event.target instanceof Element ? event.target : undefined;
        const bubble = element?.closest<HTMLElement>("div[data-id]");
        if (!bubble || !isMessageBubble(bubble) || !bubble.closest("#main")) return;
        target = { id: bubble.dataset.id!, bubble };
        mount();
    };
    ctx.listen(document, "contextmenu", select, { capture: true });
    ctx.listen(
        document,
        "click",
        event => {
            const element = event.target instanceof Element ? event.target : undefined;
            if (isMessageMenuTrigger(element)) select(event);
            // Removing a row on pointerdown can move a reaction under the pointer
            // before click dispatch. Leave the native layout stable until click.
            else if (target && !menu?.root.contains(element ?? null)) clear();
        },
        { capture: true }
    );
    ctx.listen(document, "keydown", event => {
        if ((event as KeyboardEvent).key === "Escape") clear();
    });
    if (document.body) ctx.observe(document.body, { childList: true, subtree: true }, mount);
    ctx.dispose(clear);
}

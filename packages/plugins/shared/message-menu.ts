import type { PluginContext } from "@whatsforge/core";
import { isMessageBubble } from "./safety";
import { isVisibleElement } from "./surfaces";

/** Contributes only after an identified message opens a native menu. */
export function messageMenuAction(
    ctx: PluginContext,
    className: string,
    label: string,
    invoke: (id: string, bubble: HTMLElement) => void
): void {
    let target: { id: string; bubble: HTMLElement } | undefined;
    let menu: HTMLElement | undefined;
    const clear = () => {
        document.querySelectorAll(`.${className}`).forEach(item => {
            item.remove();
        });
        target = undefined;
        menu = undefined;
    };
    const mount = () => {
        if (!target) return;
        if (
            !target.bubble.isConnected ||
            target.bubble.dataset.id !== target.id ||
            (menu && !menu.isConnected)
        )
            return clear();
        const host = [
            ...document.querySelectorAll<HTMLElement>("[role='menu'], [data-testid='context-menu']")
        ].find(isVisibleElement);
        if (!host || host.querySelector(`.${className}`)) return;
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
            if (current?.bubble.isConnected && current.bubble.dataset.id === current.id)
                invoke(current.id, current.bubble);
        });
        host.append(item);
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
        "pointerdown",
        event => {
            const element = event.target instanceof Element ? event.target : undefined;
            if (element?.closest("[data-icon='down-context'], [data-testid='msg-menu']")) select(event);
            else if (target && !menu?.contains(element ?? null)) clear();
        },
        { capture: true }
    );
    ctx.listen(document, "keydown", event => {
        if ((event as KeyboardEvent).key === "Escape") clear();
    });
    if (document.body) ctx.observe(document.body, { childList: true, subtree: true }, mount);
    ctx.dispose(clear);
}

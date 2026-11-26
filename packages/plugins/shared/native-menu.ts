import { isVisibleElement } from "./surfaces";

export interface NativeActionMenu {
    root: HTMLElement;
    list: HTMLElement;
    template: HTMLElement;
}

const menuHeights = new WeakMap<HTMLElement, { users: number; restore: () => void }>();

function retainMenuHeight(list: HTMLElement): () => void {
    let state = menuHeights.get(list);
    if (!state) {
        // The reaction tray is anchored to the menu's initial rectangle. Growing
        // a bottom-aligned menu afterwards moves it over that separate tray.
        const height = list.clientHeight;
        const properties = height > 0 ? { "max-height": `${height}px`, "overflow-y": "auto" } : {};
        const previous = Object.keys(properties).map(name => ({
            name,
            value: list.style.getPropertyValue(name),
            priority: list.style.getPropertyPriority(name)
        }));
        for (const [name, value] of Object.entries(properties)) list.style.setProperty(name, value);
        state = {
            users: 0,
            restore: () => {
                for (const { name, value, priority } of previous) {
                    if (list.style.getPropertyValue(name) !== properties[name as keyof typeof properties])
                        continue;
                    if (value) list.style.setProperty(name, value, priority);
                    else list.style.removeProperty(name);
                }
            }
        };
        menuHeights.set(list, state);
    }
    state.users++;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        if (--state.users === 0) {
            state.restore();
            menuHeights.delete(list);
        }
    };
}

/** BaseMenu's role belongs to the outer popover, not its painted/scrolled item list. */
export function nativeActionMenu(): NativeActionMenu | undefined {
    const roots = [...document.querySelectorAll<HTMLElement>("[role='menu'], [data-testid='context-menu']")];
    for (const root of roots.reverse()) {
        if (!isVisibleElement(root) || root.closest(".wf-ignore-context-menu")) continue;
        const horizontal = (element: HTMLElement) => {
            const style = getComputedStyle(element);
            return /flex/.test(style.display) && /^(row|row-reverse)$/.test(style.flexDirection);
        };
        // WDS renders reaction trays as horizontal role=menu surfaces too.
        if (horizontal(root)) continue;
        const items = [
            ...root.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemcheckbox'], button")
        ].filter(
            item =>
                !item.className.includes("wf-") &&
                item.closest("[role='menu'], [data-testid='context-menu']") === root &&
                isVisibleElement(item)
        );
        for (const template of items) {
            const list = template.parentElement;
            if (!list || horizontal(list)) continue;
            // A nested submenu or a reaction button is not an action-list anchor.
            if (items.filter(item => item.parentElement === list).length < 2 && list !== root) continue;
            return { root, list, template };
        }
    }
    return undefined;
}

/** Include contributed rows in the same keyboard order as the host's rows. */
export function appendNativeMenuItem(menu: NativeActionMenu, item: HTMLElement): () => void {
    const releaseHeight = retainMenuHeight(menu.list);
    menu.list.append(item);
    const navigate = (event: KeyboardEvent) => {
        if (
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
        )
            return;
        const target = event.target instanceof Element ? event.target : undefined;
        if (
            !target ||
            target.closest("[role='menu'], [role='listbox'], [data-testid='context-menu']") !== menu.root
        )
            return;
        const candidates = [
            ...menu.list.querySelectorAll<HTMLElement>("[role^='menuitem'], [role='option'], button")
        ];
        const items = candidates.filter(
            row =>
                !candidates.some(parent => parent !== row && parent.contains(row)) &&
                row.getAttribute("aria-disabled") !== "true" &&
                !row.matches(":disabled") &&
                isVisibleElement(row)
        );
        const index = items.findIndex(row => row === target || row.contains(target));
        if (index < 0 || !items.length) return;
        const next =
            event.key === "Home"
                ? 0
                : event.key === "End"
                  ? items.length - 1
                  : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        event.preventDefault();
        event.stopImmediatePropagation();
        items[next]!.focus();
    };
    menu.root.addEventListener("keydown", navigate, true);
    return () => {
        menu.root.removeEventListener("keydown", navigate, true);
        item.remove();
        releaseHeight();
    };
}

export function dismissNativeMenu(menu: NativeActionMenu): void {
    menu.root.dispatchEvent(
        new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            keyCode: 27,
            which: 27,
            bubbles: true
        })
    );
}

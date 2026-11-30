import type { PluginContext } from "@whatsforge/core";
import { nativeActionButton } from "../shared/native-actions";
import { appendNativeMenuItem, dismissNativeMenu, type NativeActionMenu } from "../shared/native-menu";
import { nativeProps } from "../shared/react-props";
import { jidOf } from "../shared/safety";
import { findInfoSurface, isVisibleElement } from "../shared/surfaces";

const TONE_ICON_SVG =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M9 18V5l12-2v13M9 8l12-2"/><ellipse cx="6" cy="18" rx="3" ry="2"/><ellipse cx="18" cy="16" rx="3" ry="2"/></svg>';

export function hookNativeTonePicker(
    ctx: PluginContext,
    options: {
        label(jid: string): string | undefined;
        open(jid: string): void;
        native(jid: string): void;
    }
): void {
    let target: { button: HTMLElement; jid: string } | undefined;
    let menu: NativeActionMenu | undefined;
    let remove: (() => void) | undefined;
    let menuObserver: MutationObserver | undefined;
    const labels = new Map<Text, { raw: string; value: string }>();

    const disconnectObserver = () => {
        menuObserver?.disconnect();
        menuObserver = undefined;
    };

    const clear = () => {
        disconnectObserver();
        remove?.();
        remove = undefined;
        menu = undefined;
        target = undefined;
    };

    const toneTarget = (button: HTMLElement) => {
        if (button.closest("[data-testid*='calls-section']")) return undefined;
        if (button.closest("[role='menu'], [role='listbox'], [role='option'], [role='menuitem']")) {
            return undefined;
        }
        const tone = nativeProps(button, p => typeof p.onToneSelect === "function" && "initialTone" in p);
        const owner = nativeProps(button, p => Boolean(p.chat?.id));
        const jid = jidOf(owner?.chat?.id);
        return tone && jid ? { button, jid } : undefined;
    };

    const restoreLabels = () => {
        for (const [node, state] of labels) {
            if (node.data === state.value) node.data = state.raw;
        }
        labels.clear();
    };

    const toneButtonContainers = (): HTMLElement[] => {
        const containers: HTMLElement[] = [];
        const info = findInfoSurface();
        if (info) containers.push(info);
        for (const dialog of document.querySelectorAll<HTMLElement>("[role='dialog']")) {
            if (isVisibleElement(dialog) && !containers.includes(dialog)) {
                containers.push(dialog);
            }
        }
        // Fallback for standalone notifications settings sections outside drawers/dialogs.
        if (containers.length === 0) {
            const pane = document.querySelector<HTMLElement>("#pane-side, #app");
            if (pane?.querySelector("[data-testid*='tone'], [data-icon*='notification']")) {
                containers.push(pane);
            } else if (!document.querySelector("#app")) {
                containers.push(document.body);
            }
        }
        return containers;
    };

    const scan = () => {
        for (const [node] of labels) {
            if (!node.isConnected) labels.delete(node);
        }

        const containers = toneButtonContainers();
        if (containers.length === 0 && !target) return;

        for (const container of containers) {
            for (const button of container.querySelectorAll<HTMLElement>("button, [role='button']")) {
                const info = toneTarget(button);
                if (!info) continue;
                const label = options.label(info.jid);
                const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
                while (walker.nextNode()) {
                    const node = walker.currentNode as Text;
                    if (!node.data.trim() || node.parentElement?.closest("svg")) continue;
                    const old = labels.get(node);
                    if (!label) {
                        if (old && node.data === old.value) node.data = old.raw;
                        labels.delete(node);
                    } else {
                        labels.set(node, {
                            raw: old && node.data === old.value ? old.raw : node.data,
                            value: label
                        });
                        if (node.data !== label) node.data = label;
                    }
                    break;
                }
            }
        }

        if (!target) return;
        if (
            !target.button.isConnected ||
            toneTarget(target.button)?.jid !== target.jid ||
            (menu && !menu.root.isConnected)
        ) {
            clear();
            return;
        }
        if (remove) return;

        const template = [
            ...document.querySelectorAll<HTMLElement>(
                "[role='option'], [role='menuitemradio'], [role='menuitem']"
            )
        ].find(
            row =>
                isVisibleElement(row) &&
                nativeProps(
                    row,
                    p => typeof p.optionId === "string" && /^-?\d+$/.test(p.optionId) && "primary" in p
                )
        );
        const list = template?.parentElement;
        const root = template?.closest<HTMLElement>("[role='listbox'], [role='menu']");
        if (!template || !list || !root) return;

        menu = { root, list, template };
        const host = menu;
        const selected = target;
        const item = nativeActionButton(
            template,
            TONE_ICON_SVG,
            "wf-custom-tone-option",
            "wf-custom-tone-label"
        );
        item.querySelector(".wf-custom-tone-label")!.textContent = "Custom…";
        item.dataset.wfJid = selected.jid;
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", String(Boolean(options.label(selected.jid))));
        item.addEventListener("click", event => {
            event.preventDefault();
            event.stopPropagation();
            const valid = selected.button.isConnected && toneTarget(selected.button)?.jid === selected.jid;
            clear();
            dismissNativeMenu(host);
            if (valid) options.open(selected.jid);
        });
        remove = appendNativeMenuItem(host, item);
        list.prepend(item);
        disconnectObserver();
        ctx.reportFeature?.(
            "Per-chat sound picker",
            "ready",
            "Custom sound is inside the native notification tone menu."
        );
    };

    const watchForPortalMenu = () => {
        if (menuObserver || typeof MutationObserver === "undefined" || !document.body) return;
        try {
            menuObserver = new MutationObserver(() => {
                if (target) scan();
            });
            menuObserver.observe(document.body, { childList: true, subtree: true });
        } catch {
            menuObserver = undefined;
        }
    };

    ctx.listen(
        document,
        "click",
        event => {
            const element = event.target instanceof Element ? event.target : undefined;
            const option = element?.closest<HTMLElement>(
                "[role='option'], [role='menuitemradio'], [role='menuitem']"
            );
            if (option && menu?.root.contains(option) && !option.matches(".wf-custom-tone-option")) {
                const preview = element?.closest("button");
                if (preview && preview !== option && option.contains(preview)) return;
                if (target) options.native(target.jid);
                restoreLabels();
                clear();
                return;
            }
            const button = element?.closest<HTMLElement>("button, [role='button']");
            const next = button ? toneTarget(button) : undefined;
            if (next) {
                clear();
                target = next;
                watchForPortalMenu();
                ctx.timeout(scan, 0);
            } else if (target && !menu?.root.contains(element ?? null)) {
                clear();
            } else {
                ctx.timeout(scan, 100);
            }
        },
        { capture: true }
    );

    ctx.listen(
        document,
        "keydown",
        event => {
            const key = (event as KeyboardEvent).key;
            if (key === "Escape") {
                clear();
                return;
            }
            if (key !== "Enter" && key !== " ") return;
            const element = event.target instanceof Element ? event.target : undefined;
            const option = element?.closest("[role='option'], [role^='menuitem']");
            if (
                !target ||
                !option ||
                !menu?.root.contains(option) ||
                option.matches(".wf-custom-tone-option")
            ) {
                return;
            }
            const preview = element?.closest("button");
            if (preview && preview !== option && option.contains(preview)) return;
            options.native(target.jid);
            restoreLabels();
            clear();
        },
        { capture: true }
    );

    ctx.style(`
.wf-custom-tone-option.wf-native-action-fallback {
    display: flex;
    align-items: center;
    gap: 16px;
    width: 100%;
    padding: 12px 16px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: start;
    cursor: pointer;
}
.wf-custom-tone-option:hover,
.wf-custom-tone-option:focus-visible {
    background: var(--background-default-hover, #ffffff12);
}
`);

    ctx.interval(scan, 1500);
    ctx.dispose(() => {
        clear();
        restoreLabels();
    });
    scan();
}

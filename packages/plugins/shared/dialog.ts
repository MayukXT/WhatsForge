const dialogs: HTMLElement[] = [];
const closers = new WeakMap<HTMLElement, () => void>();
const FOCUSABLE =
    "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex='0']";

function getFocusableElements(modal: HTMLElement): HTMLElement[] {
    return [...modal.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(element => {
        const style = getComputedStyle(element);
        return !element.closest("[hidden]") && style.display !== "none" && style.visibility !== "hidden";
    });
}

function findMatchingAction(
    target: Element | undefined,
    modal: HTMLElement,
    actions: Record<string, () => void>
): (() => void) | undefined {
    if (!target) return undefined;
    const match = Object.entries(actions).find(([selector]) => {
        const button = target.closest(selector);
        return button && modal.contains(button) && !button.matches(":disabled, [aria-disabled='true']");
    });
    return match?.[1];
}

/** Shared modal behavior. All removal paths must use closeDialog for focus cleanup. */
export function closeDialog(backdrop: HTMLElement | null | undefined): void {
    if (!backdrop) return;
    const close = closers.get(backdrop);
    if (close) close();
    else backdrop.remove();
}

export function openDialog(
    backdrop: HTMLElement,
    label: string,
    onClose: () => void,
    initial?: string,
    actions: Record<string, () => void> = {}
): void {
    const previous = document.activeElement;
    const modal = backdrop.firstElementChild as HTMLElement;
    backdrop.classList.add("wf-dialog-backdrop");
    modal.classList.add("wf-dialog");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", label);
    modal.tabIndex = -1;

    const isTop = () => dialogs.at(-1) === backdrop;
    let focusing = false;
    const focusInitial = () => {
        if (focusing || !isTop() || !modal.isConnected) return;
        focusing = true;
        try {
            const firstTarget = initial
                ? modal.querySelector<HTMLElement>(initial)
                : getFocusableElements(modal)[0];
            (firstTarget ?? modal).focus({ preventScroll: true });
        } finally {
            focusing = false;
        }
    };

    const click = (event: MouseEvent) => {
        if (!isTop()) return;
        const target = event.target instanceof Element ? event.target : undefined;
        const actionHandler = findMatchingAction(target, modal, actions);
        if (event.target !== backdrop && !actionHandler) return;
        // The host may stop document-level events for its own menu/focus scopes.
        // Route only this top dialog's explicit actions before that boundary.
        event.preventDefault();
        event.stopImmediatePropagation();
        if (actionHandler) actionHandler();
        else closeDialog(backdrop);
    };

    const keydown = (event: KeyboardEvent) => {
        if (!isTop()) return;
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopImmediatePropagation();
            closeDialog(backdrop);
            return;
        }
        if (event.key !== "Tab") return;

        const controls = getFocusableElements(modal);
        const index = controls.indexOf(document.activeElement as HTMLElement);
        const atBoundary =
            !controls.length || index < 0 || (event.shiftKey ? index === 0 : index === controls.length - 1);
        if (atBoundary) {
            event.preventDefault();
            ((event.shiftKey ? controls.at(-1) : controls[0]) ?? modal).focus();
        }
    };

    const focus = (event: FocusEvent) => {
        if (!isTop() || !(event.target instanceof Node)) return;
        // A host menu may still own a focus trap while React dismisses it.
        // Keep this modal's focus events out of that trap; otherwise each trap
        // synchronously redirects the other and blocks the renderer.
        event.stopImmediatePropagation();
        if (!modal.contains(event.target)) focusInitial();
    };

    closers.set(backdrop, () => {
        const restore = isTop();
        closers.delete(backdrop);
        const index = dialogs.indexOf(backdrop);
        if (index >= 0) dialogs.splice(index, 1);
        window.removeEventListener("keydown", keydown, true);
        window.removeEventListener("click", click, true);
        window.removeEventListener("focus", focus, true);
        window.removeEventListener("focusin", focus, true);
        backdrop.remove();
        onClose();
        if (restore && previous instanceof HTMLElement && previous.isConnected) previous.focus();
    });

    backdrop.addEventListener("click", event => {
        if (event.target === backdrop && isTop()) closeDialog(backdrop);
    });

    const style = document.createElement("style");
    style.textContent = DIALOG_CSS;
    backdrop.append(style);
    document.body.append(backdrop);
    dialogs.push(backdrop);
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("click", click, true);
    window.addEventListener("focus", focus, true);
    window.addEventListener("focusin", focus, true);
    focusInitial();
}

const DIALOG_CSS = `
.wf-dialog-backdrop {
    position: fixed;
    inset: 0;
    z-index: 10020;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: rgb(0 0 0 / 55%);
}
.wf-dialog-backdrop .wf-dialog {
    box-sizing: border-box;
    width: min(560px, 100%);
    max-height: calc(100dvh - 32px);
    overflow: auto;
    border: 1px solid var(--border-default, #3b4145);
    border-radius: 25px;
    background: var(--background-default, #111b21);
    color: var(--text-primary, #e9edef);
    box-shadow: none;
    animation: none;
    font: inherit;
}
.wf-dialog :is(h3, p, label, span) {
    color: inherit;
}
.wf-dialog :is(input:not([type=radio]):not([type=file]), select, textarea) {
    box-sizing: border-box;
    max-width: 100%;
    background: var(--input-background, #202c33);
    color: var(--text-primary, #e9edef);
    border: 1px solid var(--border-default, #3b4145);
}
.wf-dialog-backdrop .wf-dialog button {
    font: inherit;
    cursor: pointer;
    border-radius: 999px;
    min-height: 32px;
}
@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
    .wf-dialog-backdrop .wf-dialog button { transition: scale 120ms cubic-bezier(0.23, 1, 0.32, 1); }
    .wf-dialog-backdrop .wf-dialog button:not(:disabled):not(:focus-visible):active {
        scale: 0.97;
        transition-duration: 75ms;
    }
}
.wf-dialog-backdrop .wf-dialog :is(input:not([type=radio]):not([type=file]), select) {
    border-radius: 999px;
    min-height: 32px;
    padding: 6px 12px;
}
.wf-dialog-backdrop .wf-dialog :is(.wf-sb-btn-save, .wf-direct-submit) {
    color: #092416;
}
.wf-dialog :focus-visible {
    outline: 2px solid var(--wf-green, var(--WDS-accent, #25d366));
    outline-offset: 3px;
}
.wf-dialog pre {
    white-space: pre-wrap;
    overflow-wrap: anywhere;
}
@media (prefers-reduced-motion: reduce) {
    .wf-dialog * {
        animation: none !important;
        transition: none !important;
    }
}
`;

const dialogs: HTMLElement[] = [];
const closers = new WeakMap<HTMLElement, () => void>();
const FOCUSABLE =
    "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex='0']";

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
    initial?: string
): void {
    const previous = document.activeElement;
    const modal = backdrop.firstElementChild as HTMLElement;
    backdrop.classList.add("wf-dialog-backdrop");
    modal.classList.add("wf-dialog");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", label);
    modal.tabIndex = -1;
    const focusable = () =>
        [...modal.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(element => {
            const style = getComputedStyle(element);
            return !element.closest("[hidden]") && style.display !== "none" && style.visibility !== "hidden";
        });
    const focusInitial = () =>
        (initial ? modal.querySelector<HTMLElement>(initial) : (focusable()[0] ?? modal))?.focus();
    const isTop = () => dialogs.at(-1) === backdrop;
    const keydown = (event: KeyboardEvent) => {
        if (!isTop()) return;
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopImmediatePropagation();
            closeDialog(backdrop);
        } else if (event.key === "Tab") {
            const controls = focusable();
            const index = controls.indexOf(document.activeElement as HTMLElement);
            if (
                !controls.length ||
                index < 0 ||
                (event.shiftKey ? index === 0 : index === controls.length - 1)
            ) {
                event.preventDefault();
                ((event.shiftKey ? controls.at(-1) : controls[0]) ?? modal).focus();
            }
        }
    };
    const focusin = (event: FocusEvent) => {
        if (isTop() && !modal.contains(event.target as Node)) focusInitial();
    };
    closers.set(backdrop, () => {
        const restore = isTop();
        closers.delete(backdrop);
        const index = dialogs.indexOf(backdrop);
        if (index >= 0) dialogs.splice(index, 1);
        document.removeEventListener("keydown", keydown, true);
        document.removeEventListener("focusin", focusin);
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
    document.addEventListener("keydown", keydown, true);
    document.addEventListener("focusin", focusin);
    focusInitial();
}

const DIALOG_CSS = `
.wf-dialog-backdrop { position:fixed; inset:0; z-index:10020; display:flex; align-items:center; justify-content:center; padding:16px; background:rgb(0 0 0 / 55%); }
.wf-dialog-backdrop .wf-dialog { box-sizing:border-box; width:min(560px,100%); max-height:calc(100dvh - 32px); overflow:auto; border:1px solid var(--border-default,#3b4145); border-radius:25px; background:var(--background-default,#111b21); color:var(--text-primary,#e9edef); box-shadow:none; animation:none; font:inherit; }
.wf-dialog :is(h3,p,label,span) { color:inherit; }
.wf-dialog :is(input:not([type=radio]):not([type=file]),select,textarea) { box-sizing:border-box; max-width:100%; background:var(--input-background,#202c33); color:var(--text-primary,#e9edef); border:1px solid var(--border-default,#3b4145); }
.wf-dialog-backdrop .wf-dialog button { font:inherit; cursor:pointer; border-radius:999px; min-height:32px; }
.wf-dialog-backdrop .wf-dialog :is(input:not([type=radio]):not([type=file]),select) { border-radius:999px; min-height:32px; padding:6px 12px; }
.wf-dialog-backdrop .wf-dialog :is(.wf-sb-btn-save,.wf-wp-btn-save,.wf-direct-submit) { color:#092416; }
.wf-dialog :focus-visible { outline:2px solid var(--primary,#25d366); outline-offset:3px; }
.wf-dialog pre { white-space:pre-wrap; overflow-wrap:anywhere; }
@media (prefers-reduced-motion:reduce) { .wf-dialog * { animation:none !important; transition:none !important; } }
`;

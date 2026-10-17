/** Copy only the host's presentational shape. React handlers and identities stay behind. */
export function nativeActionButton(
    template: HTMLElement | undefined,
    iconSvg: string,
    className: string,
    labelClass: string
): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `${template?.className ?? ""} ${className}`.trim();
    if (template) button.style.cssText = template.style.cssText;
    const nativeIcon = template?.querySelector("svg");
    let text: Text | undefined;
    if (template) {
        const walker = document.createTreeWalker(template, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            const node = walker.currentNode as Text;
            if (node.textContent?.trim() && !node.parentElement?.closest("svg")) {
                text = node;
                break;
            }
        }
    }
    const label = document.createElement("span");
    label.className = labelClass;
    const holder = document.createElement("span");
    holder.innerHTML = iconSvg;
    const icon = holder.firstElementChild!;
    icon.setAttribute("aria-hidden", "true");
    if (nativeIcon) {
        for (const name of ["class", "style", "width", "height"]) {
            const value = nativeIcon.getAttribute(name);
            if (value) icon.setAttribute(name, value);
        }
    }
    const copy = (node: Node): Node | undefined => {
        if (node === text) return label;
        if (node === nativeIcon) return icon;
        if (
            !(node instanceof HTMLElement) ||
            (!node.contains(text ?? null) && !node.contains(nativeIcon ?? null))
        )
            return;
        const shell = document.createElement(node.tagName);
        for (const name of ["class", "style", "dir"]) {
            const value = node.getAttribute(name);
            if (value) shell.setAttribute(name, value);
        }
        for (const child of node.childNodes) {
            const cloned = copy(child);
            if (cloned) shell.append(cloned);
        }
        return shell;
    };
    if (template && text && nativeIcon) {
        for (const child of template.childNodes) {
            const cloned = copy(child);
            if (cloned) button.append(cloned);
        }
    } else {
        button.classList.add("wf-native-action-fallback");
        button.append(icon, label);
    }
    return button;
}

/**
 * Defensive DOM bridges shared by plugins that add actions to WhatsApp-owned
 * surfaces. These are deliberately optional: if a release removes the
 * anchor, the plugin leaves the native UI alone instead of guessing.
 */
import { reactFiber as sharedReactFiber } from "./react-props";
import { jidOf, safeJid } from "./safety";

type UnknownRecord = Record<string, unknown>;

const INFO_SURFACE_SELECTORS = [
    "div[data-testid='chat-info-drawer']",
    "div[data-testid='contact-info-drawer']",
    "#app [role='complementary']",
    "#app [role='region']"
];

const TARGET_ATTRIBUTES = [
    "data-jid",
    "data-contact-jid",
    "data-contact-id",
    "data-user-jid",
    "data-participant-jid",
    "data-id"
] as const;

const TARGET_KEYS = [
    "jid",
    "wid",
    "participant",
    "contact",
    "user",
    "chat",
    "id",
    "data",
    "model",
    "item"
] as const;

function record(value: unknown): UnknownRecord | undefined {
    return value && typeof value === "object" ? (value as UnknownRecord) : undefined;
}

/** Visibility check that stays safe while WhatsApp is replacing a subtree. */
export function isVisibleElement(element: Element | null): element is HTMLElement {
    if (!element) return false;
    const node = element as HTMLElement;
    try {
        if (!node.isConnected) return false;
        const style = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    } catch {
        // A half-constructed WebView node is not a reason to crash a plugin.
        return false;
    }
}

function infoLike(element: HTMLElement): boolean {
    const testid = element.getAttribute("data-testid") || "";
    if (testid === "chat-info-drawer" || testid === "contact-info-drawer") return true;
    return Boolean(
        element.querySelector("header, [data-testid='contact-info-header']") && element.querySelector("img")
    );
}

/** Finds the current Contact Info/Chat Info drawer without depending on CSS modules. */
export function findInfoSurface(): HTMLElement | undefined {
    if (typeof document === "undefined") return undefined;

    for (const selector of INFO_SURFACE_SELECTORS) {
        let candidates: NodeListOf<HTMLElement>;
        try {
            candidates = document.querySelectorAll<HTMLElement>(selector);
        } catch {
            continue;
        }
        for (const candidate of candidates) {
            if (infoLike(candidate) && isVisibleElement(candidate)) return candidate;
        }
    }
    return undefined;
}

function attributeJid(element: Element | null): string {
    if (!element) return "";
    for (const attribute of TARGET_ATTRIBUTES) {
        const value = safeJid(element.getAttribute(attribute) || "");
        if (value) return value;
    }
    return "";
}

function jidFromValue(value: unknown, depth = 0, seen = new Set<object>()): string {
    try {
        const direct = jidOf(value);
        if (direct) return direct;
    } catch {
        return "";
    }

    if (depth >= 3) return "";
    const object = record(value);
    if (!object || seen.has(object)) return "";
    seen.add(object);

    for (const key of TARGET_KEYS) {
        let nested: unknown;
        try {
            nested = object[key];
        } catch {
            continue;
        }
        const found = jidFromValue(nested, depth + 1, seen);
        if (found) return found;
    }
    return "";
}

function reactFiber(element: Element): UnknownRecord | undefined {
    return sharedReactFiber(element) as UnknownRecord | undefined;
}

function reactProps(fiber: UnknownRecord): UnknownRecord | undefined {
    return record(fiber.memoizedProps) || record(fiber.pendingProps);
}

/** The native speed pill is present but hidden until its voice note is played. */
export function isVoiceSpeedControl(element: Element): boolean {
    let fiber = reactFiber(element);
    for (let depth = 0; fiber && depth < 8; depth++) {
        const props = reactProps(fiber);
        if (typeof props?.playbackRate === "number" && typeof props.playbackRateButtonIsVisible === "boolean")
            return props.playbackRateButtonIsVisible && element.getAttribute("aria-hidden") !== "true";
        fiber = record(fiber.return);
    }
    return false;
}

/** The native selection includes offscreen messages and album parents. */
export function selectedMessagesAt(element: Element): UnknownRecord[] | undefined {
    let fiber = reactFiber(element);
    for (let depth = 0; fiber && depth < 48; depth++) {
        const props = reactProps(fiber);
        const selection = record(props?.selectedMessages);
        if (typeof selection?.getSelected === "function") {
            try {
                const selected = (selection.getSelected as () => unknown).call(selection);
                return Array.isArray(selected) ? selected.filter(value => record(value)) : undefined;
            } catch {
                return undefined;
            }
        }
        fiber = record(fiber.return);
    }
    return undefined;
}

/**
 * Gets a target JID from React's own local props only as a last-resort bridge.
 * It is isolated and guarded because React's private property names are not a
 * public API; a future rename simply hides the optional action.
 */
export function reactTargetJid(element: Element | null, boundary?: Element): string {
    if (!element) return "";
    let fiber = reactFiber(element);
    for (let depth = 0; fiber && depth < 12; depth += 1) {
        const node = fiber.stateNode;
        if (boundary && node instanceof Element && !boundary.contains(node)) break;
        const props = reactProps(fiber);
        if (props) {
            for (const key of TARGET_KEYS) {
                let value: unknown;
                try {
                    value = props[key];
                } catch {
                    continue;
                }
                const found = jidFromValue(value);
                if (found) return found;
            }
        }
        fiber = record(fiber.return);
    }
    return "";
}

/**
 * Resolves the person represented by an open info surface. Header/hero nodes
 * are checked before the drawer root so a group member drawer cannot silently
 * fall back to the group chat model.
 */
export function targetJidFromInfoSurface(surface: HTMLElement): string {
    const header = surface.querySelector<HTMLElement>(
        "[data-testid='contact-info-header'], [data-testid='chat-info-header'], header"
    );
    const avatar = header?.querySelector<HTMLImageElement>("img");
    const candidates = [header, avatar, avatar?.parentElement, surface].filter(
        (element): element is HTMLElement => Boolean(element)
    );

    // Participant/common-group lists are not evidence of the drawer's owner.
    const explicit = new Set(candidates.map(attributeJid).filter(Boolean));
    if (explicit.size > 1) return "";
    if (explicit.size === 1) return [...explicit][0] ?? "";
    for (const candidate of candidates) {
        const react = reactTargetJid(candidate, surface);
        if (react) return react;
    }
    return "";
}

/** Contact action tiles are wrapped by WDS; header Close/Edit buttons are a different rail. */
export function infoActionRail(surface: HTMLElement): HTMLElement | undefined {
    const action = (button: Element): boolean => {
        const markers = [
            button.getAttribute("data-testid") ?? "",
            ...[...button.querySelectorAll("svg title, [data-icon]")].map(
                icon => icon.getAttribute("data-icon") ?? icon.textContent ?? ""
            )
        ];
        if (
            markers.some(marker =>
                /^chat_info_.+_action_tile$|^(?:ic-call|ic-videocam|ic-search|wds-ic-chat)$/.test(marker)
            )
        )
            return true;
        let fiber = reactFiber(button);
        for (let depth = 0; fiber && depth < 10; depth++, fiber = record(fiber.return)) {
            const props = reactProps(fiber);
            if (typeof props?.testid === "string" && /^chat_info_.+_action_tile$/.test(props.testid))
                return true;
            if (fiber.stateNode instanceof Element && !surface.contains(fiber.stateNode)) break;
        }
        return false;
    };
    const candidates = [...surface.querySelectorAll<HTMLElement>("div, section")]
        .filter(element => {
            if (element.closest("header, [role='tablist'], [role='list'], [role='listitem']")) return false;
            const children = [...element.children].filter(
                child => !child.matches(".wf-rail-ignore-btn, .wf-rail-ignore-slot")
            );
            if (children.length < 2 || children.length > 6) return false;
            const buttons = children.flatMap(child => {
                if (child.matches("button, [role='button']")) return [child];
                const nested = child.querySelectorAll("button, [role='button']");
                return nested.length === 1 ? [nested[0]!] : [];
            });
            if (buttons.length !== children.length || buttons.filter(action).length < 2) return false;
            if (!isVisibleElement(element)) return false;
            const firstTop = buttons[0]!.getBoundingClientRect().top;
            return buttons.every(button => Math.abs(button.getBoundingClientRect().top - firstTop) <= 18);
        })
        .map(element => ({ element, top: element.getBoundingClientRect().top }));
    candidates.sort((a, b) => a.top - b.top);
    return candidates[0]?.element;
}

/** Only positive host markers identify Status. Media or a dialog alone never does. */
export function findStatusViewer(): HTMLElement | undefined {
    return [
        ...document.querySelectorAll<HTMLElement>(
            "[data-animate-status-v3-modal='true'], [data-testid='status-v3-modal']"
        )
    ].find(isVisibleElement);
}

export function statusActions(viewer: HTMLElement): HTMLElement | undefined {
    const header = viewer.querySelector<HTMLElement>("header");
    const actions = header?.querySelector<HTMLElement>("[role='toolbar']") ?? header;
    return actions && isVisibleElement(actions) ? actions : undefined;
}

export const CHAT_ROW_SELECTOR = "[role='listitem'], [role='row']";

/** Archive/search lists may live outside pane-side. Require an actual unread chat identity there. */
export function receiptChatRows(): HTMLElement[] {
    const rows = new Set<HTMLElement>();
    for (const row of document.querySelectorAll<HTMLElement>(
        `#pane-side [role='listitem'], #pane-side [role='row']`
    )) {
        if (
            !row.closest(
                "#main, [role='dialog'], [data-testid='contact-info-drawer'], [data-testid='chat-info-drawer']"
            )
        ) {
            rows.add(row);
        }
    }
    for (const marker of document.querySelectorAll<HTMLElement>(
        "[data-testid='icon-unread-count'], .wf-mark-read-row-btn"
    )) {
        if (marker.closest("#pane-side")) continue;
        const row = marker.closest<HTMLElement>(CHAT_ROW_SELECTOR);
        if (
            !row ||
            rows.has(row) ||
            row.closest(
                "#main, [role='dialog'], [data-testid='contact-info-drawer'], [data-testid='chat-info-drawer']"
            )
        ) {
            continue;
        }
        if (chatJidFromRow(row)) rows.add(row);
    }
    return [...rows];
}

function fiberProps(element: Element): UnknownRecord[] {
    const output: UnknownRecord[] = [];
    let fiber = reactFiber(element);
    for (let depth = 0; fiber && depth < 12; depth += 1) {
        const host = fiber.stateNode;
        if (host instanceof Element && host !== element && !element.contains(host)) break;
        const props = reactProps(fiber);
        if (props) output.push(props);
        fiber = record(fiber.return);
    }
    return output;
}

function modelLooksLikeChat(value: unknown): value is UnknownRecord {
    const object = record(value);
    return Boolean(object && (jidOf(object.id) || jidOf(object)));
}

function chatModelFromProps(propsList: UnknownRecord[]): UnknownRecord | undefined {
    for (const props of propsList) {
        const data = record(props.data);
        const candidates = [data?.data, data?.chat, props.chat, props.item, props.data];
        for (const candidate of candidates) {
            if (modelLooksLikeChat(candidate)) return candidate;
        }
    }
    return undefined;
}

/** Returns WhatsApp's actual chat model from the current virtualized row when available. */
export function chatModelFromRow(row: HTMLElement): UnknownRecord | undefined {
    return chatModelFromProps(fiberProps(row));
}

function jidInString(value: unknown): string {
    if (typeof value !== "string") return "";
    const match = value.match(/[A-Za-z0-9._:-]+@[A-Za-z0-9._:-]+/);
    return safeJid(match?.[0] || "") || "";
}

/** Resolves both the chat JID and model from one React fiber walk. */
export function chatRowIdentity(row: HTMLElement): { jid: string; model: UnknownRecord | undefined } {
    const propsList = fiberProps(row);
    const model = chatModelFromProps(propsList);
    const direct = attributeJid(row);
    if (direct) return { jid: direct, model };

    const modelJid = jidOf(model?.id) || jidOf(model);
    if (modelJid) return { jid: modelJid, model };

    const descendantIds = new Set(
        [...row.querySelectorAll("[data-jid], [data-contact-jid], [data-contact-id]")]
            .map(attributeJid)
            .filter(Boolean)
    );
    if (descendantIds.size === 1) return { jid: [...descendantIds][0] ?? "", model };
    if (descendantIds.size > 1) return { jid: "", model };

    for (const props of propsList) {
        const data = record(props.data);
        const found = jidInString(data?.itemKey) || jidInString(props.itemKey);
        if (found) return { jid: found, model };
    }
    return { jid: "", model };
}

/** Resolves a current chat row even on builds that omit data-id from the DOM. */
export function chatJidFromRow(row: HTMLElement): string {
    const direct = attributeJid(row);
    if (direct) return direct;
    return chatRowIdentity(row).jid;
}

/** Chooses the smallest sensible non-button wrapper for an avatar overlay. */
export function avatarOverlayHost(image: HTMLImageElement, surface: HTMLElement): HTMLElement | undefined {
    const nativeButton = image.closest("button");
    const imageRect = image.getBoundingClientRect();
    const candidates = [nativeButton?.parentElement, image.parentElement, image.parentElement?.parentElement]
        .filter((candidate): candidate is HTMLElement => {
            if (!candidate || candidate === surface || !surface.contains(candidate)) return false;
            if (candidate === nativeButton || candidate.tagName === "BUTTON") return false;
            return true;
        })
        .map(candidate => ({ candidate, rect: candidate.getBoundingClientRect() }))
        .filter(({ rect }) => rect.width >= imageRect.width && rect.height >= imageRect.height);

    candidates.sort(
        (left, right) => left.rect.width * left.rect.height - right.rect.width * right.rect.height
    );
    return (
        candidates[0]?.candidate ||
        (image.parentElement?.tagName === "BUTTON" ? undefined : image.parentElement || undefined)
    );
}

/** Picks the primary rendered contact/chat avatar in an info header, ignoring emoji, common groups, and participant lists. */
export function avatarImageIn(surface: HTMLElement): HTMLImageElement | undefined {
    // 1. Look first in the explicit drawer header / hero section
    const header = surface.querySelector<HTMLElement>(
        "header, [data-testid='contact-info-header'], [data-testid='chat-info-header']"
    );
    if (header) {
        const headerImages = [...header.querySelectorAll<HTMLImageElement>("img")]
            .filter(image => isVisibleElement(image) && image.naturalWidth > 8)
            .map(image => {
                const r = image.getBoundingClientRect();
                return { image, area: r.width * r.height };
            });
        if (headerImages.length > 0) {
            headerImages.sort((a, b) => b.area - a.area);
            return headerImages[0]?.image;
        }
    }

    // 2. Filter images: strictly exclude any image inside common groups, participant lists, or list items
    const images: Array<{ image: HTMLImageElement; area: number }> = [];
    for (const image of surface.querySelectorAll<HTMLImageElement>("img")) {
        if (!isVisibleElement(image) || image.naturalWidth <= 8) continue;
        if (
            image.closest(
                "[data-testid*='group'], [data-testid*='common'], [data-testid*='participant'], [data-testid*='member'], [role='list'], [role='listitem'], [data-testid='cell-frame-container']"
            )
        ) {
            continue;
        }
        // Avatar images in contact info hero are substantial (at least 50x50px)
        const rect = image.getBoundingClientRect();
        if (rect.width >= 50 && rect.height >= 50) {
            images.push({ image, area: rect.width * rect.height });
        }
    }

    images.sort((left, right) => right.area - left.area);
    return images[0]?.image;
}

export function messageScroller(main: Element): HTMLElement | undefined {
    // The native message viewport remains the clipping boundary even when a
    // short conversation fits without overflow. #main also includes its header.
    const viewport = main.querySelector<HTMLElement>("[data-testid='conversation-panel-messages']");
    if (viewport) return viewport;
    for (const element of main.querySelectorAll<HTMLElement>("div")) {
        if (
            element.scrollHeight > element.clientHeight &&
            element.querySelector(".message-in, .message-out, [data-testid*='msg-meta']") &&
            /auto|scroll/.test(getComputedStyle(element).overflowY)
        ) {
            return element;
        }
    }
    return undefined;
}

/** Convert rendered coordinates to the positioned parent's CSS units, including zoom. */
export function rectInHost(
    rect: DOMRect,
    host: HTMLElement
): { left: number; top: number; width: number; height: number } {
    const parent = host.getBoundingClientRect();
    const scaleX = host.offsetWidth ? parent.width / host.offsetWidth : 1;
    const scaleY = host.offsetHeight ? parent.height / host.offsetHeight : 1;
    return {
        left: (rect.left - parent.left) / scaleX - host.clientLeft + host.scrollLeft,
        top: (rect.top - parent.top) / scaleY - host.clientTop + host.scrollTop,
        width: rect.width / scaleX,
        height: rect.height / scaleY
    };
}

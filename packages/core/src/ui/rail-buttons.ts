import { settingsStore } from "../state/settings";
import type { Node } from "./host";

export interface RailButtonDef {
    id: string;
    title: string;
    testid?: string;
    active?: boolean;
    icon: (active: boolean) => Node;
    onClick: (event?: MouseEvent) => void;
}

const buttons = new Map<string, RailButtonDef>();
const listeners = new Set<() => void>();

function notify(): void {
    for (const listener of listeners) {
        try {
            listener();
        } catch {
            // Isolated rail listeners.
        }
    }
}

export function registerRailButton(def: RailButtonDef): () => void {
    buttons.set(def.id, { ...def });
    notify();
    return () => {
        if (buttons.delete(def.id)) {
            notify();
        }
    };
}

export function updateRailButton(id: string, patch: Partial<Omit<RailButtonDef, "id">>): void {
    const existing = buttons.get(id);
    if (
        !existing ||
        Object.entries(patch).every(([key, value]) => existing[key as keyof RailButtonDef] === value)
    )
        return;
    buttons.set(id, { ...existing, ...patch });
    notify();
}

/** The host can put its test id on an icon inside the actual clickable button. */
export function railButtonTarget(
    target: Element,
    def: Pick<RailButtonDef, "id" | "testid" | "title">
): Element | null {
    const marker = `[data-testid=${JSON.stringify(def.testid ?? `wf-rail-${def.id}`)}]`;
    const selector = `${marker}, [aria-label=${JSON.stringify(def.title)}]`;
    const button = target.closest('button, [role="button"], [data-navbar-item="true"]');
    if (button?.matches(selector) || button?.querySelector(selector)) return button;
    return target.closest(marker);
}

export function getRailButtons(): RailButtonDef[] {
    return [...buttons.values()];
}

export function subscribeRailButtons(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

export function closeWhatsForgePanel(): void {
    if (!settingsStore.isOpen()) return;
    settingsStore.closePanel();
}

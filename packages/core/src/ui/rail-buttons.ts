import { settingsStore } from "../state/settings";
import type { Node } from "./host";

export interface RailButtonDef {
    id: string;
    title: string;
    testid?: string;
    active?: boolean;
    icon: (active: boolean) => Node;
    onClick: () => void;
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
    if (!existing) return;
    buttons.set(id, { ...existing, ...patch });
    notify();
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

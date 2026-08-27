import discovered from "virtual:whatsforge-plugins";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CATEGORIES, explain, riskOf } from "../src/plugins";
import { createContext } from "../src/plugins/context";

// Simple mock DOM environment for Node testing
class MockElement extends EventTarget {
    dataset: Record<string, string> = {};
    style: Record<string, string> = {};
    children: MockElement[] = [];
    parentElement: MockElement | null = null;
    classList = {
        add: () => {
            /* no-op */
        },
        remove: () => {
            /* no-op */
        },
        toggle: () => false,
        contains: () => false
    };

    getAttribute(_name: string) {
        return null;
    }
    setAttribute(_name: string, _val: string) {
        /* no-op */
    }
    hasAttribute(_name: string) {
        return false;
    }
    removeAttribute(_name: string) {
        /* no-op */
    }
    querySelector(_sel: string) {
        return null;
    }
    querySelectorAll(_sel: string) {
        return [];
    }
    closest(_sel: string) {
        return null;
    }
    append(..._nodes: unknown[]) {
        /* no-op */
    }
    appendChild<T>(_node: T) {
        return _node;
    }
    prepend(..._nodes: unknown[]) {
        /* no-op */
    }
    insertBefore<T>(_n: T, _r: unknown) {
        return _n;
    }
    remove() {
        /* no-op */
    }
}

class MockMutationObserver {
    observe(_target: unknown, _options?: unknown) {
        /* no-op */
    }
    disconnect() {
        /* no-op */
    }
    takeRecords() {
        return [];
    }
}

describe("WhatsForge plugins catalog", () => {
    let cleanupGlobals: () => void;

    beforeAll(() => {
        const doc = new MockElement() as unknown as Document;
        (doc as unknown as Record<string, unknown>).head = new MockElement();
        (doc as unknown as Record<string, unknown>).body = new MockElement();
        (doc as unknown as Record<string, unknown>).createElement = () => new MockElement();

        const win = new EventTarget() as unknown as Window;
        (win as unknown as Record<string, unknown>).document = doc;
        (win as unknown as Record<string, unknown>).localStorage = {
            getItem: () => null,
            setItem: () => {
                /* no-op */
            },
            removeItem: () => {
                /* no-op */
            },
            clear: () => {
                /* no-op */
            }
        };

        const prevDoc = (globalThis as Record<string, unknown>).document;
        const prevWin = (globalThis as Record<string, unknown>).window;
        const prevAudio = (globalThis as Record<string, unknown>).HTMLAudioElement;
        const prevMedia = (globalThis as Record<string, unknown>).HTMLMediaElement;
        const prevObserver = (globalThis as Record<string, unknown>).MutationObserver;

        (globalThis as Record<string, unknown>).document = doc;
        (globalThis as Record<string, unknown>).window = win;
        (globalThis as Record<string, unknown>).HTMLAudioElement = MockElement;
        (globalThis as Record<string, unknown>).HTMLMediaElement = MockElement;
        (globalThis as Record<string, unknown>).MutationObserver = MockMutationObserver;

        cleanupGlobals = () => {
            (globalThis as Record<string, unknown>).document = prevDoc;
            (globalThis as Record<string, unknown>).window = prevWin;
            (globalThis as Record<string, unknown>).HTMLAudioElement = prevAudio;
            (globalThis as Record<string, unknown>).HTMLMediaElement = prevMedia;
            (globalThis as Record<string, unknown>).MutationObserver = prevObserver;
        };
    });

    afterAll(() => {
        cleanupGlobals?.();
    });

    it("discovers all compiled-in plugins", () => {
        expect(discovered.length).toBeGreaterThanOrEqual(17);
    });

    const categoryIds = new Set(CATEGORIES.map(c => c.id));

    for (const plugin of discovered) {
        describe(`plugin: ${plugin.id}`, () => {
            it("has well-formed metadata", () => {
                expect(plugin.id).toMatch(/^[a-z0-9-]+$/);
                expect(plugin.name).toBeTruthy();
                expect(plugin.description).toBeTruthy();
                expect(plugin.version).toBeTruthy();
                expect(categoryIds.has(plugin.category)).toBe(true);
                expect(Array.isArray(plugin.authors)).toBe(true);
                expect(plugin.authors.length).toBeGreaterThan(0);
            });

            it("declares valid permissions with computable risk", () => {
                expect(Array.isArray(plugin.permissions)).toBe(true);
                const risk = riskOf(plugin.permissions);
                expect(["safe", "caution", "risky"]).toContain(risk);

                const explanations = explain(plugin.permissions);
                expect(explanations.length).toBe(plugin.permissions.length);
            });

            it("has valid settings schemas if defined", () => {
                if (!plugin.settings) return;
                for (const [key, option] of Object.entries(plugin.settings)) {
                    expect(key).toBeTruthy();
                    expect(option.label).toBeTruthy();
                    expect(["boolean", "select", "slider", "string", "number"]).toContain(option.type);
                    if (option.type === "select") {
                        expect(Array.isArray(option.choices)).toBe(true);
                        expect(option.choices.length).toBeGreaterThan(0);
                        expect(option.choices.some(c => c.value === option.default)).toBe(true);
                    }
                    if (option.type === "slider") {
                        expect(typeof option.min).toBe("number");
                        expect(typeof option.max).toBe("number");
                        expect(option.min).toBeLessThan(option.max);
                    }
                }
            });

            it("keeps dependent settings visibly nested", () => {
                if (plugin.id !== "ghost-mode") return;
                expect(plugin.settings?.showInChatHeader).toBeUndefined();
                expect(plugin.settings?.showInChatListRow?.parent).toBe("manualReadReceipts");
                expect(plugin.settings?.keepUnreadAfterViewing?.parent).toBe("manualReadReceipts");
                expect(plugin.settings?.markOnSend?.parent).toBe("manualReadReceipts");
                expect(plugin.caveat).toContain("ban");
            });

            it("instantiates and starts cleanly in isolated context", () => {
                const live = createContext(plugin);
                expect(live.ctx.id).toBe(plugin.id);
                expect(live.ctx.settings).toBeDefined();

                if (typeof plugin.start === "function") {
                    expect(() => plugin.start!(live.ctx)).not.toThrow();
                }

                // Verify teardown runs cleanly
                expect(() => live.teardown()).not.toThrow();
            });
        });
    }
});

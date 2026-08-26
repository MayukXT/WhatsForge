import { beforeEach, describe, expect, it } from "vitest";
import { createContext } from "../src/plugins/context";
import { failureOf, get, isRunning, register, toggle } from "../src/plugins/manager";
import { definePlugin } from "../src/plugins/types";
import { settingsStore } from "../src/state/settings";

describe("plugin runtime safety metadata", () => {
    beforeEach(() => settingsStore.reset());

    it("keeps a plugin installed but inert when its compatibility probe fails", () => {
        register(
            definePlugin({
                id: "test-compatibility-inert",
                name: "Compatibility test",
                description: "test",
                authors: ["test"],
                version: "1.0.0",
                category: "utility",
                permissions: ["ui"],
                compatibility: () => "required private export changed"
            })
        );

        toggle("test-compatibility-inert", true);
        expect(get("test-compatibility-inert")).toBeDefined();
        expect(isRunning("test-compatibility-inert")).toBe(false);
        expect(failureOf("test-compatibility-inert")).toContain("required private export changed");
        toggle("test-compatibility-inert", false);
    });

    it("never lets account-risk metadata lower permission-derived risk", () => {
        register(
            definePlugin({
                id: "test-critical-account-risk",
                name: "Critical risk test",
                description: "test",
                authors: ["test"],
                version: "1.0.0",
                category: "privacy",
                permissions: ["ui"],
                accountRisk: "critical"
            })
        );

        expect(get("test-critical-account-risk")?.risk).toBe("risky");
    });

    it("raises a safe plugin with a low account-risk marker to a caution badge", () => {
        register(
            definePlugin({
                id: "test-low-account-risk",
                name: "Low risk test",
                description: "test",
                authors: ["test"],
                version: "1.0.0",
                category: "utility",
                permissions: ["ui"],
                accountRisk: "low"
            })
        );

        expect(get("test-low-account-risk")?.risk).toBe("caution");
    });

    it("survives plugin startup before the document head and body exist", () => {
        const previousDocument = (globalThis as Record<string, unknown>).document;
        const events = new EventTarget() as EventTarget & Record<string, unknown>;
        const style = {
            dataset: {} as Record<string, string>,
            isConnected: false,
            textContent: "",
            remove: () => {
                style.isConnected = false;
            }
        };
        const documentLike = events as unknown as Document & Record<string, unknown>;
        documentLike.head = null;
        documentLike.documentElement = null;
        documentLike.body = null;
        documentLike.createElement = () => style;
        (globalThis as Record<string, unknown>).document = documentLike;

        try {
            const live = createContext(
                definePlugin({
                    id: "test-document-start",
                    name: "Document-start test",
                    description: "test",
                    authors: ["test"],
                    version: "1.0.0",
                    category: "utility",
                    permissions: ["ui"]
                })
            );

            let rewrite: (css: string) => void = () => undefined;
            expect(() => {
                rewrite = live.ctx.style(".test { color: red; }");
                live.ctx.bodyClass("test-body-class");
            }).not.toThrow();
            expect(style.isConnected).toBe(false);

            const classes = new Set<string>();
            documentLike.documentElement = {
                append: () => {
                    style.isConnected = true;
                }
            };
            documentLike.body = {
                classList: {
                    add: (name: string) => classes.add(name),
                    remove: (name: string) => classes.delete(name)
                }
            };
            documentLike.dispatchEvent(new Event("DOMContentLoaded"));
            expect(style.isConnected).toBe(true);
            expect(style.textContent).toBe(".test { color: red; }");
            expect(classes.has("test-body-class")).toBe(true);

            rewrite(".test { color: blue; }");
            expect(style.textContent).toBe(".test { color: blue; }");

            expect(() => live.teardown()).not.toThrow();
            expect(style.isConnected).toBe(false);
            expect(classes.has("test-body-class")).toBe(false);
        } finally {
            (globalThis as Record<string, unknown>).document = previousDocument;
        }
    });
});

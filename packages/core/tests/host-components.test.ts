import { afterEach, beforeEach, expect, it, vi } from "vitest";

const defineProperty = Object.defineProperty;

beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal("window", {});
});

afterEach(() => {
    Object.defineProperty = defineProperty;
    vi.unstubAllGlobals();
});

it("resolves direct, default and named host components without rendering them", async () => {
    const { install } = await import("../src/modules/registry");
    const { component } = await import("../src/ui/host");
    const Button = vi.fn();
    const memo = { $$typeof: Symbol.for("react.memo"), type: Button };
    const exports = new Map<string, unknown>([
        ["Direct", Button],
        ["WDS", { default: Button }],
        ["Memo", { default: memo }],
        ["Named", { Action: Button }],
        ["Invalid", { default: { label: "not a component" } }]
    ]);
    install();
    Object.assign(window, { __d: () => undefined, require: (name: string) => exports.get(name) });
    for (const name of exports.keys()) (window as any).__d(name, [], () => undefined);
    expect(component("Direct")).toBe(Button);
    expect(component("WDS")).toBe(Button);
    expect(component("Memo")).toBe(memo);
    expect(component("Named", "Action")).toBe(Button);
    expect(component("Invalid")).toBeUndefined();
    expect(Button).not.toHaveBeenCalled();
});

it("retries host React after its module becomes available", async () => {
    const { install } = await import("../src/modules/registry");
    const { h } = await import("../src/ui/host");
    const createElement = vi.fn(() => "native element");
    install();
    Object.assign(window, { __d: () => undefined, require: () => ({ createElement }) });
    expect(h("button")).toBeNull();
    (window as any).__d("react", [], () => undefined);
    expect(h("button", { title: "Action" }, "Label")).toBe("native element");
    expect(createElement).toHaveBeenCalledWith("button", { title: "Action" }, "Label");
});

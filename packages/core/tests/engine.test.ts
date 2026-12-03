import { beforeAll, describe, expect, it, vi } from "vitest";

type Engine = typeof import("../src/hooks/engine");
let engine: Engine;

beforeAll(async () => {
    // log.ts binds console.error when it loads, so the stub has to be in place
    // before the module graph is imported or the expected failures print for real.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    engine = await import("../src/hooks/engine");
});

function subject() {
    const calls: string[] = [];
    const target = {
        greet(name: string) {
            calls.push(`original:${name}`);
            return `hello ${name}`;
        }
    } as unknown as Record<string, unknown>;
    return { target, calls, original: target.greet };
}

describe("wrap", () => {
    it("preserves exceptions thrown by WhatsApp itself", () => {
        const error = new Error("host failed");
        const target = {
            call: vi.fn(() => {
                throw error;
            })
        };
        engine.wrap("host-error", target, "call", original => original());
        expect(() => target.call()).toThrow(error);
        expect(target.call).not.toBeUndefined();
        engine.unhookAll("host-error");
    });

    it("wraps a non-configurable writable export without changing its descriptor", () => {
        const original = () => "host";
        const target = {} as Record<string, unknown>;
        Object.defineProperty(target, "call", { value: original, writable: true, configurable: false });
        expect(() => engine.wrap("fixed-export", target, "call", () => "plugin")).not.toThrow();
        expect((target.call as () => string)()).toBe("plugin");
        engine.unhookAll("fixed-export");
        expect(target.call).toBe(original);
    });

    it("passes arguments and the receiver through untouched", () => {
        const target = {
            suffix: "!",
            shout(word: string) {
                return word.toUpperCase() + (this as { suffix: string }).suffix;
            }
        } as unknown as Record<string, unknown>;

        engine.wrap("t", target, "shout", (original, ...args) => original(...args));
        expect((target as { shout: (w: string) => string }).shout("hey")).toBe("HEY!");
        engine.unhookAll("t");
    });

    it("runs the most recently added hook outermost", () => {
        const { target } = subject();
        const order: string[] = [];
        engine.wrap("inner", target, "greet", (original, ...args) => {
            order.push("inner");
            return original(...args);
        });
        engine.wrap("outer", target, "greet", (original, ...args) => {
            order.push("outer");
            return original(...args);
        });

        (target as { greet: (n: string) => string }).greet("sam");
        expect(order).toEqual(["outer", "inner"]);
        engine.unhookAll("inner");
        engine.unhookAll("outer");
    });

    it("lets a wrapper replace the result without calling through", () => {
        const { target, calls } = subject();
        engine.wrap("t", target, "greet", () => "intercepted");
        expect((target as { greet: (n: string) => string }).greet("sam")).toBe("intercepted");
        expect(calls).toEqual([]);
        engine.unhookAll("t");
    });

    it("falls through to the original when a wrapper throws", () => {
        const { target, calls } = subject();
        engine.wrap("bad", target, "greet", () => {
            throw new Error("plugin bug");
        });

        expect((target as { greet: (n: string) => string }).greet("sam")).toBe("hello sam");
        expect(calls).toEqual(["original:sam"]);
        engine.unhookAll("bad");
    });

    it("does not call through twice when a wrapper throws after calling through", () => {
        const { target, calls } = subject();
        engine.wrap("bad", target, "greet", (original, ...args) => {
            original(...args);
            throw new Error("threw after sending");
        });

        // The result of the call it already made is reused. Calling again here is
        // how a hook on a send path would post a second message.
        expect((target as { greet: (n: string) => string }).greet("sam")).toBe("hello sam");
        expect(calls).toEqual(["original:sam"]);
        engine.unhookAll("bad");
    });

    it("keeps the shape of the function it replaced", () => {
        const { target } = subject();
        engine.wrap("t", target, "greet", (original, ...args) => original(...args));
        const wrapped = target.greet as (n: string) => string;
        expect(wrapped.name).toBe("greet");
        expect(wrapped.length).toBe(1);
        engine.unhookAll("t");
    });

    it("records bounded dispatch latency samples for diagnostics", () => {
        const { target } = subject();
        const before = engine.performanceSnapshot();
        engine.wrap("timed", target, "greet", (original, ...args) => original(...args));

        (target as { greet: (n: string) => string }).greet("sam");

        const after = engine.performanceSnapshot();
        expect(after.samples).toBeGreaterThan(before.samples);
        expect(after.p50Ms).toBeGreaterThanOrEqual(0);
        expect(after.p95Ms).toBeGreaterThanOrEqual(after.p50Ms);
        engine.unhookAll("timed");
    });

    it("refuses what it cannot wrap", () => {
        const target = { notAFunction: 4, Thing: class Thing {} } as unknown as Record<string, unknown>;
        const refused = engine.wrap("t", target, "notAFunction", o => o());
        expect(refused.unhook).toBeTypeOf("function");
        expect(refused.active).toBe(false);
        expect(engine.hookCount()).toBe(0);

        engine.wrap("t", target, "Thing", o => o());
        expect(engine.hookCount()).toBe(0);

        const frozen = Object.freeze({ fn: () => undefined }) as unknown as Record<string, unknown>;
        engine.wrap("t", frozen, "fn", o => o());
        expect(engine.hookCount()).toBe(0);
    });
});

describe("unhook", () => {
    it("removes hooks in any order and restores the original exactly", () => {
        const { target, original } = subject();
        const a = engine.wrap("a", target, "greet", (o, ...args) => o(...args));
        const b = engine.wrap("b", target, "greet", (o, ...args) => o(...args));
        expect(engine.hookCount()).toBe(2);
        expect(a.active).toBe(true);

        // The inner one first: this is the case a save-and-restore scheme gets wrong.
        a.unhook();
        expect(a.active).toBe(false);
        expect(engine.hookCount()).toBe(1);
        expect((target as { greet: (n: string) => string }).greet("sam")).toBe("hello sam");

        b.unhook();
        expect(engine.hookCount()).toBe(0);
        expect(target.greet).toBe(original);
    });

    it("is idempotent", () => {
        const { target, original } = subject();
        const handle = engine.wrap("a", target, "greet", (o, ...args) => o(...args));
        handle.unhook();
        handle.unhook();
        expect(engine.hookCount()).toBe(0);
        expect(target.greet).toBe(original);
    });

    it("unhookAll takes only the named owner's hooks", () => {
        const { target } = subject();
        engine.wrap("mine", target, "greet", (o, ...args) => o(...args));
        engine.wrap("yours", target, "greet", (o, ...args) => o(...args));

        expect(engine.unhookAll("mine")).toBe(1);
        expect(engine.activeHooks().map(h => h.owner)).toEqual(["yours"]);
        engine.unhookAll("yours");
        expect(engine.hookCount()).toBe(0);
    });
});

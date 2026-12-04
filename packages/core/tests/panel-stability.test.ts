import { afterEach, describe, expect, it, vi } from "vitest";
import { PANEL_CSS } from "../src/ui/panel/styles";

const originalDefineProperty = Object.defineProperty;

afterEach(() => {
    Object.defineProperty = originalDefineProperty;
    vi.unstubAllGlobals();
    vi.resetModules();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.startup")];
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.startup.updated")];
    delete (globalThis as Record<string, unknown>).__whatsforge_set_managed_startup;
    delete (globalThis as Record<string, unknown>).__whatsforge_rewind_rpc;
});

function flattenElements(node: unknown, out: Array<{ type: unknown; props: any; children: unknown[] }> = []) {
    if (Array.isArray(node)) {
        for (const item of node) flattenElements(item, out);
    } else if (node && typeof node === "object" && "type" in node) {
        const el = node as { type: unknown; props: any; children: unknown[] };
        out.push(el);
        flattenElements(el.children, out);
    }
    return out;
}

describe("panel navigation geometry", () => {
    it("keeps category navigation from flex-shrinking", () => {
        expect(PANEL_CSS).toContain("flex: 0 0 288px;");
        expect(PANEL_CSS).toContain("width: 288px;");
        expect(PANEL_CSS).toContain("width: 248px;");
        expect(PANEL_CSS).toContain("width: 224px;");
        expect(PANEL_CSS).not.toContain("flex: 0 1 288px;");
    });

    it("wires Manage WhatsApp startup at sign-in in GeneralView to loader bridge", async () => {
        const setManaged = vi.fn();
        vi.stubGlobal("window", {
            __d: () => undefined,
            require: (name: string) =>
                name === "react"
                    ? {
                          createElement: (type: unknown, props: any, ...children: unknown[]) => ({
                              type,
                              props,
                              children
                          })
                      }
                    : undefined
        });
        const { install } = await import("../src/modules/registry");
        install();
        (window as unknown as { __d: (id: string, deps: unknown[], fn: () => void) => void }).__d(
            "react",
            [],
            () => undefined
        );
        (globalThis as Record<string, unknown>).__whatsforge_set_managed_startup = setManaged;
        (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.startup")] = { managed: false };

        const { GeneralView } = await import("../src/ui/panel/views/GeneralView");
        const onUpdate = vi.fn();
        const tree = GeneralView({ onUpdate });
        const inputs = flattenElements(tree).filter(el => el.type === "input");
        const managedInput = inputs.find(
            el => el.props?.["aria-label"] === "Manage WhatsApp startup at sign-in"
        );
        expect(managedInput).toBeDefined();
        expect(managedInput?.props.checked).toBe(false);
        expect(managedInput?.props.disabled).toBe(false);

        managedInput!.props.onChange({ target: { checked: true } });
        expect(setManaged).toHaveBeenCalledWith("true");
        expect(onUpdate).toHaveBeenCalled();
    });

    it("sorts enabled plugins before disabled plugins alphabetically with clean group headings", async () => {
        const storage = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => storage.set(k, v),
            removeItem: (k: string) => storage.delete(k)
        });
        vi.stubGlobal("window", {
            localStorage: globalThis.localStorage,
            __d: () => undefined,
            require: (name: string) =>
                name === "react"
                    ? {
                          createElement: (type: unknown, props: any, ...children: unknown[]) => ({
                              type,
                              props,
                              children
                          })
                      }
                    : undefined
        });
        const { install } = await import("../src/modules/registry");
        install();
        (window as unknown as { __d: (id: string, deps: unknown[], fn: () => void) => void }).__d(
            "react",
            [],
            () => undefined
        );

        const { settingsStore } = await import("../src/state/settings");
        const { register } = await import("../src/plugins/manager");
        const { PluginsView } = await import("../src/ui/panel/views/PluginsView");

        const makePlugin = (id: string, name: string) => ({
            id,
            name,
            description: `${name} description`,
            authors: ["WhatsForge"],
            version: "1.0.0",
            category: "privacy" as const,
            permissions: ["ui" as const]
        });
        for (const def of [
            makePlugin("omega-off", "Omega"),
            makePlugin("zeta-on", "Zeta"),
            makePlugin("beta-off", "Beta"),
            makePlugin("alpha-on", "Alpha")
        ]) {
            register(def);
        }

        settingsStore.setPluginEnabled("zeta-on", true);
        settingsStore.setPluginEnabled("alpha-on", true);
        settingsStore.setPluginEnabled("omega-off", false);
        settingsStore.setPluginEnabled("beta-off", false);

        const makeEntry = (id: string, name: string) =>
            ({
                def: makePlugin(id, name),
                risk: "safe" as const
            }) as any;

        const mixed = PluginsView({
            entries: [
                makeEntry("omega-off", "Omega"),
                makeEntry("zeta-on", "Zeta"),
                makeEntry("beta-off", "Beta"),
                makeEntry("alpha-on", "Alpha")
            ]
        });
        const flatMixed = flattenElements(mixed);
        const headings = flatMixed
            .filter(el => el.type === "h3" && el.props?.className === "wf-plugin-group-title")
            .map(el => el.children.join(""));
        expect(headings).toEqual(["Enabled · 2", "Disabled · 2"]);

        const names = flatMixed
            .filter(el => el.type === "span" && el.props?.className === "wf-plugin-name")
            .map(el => el.children.join(""));
        expect(names).toEqual(["Alpha", "Zeta", "Beta", "Omega"]);

        const onlyEnabled = PluginsView({
            entries: [makeEntry("zeta-on", "Zeta"), makeEntry("alpha-on", "Alpha")]
        });
        const flatEnabled = flattenElements(onlyEnabled);
        expect(
            flatEnabled.filter(el => el.type === "h3" && el.props?.className === "wf-plugin-group-title")
        ).toEqual([]);
        expect(
            flatEnabled
                .filter(el => el.type === "span" && el.props?.className === "wf-plugin-name")
                .map(el => el.children.join(""))
        ).toEqual(["Alpha", "Zeta"]);
    });

    it("renders Custom filter bubble, Add plugin and Refresh buttons, custom badges, and empty-custom CTA", async () => {
        const storage = new Map<string, string>();
        vi.stubGlobal("localStorage", {
            getItem: (k: string) => storage.get(k) ?? null,
            setItem: (k: string, v: string) => storage.set(k, v),
            removeItem: (k: string) => storage.delete(k)
        });
        const openBridge = vi.fn();
        const refreshBridge = vi.fn();
        const reply = async (bridge: typeof openBridge, ok = true) => {
            const { reqId } = JSON.parse(bridge.mock.lastCall![0]);
            const receive = (globalThis as Record<symbol, (id: number, data: unknown) => void>)[
                Symbol.for("whatsforge.rpc.resolve")
            ]!;
            receive(reqId, { ok });
            await Promise.resolve();
        };
        vi.stubGlobal("window", {
            localStorage: globalThis.localStorage,
            __whatsforge_open_plugins: openBridge,
            __whatsforge_refresh_plugins: refreshBridge,
            __d: () => undefined,
            require: (name: string) =>
                name === "react"
                    ? {
                          createElement: (type: unknown, props: any, ...children: unknown[]) => ({
                              type,
                              props,
                              children
                          })
                      }
                    : undefined
        });
        const { install } = await import("../src/modules/registry");
        install();
        (window as unknown as { __d: (id: string, deps: unknown[], fn: () => void) => void }).__d(
            "react",
            [],
            () => undefined
        );

        const { register } = await import("../src/plugins/manager");
        const { PluginsView } = await import("../src/ui/panel/views/PluginsView");

        const builtinDef = {
            id: "builtin-a",
            name: "Builtin A",
            description: "Builtin desc",
            authors: ["WhatsForge"],
            version: "1.0.0",
            category: "privacy" as const,
            permissions: ["ui" as const]
        };
        const customDef = {
            id: "custom-a",
            name: "Custom A",
            description: "Custom desc",
            authors: ["Me"],
            version: "1.0.0",
            category: "utility" as const,
            permissions: ["ui" as const]
        };
        register(builtinDef, { origin: "builtin", folder: "builtin-a" });

        // 1. With 0 custom plugins, Custom chip shows "Custom" and Custom tab shows empty state CTA
        const emptyCustomTree = flattenElements(
            PluginsView({
                entries: [{ def: builtinDef, risk: "safe", origin: "builtin" }] as any,
                category: "custom"
            })
        );
        const customChipEmpty = emptyCustomTree.find(
            el => el.type === "button" && String(el.props?.className).includes("wf-filter-chip--custom")
        );
        expect(customChipEmpty?.children.join("")).toBe("Custom");
        expect(customChipEmpty?.props["aria-pressed"]).toBe(true);
        const emptyCta = emptyCustomTree.find(
            el => el.type === "button" && el.children.join("").includes("Open plugins folder")
        );
        expect(emptyCta).toBeDefined();
        emptyCta!.props.onClick();
        expect(openBridge).toHaveBeenCalledTimes(1);
        await reply(openBridge);

        const addBtn = emptyCustomTree.find(
            el => el.type === "button" && String(el.props?.className).includes("wf-plugins-folder-btn")
        );
        addBtn!.props.onClick();
        expect(openBridge).toHaveBeenCalledTimes(2);
        await reply(openBridge);

        const refreshBtn = emptyCustomTree.find(
            el => el.type === "button" && String(el.props?.className).includes("wf-plugins-refresh-btn")
        );
        refreshBtn!.props.onClick();
        refreshBtn!.props.onClick();
        expect(refreshBridge).toHaveBeenCalledTimes(1);
        const { getFolderFeedback } = await import("../src/ui/panel/plugin-folder-actions");
        expect(getFolderFeedback().phase).toBe("pending");
        await reply(refreshBridge, false);
        expect(getFolderFeedback().phase).toBe("error");
        refreshBtn!.props.onClick();
        await reply(refreshBridge);
        expect(getFolderFeedback().phase).toBe("success");

        // 2. With 1 custom plugin, Custom chip reads "Custom · 1" and filters strictly to custom rows with Custom badge
        register(customDef, { origin: "custom", folder: "custom-a" });
        const withCustomTree = flattenElements(
            PluginsView({
                entries: [
                    { def: builtinDef, risk: "safe", origin: "builtin" },
                    { def: customDef, risk: "safe", origin: "custom", folder: "custom-a" }
                ] as any,
                category: "custom"
            })
        );
        const customChipPopulated = withCustomTree.find(
            el => el.type === "button" && String(el.props?.className).includes("wf-filter-chip--custom")
        );
        expect(customChipPopulated?.children.join("")).toBe("Custom · 1");
        expect(
            withCustomTree
                .filter(el => el.type === "span" && el.props?.className === "wf-plugin-name")
                .map(el => el.children.join(""))
        ).toEqual(["Custom A"]);
        expect(
            withCustomTree
                .find(el => el.type === "span" && el.props?.className === "wf-custom-badge")
                ?.children.join("")
        ).toBe("Custom");
    });

    it("renders custom dark SelectControl menus with open-stacking rules and full keyboard/click selection", async () => {
        expect(PANEL_CSS).toContain(".wf-group-card:has(.wf-select-wrap.is-open)");
        expect(PANEL_CSS).toContain(".wf-detail-clip.open > .wf-detail-inner:has(.wf-select-wrap.is-open)");
        expect(PANEL_CSS).toContain(".wf-select-menu");
        expect(PANEL_CSS).toMatch(
            /\.wf-select-wrap\.is-open \.wf-select-trigger,\s*\.wf-select-trigger:focus-visible,\s*\.wf-opt-select:focus-visible,\s*\.wf-opt-input:focus-visible\s*\{[^}]*outline:\s*none;/s
        );

        const hookStates: unknown[] = [];
        let hookCursor = 0;
        vi.stubGlobal("window", {
            innerHeight: 900,
            __d: () => undefined,
            require: (name: string) =>
                name === "react"
                    ? {
                          createElement: (type: unknown, props: any, ...children: unknown[]) => ({
                              type,
                              props,
                              children
                          }),
                          useState: (initial: unknown) => {
                              const slot = hookCursor++;
                              if (!(slot in hookStates)) hookStates[slot] = initial;
                              return [
                                  hookStates[slot],
                                  (next: unknown) => {
                                      hookStates[slot] =
                                          typeof next === "function"
                                              ? (next as (prev: unknown) => unknown)(hookStates[slot])
                                              : next;
                                  }
                              ];
                          },
                          useEffect: () => undefined
                      }
                    : undefined
        });

        const { install } = await import("../src/modules/registry");
        install();
        (window as unknown as { __d: (id: string, deps: unknown[], fn: () => void) => void }).__d(
            "react",
            [],
            () => undefined
        );

        const { SelectControl } = await import("../src/ui/panel/views/SelectControl");
        const { OptionRows } = await import("../src/ui/panel/views/OptionRows");

        // OptionRows routes select options through SelectControl instead of native <select>.
        const optTree = flattenElements(
            OptionRows(
                "better-chat",
                {
                    highlightIntensity: {
                        type: "select",
                        label: "Highlight brightness",
                        default: "medium",
                        choices: [
                            { value: "subtle", label: "Subtle" },
                            { value: "medium", label: "Medium" },
                            { value: "bold", label: "Bold" }
                        ]
                    }
                },
                true,
                vi.fn()
            )
        );
        expect(optTree.some(el => el.type === "select")).toBe(false);
        expect(optTree.some(el => el.type === SelectControl)).toBe(true);

        const onChange = vi.fn();
        let currentValue = "medium";
        const renderSelect = (disabled = false) => {
            hookCursor = 0;
            return SelectControl({
                id: "wf-opt-better-chat-highlightIntensity",
                ariaLabel: "Highlight brightness",
                value: currentValue,
                disabled,
                choices: [
                    { value: "subtle", label: "Subtle" },
                    { value: "medium", label: "Medium" },
                    { value: "bold", label: "Bold" }
                ],
                onChange: next => {
                    currentValue = next;
                    onChange(next);
                }
            });
        };

        // Closed initially
        const closedNodes = flattenElements(renderSelect());
        const triggerClosed = closedNodes.find(el => el.props?.role === "combobox")!;
        expect(triggerClosed.props["aria-expanded"]).toBe(false);
        expect(closedNodes.some(el => el.props?.role === "listbox")).toBe(false);

        // Open via click, navigate down, select with Enter -> moves "medium" -> "bold" and closes
        triggerClosed.props.onClick({ currentTarget: null });
        const openNodes = flattenElements(renderSelect());
        const listbox = openNodes.find(el => el.props?.role === "listbox");
        const options = openNodes.filter(el => el.props?.role === "option");
        expect(listbox).toBeDefined();
        expect(
            options.map(
                o =>
                    flattenElements(o)
                        .find(el => el.props?.className === "wf-select-option-label")
                        ?.children.join("") ?? ""
            )
        ).toEqual(["Subtle", "Medium", "Bold"]);
        expect(options[1]?.props["aria-selected"]).toBe(true);

        const triggerOpen = openNodes.find(el => el.props?.role === "combobox")!;
        triggerOpen.props.onKeyDown({ key: "ArrowDown", preventDefault: vi.fn() });
        const steppedNodes = flattenElements(renderSelect());
        const triggerStepped = steppedNodes.find(el => el.props?.role === "combobox")!;
        expect(triggerStepped.props["aria-activedescendant"]).toBe(
            "wf-opt-better-chat-highlightIntensity-opt-2"
        );

        triggerStepped.props.onKeyDown({ key: "Enter", preventDefault: vi.fn() });
        expect(onChange).toHaveBeenCalledWith("bold");

        const afterSelectNodes = flattenElements(renderSelect());
        expect(afterSelectNodes.some(el => el.props?.role === "listbox")).toBe(false);

        // Escape closes without firing onChange again and stops propagation to panel Escape handler
        afterSelectNodes.find(el => el.props?.role === "combobox")!.props.onClick({ currentTarget: null });
        const reopenedNodes = flattenElements(renderSelect());
        expect(reopenedNodes.some(el => el.props?.role === "listbox")).toBe(true);
        const stopProp = vi.fn();
        reopenedNodes
            .find(el => el.props?.role === "combobox")!
            .props.onKeyDown({ key: "Escape", preventDefault: vi.fn(), stopPropagation: stopProp });
        expect(stopProp).toHaveBeenCalled();
        expect(flattenElements(renderSelect()).some(el => el.props?.role === "listbox")).toBe(false);
        expect(onChange).toHaveBeenCalledTimes(1);

        const disabledNodes = flattenElements(renderSelect(true));
        disabledNodes.find(el => el.props?.role === "combobox")!.props.onClick({ currentTarget: null });
        expect(flattenElements(renderSelect(true)).some(el => el.props?.role === "listbox")).toBe(false);
    });

    it("stops retrying failed Rewind stats fetch and renders an explicit Retry button", async () => {
        const calls: string[] = [];
        const resolveRpc = (id: number, response: Record<string, unknown>) => {
            const fn = (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.rpc.resolve")] as
                | ((reqId: number, res: Record<string, unknown>) => void)
                | undefined;
            fn?.(id, response);
        };
        vi.stubGlobal("window", {
            __d: () => undefined,
            require: (name: string) =>
                name === "react"
                    ? {
                          createElement: (type: unknown, props: any, ...children: unknown[]) => ({
                              type,
                              props,
                              children
                          })
                      }
                    : undefined
        });
        const { install } = await import("../src/modules/registry");
        install();
        (window as unknown as { __d: (id: string, deps: unknown[], fn: () => void) => void }).__d(
            "react",
            [],
            () => undefined
        );
        (globalThis as Record<string, unknown>).__whatsforge_rewind_rpc = (raw: string) => {
            const parsed = JSON.parse(raw) as { reqId: number; op: string };
            calls.push(parsed.op);
            queueMicrotask(() => {
                resolveRpc(parsed.reqId, { ok: false, error: "Vault offline" });
            });
        };

        const { RewindStorageSection, resetRewindStorageUiState } = await import(
            "../src/ui/panel/views/RewindStorageSection"
        );
        resetRewindStorageUiState();
        let renders = 0;
        let lastTree: unknown;
        const onUpdate = () => {
            renders += 1;
            if (renders < 10) {
                lastTree = RewindStorageSection(onUpdate);
            }
        };
        lastTree = RewindStorageSection(onUpdate);
        await vi.waitFor(() => {
            expect(renders).toBeGreaterThanOrEqual(1);
        });
        await new Promise(r => setTimeout(r, 20));
        expect(calls.filter(c => c === "stats")).toHaveLength(1);
        const buttons = flattenElements(lastTree).filter(el => el.type === "button");
        expect(buttons.some(b => b.children.join("") === "Retry")).toBe(true);
    });
});

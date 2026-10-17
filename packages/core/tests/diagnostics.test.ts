import { afterEach, expect, it, vi } from "vitest";

vi.mock("virtual:whatsforge-plugins", () => ({ default: [] }));
vi.mock("../src/ui/rail", () => ({
    mount: vi.fn(),
    mounted: vi.fn(),
    syncPanelMount: vi.fn(),
    unmount: vi.fn()
}));
vi.mock("../src/ui/theme", () => ({ initTheme: vi.fn(), applyTheme: vi.fn() }));
const defineProperty = Object.defineProperty;
afterEach(() => {
    Object.defineProperty = defineProperty;
    vi.unstubAllGlobals();
});

it("honors the developer-mode setting in a production build", async () => {
    vi.stubGlobal("window", {});
    await import("../src/index");
    const { settingsStore } = await import("../src/state/settings");
    expect((window as any).__whatsforge).toBeUndefined();
    settingsStore.updateGeneral({ developerMode: true });
    expect((window as any).__whatsforge.plugins.all).toBeTypeOf("function");
    settingsStore.updateGeneral({ developerMode: false });
    expect((window as any).__whatsforge).toBeUndefined();
});

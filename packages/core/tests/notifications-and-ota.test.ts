// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const originalDefineProperty = Object.defineProperty;

afterEach(() => {
    Object.defineProperty = originalDefineProperty;
    vi.unstubAllGlobals();
    vi.resetModules();
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.update")];
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.update.updated")];
    delete (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.startup")];
    delete (globalThis as Record<string, unknown>).__whatsforge_apply_update;
    delete (globalThis as Record<string, unknown>).__whatsforge_check_update;
    delete (window as unknown as Record<string, unknown>).__d;
    delete (window as unknown as Record<string, unknown>).require;
    document.body.innerHTML = "";
});

function flatten(node: unknown, out: Array<{ type: unknown; props: any; children: unknown[] }> = []) {
    if (Array.isArray(node)) {
        for (const child of node) flatten(child, out);
    } else if (node && typeof node === "object" && "type" in node) {
        const el = node as { type: unknown; props: any; children: unknown[] };
        out.push(el);
        flatten(el.children, out);
    }
    return out;
}

async function setupRegistryWithReact() {
    const reactStub = {
        createElement: (type: unknown, props: any, ...children: unknown[]) => ({
            type,
            props,
            children
        }),
        useState: (initial: unknown) => [initial, vi.fn()],
        useEffect: vi.fn()
    };
    Object.assign(window, {
        __d: () => undefined,
        require: (name: string) =>
            name === "react"
                ? reactStub
                : name === "WDSMenuBarItem.react"
                  ? { default: (props: Record<string, unknown>) => props }
                  : undefined
    });
    const { install } = await import("../src/modules/registry");
    install();
    const define = (window as unknown as { __d: (id: string, deps: unknown[], fn: () => void) => void }).__d;
    define("react", [], () => undefined);
    define("WDSMenuBarItem.react", [], () => undefined);
}

describe("notifications, red rail badge, vital startup notice, and OTA updater", () => {
    it("tracks active alerts, updates counts, and renders warning + green update badges on the sidebar icon", async () => {
        await setupRegistryWithReact();

        const notifications = await import("../src/notifications");
        const updater = await import("../src/updater");
        const { WhatsForgeRailItem } = await import("../src/ui/rail");

        expect(notifications.getWarningAlertCount()).toBe(0);
        notifications.pushAlert({
            id: "rewind-storage-warn",
            severity: "warning",
            title: "Rewind Storage is 80% full",
            message: "Back up your saved history or increase your limit."
        });
        expect(notifications.getWarningAlertCount()).toBe(1);

        const railItem = WhatsForgeRailItem() as unknown as {
            props: { icon: () => unknown; title: string };
        };
        const nodes = flatten(railItem.props.icon());
        const badge = nodes.find(el => el.props?.className === "wf-rail-alert-badge");
        expect(badge).toBeDefined();
        expect(badge?.children[0]).toBe("1");
        expect(badge?.props.style.background).toBe("#e53935");
        expect(railItem.props.title).toContain("1 warning");

        notifications.pushAlert({
            id: "plugin-load-error",
            severity: "error",
            title: "Custom plugin failed",
            message: "Check syntax."
        });
        expect(notifications.getWarningAlertCount()).toBe(2);

        const nodes2 = flatten(
            (WhatsForgeRailItem() as unknown as { props: { icon: () => unknown } }).props.icon()
        );
        expect(nodes2.find(el => el.props?.className === "wf-rail-alert-badge")?.children[0]).toBe("2");

        // When an OTA update is also available, show the green download circle at top-right too.
        (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.update")] = {
            latestVersion: "9.9.9",
            updateAvailable: true,
            status: "available"
        };
        updater.refreshUpdateInfo();
        const nodesWithUpdate = flatten(
            (WhatsForgeRailItem() as unknown as { props: { icon: () => unknown } }).props.icon()
        );
        const updateBadge = nodesWithUpdate.find(el => el.props?.className === "wf-rail-update-badge");
        expect(updateBadge).toBeDefined();
        expect(updateBadge?.props.style.background).toBe("#25d366");
        expect(updateBadge?.props.style.top).toBe("-4px");
        expect(updateBadge?.props.style.right).toBe("-6px");

        notifications.clearAlert("rewind-storage-warn");
        notifications.clearAlert("plugin-load-error");
        expect(notifications.getWarningAlertCount()).toBe(0);
    });

    it("renders the Please keep this enabled vital notice under Windows startup in GeneralView", async () => {
        await setupRegistryWithReact();
        const { GeneralView } = await import("../src/ui/panel/views/GeneralView");
        const tree = GeneralView();
        const vital = flatten(tree).find(el => el.props?.className === "wf-setting-vital");
        expect(vital).toBeDefined();
        expect(vital?.children[0]).toBe("Please keep this enabled");
    });

    it("guards applyUpdate during an active call and allows one-click apply + AboutView update CTA", async () => {
        await setupRegistryWithReact();

        const applySpy = vi.fn();
        (globalThis as Record<string, unknown>).__whatsforge_apply_update = applySpy;
        (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.update")] = {
            latestVersion: "9.9.9",
            updateAvailable: true,
            status: "available",
            releaseName: "WhatsForge v9.9.9",
            releaseNotes: "Improvements",
            releaseUrl: "https://github.com/MayukXT/WhatsForge/releases/tag/v9.9.9",
            checkedAt: Date.now()
        };

        const notifications = await import("../src/notifications");
        const updater = await import("../src/updater");
        const { WhatsForgePanel } = await import("../src/ui/panel/WhatsForgePanel");
        const { AboutView } = await import("../src/ui/panel/views/AboutView");

        updater.refreshUpdateInfo();
        const panelTree = WhatsForgePanel({ onClose: vi.fn() });
        const sidebarBanner = flatten(panelTree).find(el => el.props?.className === "wf-nav-update-banner");
        expect(sidebarBanner).toBeDefined();
        expect(
            flatten(sidebarBanner).some(
                el => el.children?.[0] === "New version of WhatsForge is available. Click here to download."
            )
        ).toBe(true);

        const viewTree = AboutView();
        const updateBtn = flatten(viewTree).find(
            el => el.type === "button" && el.props?.className === "wf-btn-primary"
        );
        expect(updateBtn?.children[0]).toBe("Update to v9.9.9");

        // Simulate active call DOM element -> guard stops immediate restart & surfaces call alert.
        const callScreen = document.createElement("div");
        callScreen.setAttribute("data-testid", "call-screen");
        document.body.append(callScreen);

        expect(updater.applyUpdate(false)).toBe(false);
        expect(applySpy).not.toHaveBeenCalled();
        expect(notifications.getAlerts().some(a => a.id === "ota-call-guard")).toBe(true);

        // User chooses "Update anyway" -> clears alert & proceeds.
        expect(updater.applyUpdate(true)).toBe(true);
        expect(applySpy).toHaveBeenCalledWith("");
    });

    it("preserves discovered update metadata in AboutView when an install error occurs", async () => {
        await setupRegistryWithReact();

        (globalThis as Record<string, unknown>).__whatsforge_apply_update = vi.fn();
        (globalThis as Record<symbol, unknown>)[Symbol.for("whatsforge.update")] = {
            latestVersion: "9.9.9",
            updateAvailable: true,
            status: "error",
            error: "Signature check failed",
            releaseName: "WhatsForge v9.9.9",
            releaseNotes: "Release details"
        };

        const updater = await import("../src/updater");
        const { AboutView } = await import("../src/ui/panel/views/AboutView");

        const info = updater.refreshUpdateInfo();
        expect(info.updateAvailable).toBe(true);
        expect(info.latestVersion).toBe("9.9.9");
        expect(info.status).toBe("error");
        expect(info.error).toBe("Signature check failed");

        const nodes = flatten(AboutView());
        const updateBtn = nodes.find(el => el.type === "button" && el.props?.className === "wf-btn-primary");
        expect(updateBtn?.children[0]).toBe("Update to v9.9.9");
    });
});

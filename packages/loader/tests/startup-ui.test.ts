import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";

const markup = readFileSync(new URL("../src/ui/index.html", import.meta.url), "utf8");

it.each(["ready", "installed"])("opens Windows startup settings independently of the %s checkbox", page => {
    const send = vi.fn();
    const { window } = new JSDOM(markup, {
        runScripts: "dangerously",
        beforeParse(win) {
            Object.assign(win, {
                ipc: { postMessage: (payload: string) => send(JSON.parse(payload)) },
                ResizeObserver: class {
                    observe = vi.fn();
                }
            });
        }
    });
    try {
        const model = { page, facts: [], dir: "example", autostart: false };
        window.wfRender(model);
        send.mockClear();
        const visible = (selector: string) =>
            [...window.document.querySelectorAll<HTMLElement>(selector)].find(el => !el.closest("[hidden]"));
        const checkbox = visible("input[type=checkbox]") as HTMLInputElement;
        expect(checkbox.labels?.[0]?.textContent).toContain("Start WhatsForge when I sign in");
        const settings = visible("button[data-action='startup-settings']");
        expect(settings?.textContent).toContain("Windows startup apps");
        settings!.click();
        expect(send.mock.calls).toEqual([[{ type: "startup-settings", value: null }]]);
        expect(checkbox.checked).toBe(false);
        checkbox.click();
        expect(send).toHaveBeenLastCalledWith({ type: "autostart", value: true });

        window.wfRender({ ...model, error: "Open Windows Settings → Apps → Startup." });
        expect(visible("[role=alert]")?.textContent).toContain("Apps → Startup");
        window.wfRender(model);
        expect(visible("[role=alert]")).toBeUndefined();
    } finally {
        window.close();
    }
});

it.each(["ready", "installed"])("renders and toggles the managed WhatsApp startup checkbox on %s", page => {
    const send = vi.fn();
    const { window } = new JSDOM(markup, {
        runScripts: "dangerously",
        beforeParse(win) {
            Object.assign(win, {
                ipc: { postMessage: (payload: string) => send(JSON.parse(payload)) },
                ResizeObserver: class {
                    observe = vi.fn();
                }
            });
        }
    });
    try {
        window.wfRender({
            page,
            facts: [],
            dir: "example",
            autostart: true,
            managedStartup: false
        });
        send.mockClear();
        const managed = window.document.getElementById("managed-startup") as HTMLInputElement;
        expect(managed.checked).toBe(false);
        expect(managed.labels?.[0]?.textContent).toContain("Start WhatsApp through WhatsForge at sign-in");
        managed.click();
        expect(send).toHaveBeenLastCalledWith({ type: "managed-startup", value: true });

        window.wfRender({
            page,
            facts: [],
            dir: "example",
            autostart: true,
            managedStartup: true
        });
        expect(managed.checked).toBe(true);
        managed.click();
        expect(send).toHaveBeenLastCalledWith({ type: "managed-startup", value: false });
    } finally {
        window.close();
    }
});

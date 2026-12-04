// @vitest-environment jsdom
import {
    FOCUS_SESSION_STORAGE_KEY,
    notificationsBlocked,
    type RailButtonDef,
    saveHostFocusSession
} from "@whatsforge/core";
import { afterEach, describe, expect, it, vi } from "vitest";

const railRegistry = vi.hoisted(() => {
    const buttons = new Map<string, RailButtonDef>();
    const unregisterFns = new Map<string, ReturnType<typeof vi.fn>>();
    return {
        buttons,
        unregisterFns,
        registerRailButton: vi.fn((def: RailButtonDef) => {
            buttons.set(def.id, { ...def });
            const off = vi.fn(() => {
                buttons.delete(def.id);
            });
            unregisterFns.set(def.id, off);
            return off;
        }),
        updateRailButton: vi.fn((id: string, patch: Partial<Omit<RailButtonDef, "id">>) => {
            const cur = buttons.get(id);
            if (cur) buttons.set(id, { ...cur, ...patch });
        }),
        closeWhatsForgePanel: vi.fn()
    };
});

vi.mock("@whatsforge/core", async importOriginal => {
    const actual = await importOriginal<typeof import("@whatsforge/core")>();
    return {
        ...actual,
        registerRailButton: railRegistry.registerRailButton,
        updateRailButton: railRegistry.updateRailButton,
        closeWhatsForgePanel: railRegistry.closeWhatsForgePanel
    };
});

import focus, { FOCUS_SCHEDULES_STORAGE_KEY } from "../focus-mode";
import { domContext } from "./dom-context";

const cleanup: Array<() => void> = [];

afterEach(() => {
    for (const fn of cleanup.splice(0).reverse()) fn();
    document.body.innerHTML = "";
    document.getElementById("wf-focus-blackout")?.remove();
    document.getElementById("wf-focus-break-pill")?.remove();
    document.getElementById("wf-focus-prelock-toast")?.remove();
    document.getElementById("wf-focus-picker")?.remove();
    saveHostFocusSession(null);
    delete (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.host_state")];
    localStorage.clear();
    railRegistry.buttons.clear();
    railRegistry.unregisterFns.clear();
    vi.clearAllMocks();
    vi.useRealTimers();
});

function setupAppDom() {
    document.body.innerHTML = '<div id="app"><div>WhatsApp Chat List</div></div>';
    document.title = "(2) WhatsApp";
}

describe("Focus mode overhaul", () => {
    it("treats a press on the labelled rail button padding as the same Focus toggle", () => {
        setupAppDom();
        const h = domContext(focus);
        h.start();
        cleanup.push(h.stop);

        const rail = document.createElement("button");
        rail.setAttribute("aria-label", "Focus mode");
        rail.innerHTML = '<span data-testid="wf-focus-navbar-item"><svg></svg></span>';
        document.body.append(rail);
        rail.addEventListener("click", () => railRegistry.buttons.get("focus-mode")?.onClick());
        const tap = (target: Element) => {
            target.dispatchEvent(new Event("pointerdown", { bubbles: true }));
            target.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
        };
        tap(rail.querySelector("svg")!);
        expect(document.getElementById("wf-focus-picker")).not.toBeNull();
        tap(rail);
        expect(document.getElementById("wf-focus-picker")).toBeNull();
    });

    it("registers and removes the left-rail button and updates active state with picker & session", () => {
        setupAppDom();
        const h = domContext(focus);
        h.start();
        cleanup.push(h.stop);

        expect(railRegistry.registerRailButton).toHaveBeenCalledTimes(1);
        const btn = railRegistry.buttons.get("focus-mode");
        expect(btn).toBeDefined();
        expect(btn?.testid).toBe("wf-focus-navbar-item");
        expect(btn?.active).toBe(false);

        // Clicking rail button opens picker and marks rail button active.
        btn?.onClick();
        expect(railRegistry.closeWhatsForgePanel).toHaveBeenCalledTimes(1);
        expect(document.getElementById("wf-focus-picker")).not.toBeNull();
        expect(railRegistry.buttons.get("focus-mode")?.active).toBe(true);

        // Clicking again closes picker.
        btn?.onClick();
        expect(document.getElementById("wf-focus-picker")).toBeNull();
        expect(railRegistry.buttons.get("focus-mode")?.active).toBe(false);

        // Disabling plugin unregisters the rail button cleanly.
        h.stop();
        expect(railRegistry.buttons.has("focus-mode")).toBe(false);
        expect(railRegistry.unregisterFns.get("focus-mode")).toHaveBeenCalledTimes(1);
    });

    it("runs a flexible Timer session from the picker, blacks out #app, blocks hotkeys, and unlocks cleanly", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 2, 14, 0, 0));
        setupAppDom();

        const h = domContext(focus);
        h.start();
        cleanup.push(h.stop);

        railRegistry.buttons.get("focus-mode")?.onClick();
        const picker = document.getElementById("wf-focus-picker")!;
        expect(picker).not.toBeNull();

        // Select 45m preset, enter a goal, turn off strict lock, and start focus.
        const chip45 = Array.from(picker.querySelectorAll<HTMLButtonElement>(".wf-fp-chip")).find(
            b => b.textContent === "45m"
        )!;
        chip45.click();

        const goalInput = picker.querySelector<HTMLInputElement>('input[type="text"]')!;
        goalInput.value = "Finish thesis draft";
        goalInput.dispatchEvent(new Event("input", { bubbles: true }));

        picker.querySelector<HTMLButtonElement>('[data-testid="wf-focus-timer-strict"]')!.click();
        picker.querySelector<HTMLButtonElement>('[data-testid="wf-focus-start-timer"]')!.click();

        // Picker closes, blackout mounts, #app goes inert + hidden, notifications silenced.
        expect(document.getElementById("wf-focus-picker")).toBeNull();
        const blackout = document.getElementById("wf-focus-blackout")!;
        expect(blackout).not.toBeNull();
        expect(blackout.textContent).toContain("FOCUS SESSION");
        expect(blackout.textContent).toContain("45:00");
        expect(blackout.textContent).toContain("Finish thesis draft");
        expect(blackout.textContent).toContain("Unlocks at 14:45");
        expect(document.getElementById("app")!.getAttribute("aria-hidden")).toBe("true");
        expect(document.title).toBe("WhatsApp — Focus Mode");
        expect(notificationsBlocked()).toBe(true);

        // Hotkeys like Ctrl+F and Escape are blocked while blacked out.
        const ctrlF = new KeyboardEvent("keydown", { key: "f", ctrlKey: true, cancelable: true });
        window.dispatchEvent(ctrlF);
        expect(ctrlF.defaultPrevented).toBe(true);

        const esc = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
        window.dispatchEvent(esc);
        expect(esc.defaultPrevented).toBe(true);

        // Advance 10 seconds -> countdown updates.
        vi.advanceTimersByTime(10_000);
        expect(blackout.textContent).toContain("44:50");

        // End flexible session.
        blackout.querySelector<HTMLButtonElement>('[data-wf-focus-action="end-session"]')!.click();
        expect(document.getElementById("wf-focus-blackout")).toBeNull();
        expect(document.getElementById("app")!.getAttribute("aria-hidden")).toBeNull();
        expect(document.title).toBe("(2) WhatsApp");
        expect(notificationsBlocked()).toBe(false);
    });

    it("handles Pomodoro Focus -> Break prompt -> Unlock for this break -> Auto-relock next Focus cycle", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 2, 9, 0, 0));
        setupAppDom();

        const h = domContext(focus, { breakBehavior: "prompt" });
        h.start();
        cleanup.push(h.stop);

        railRegistry.buttons.get("focus-mode")?.onClick();
        const picker = document.getElementById("wf-focus-picker")!;
        picker.querySelector<HTMLButtonElement>('[data-testid="wf-focus-tab-pomodoro"]')!.click();

        // Set short 1m focus, 1m short break, 2 cycles for fast verification.
        const inputs = picker.querySelectorAll<HTMLInputElement>('input[type="number"]');
        inputs[0].value = "1";
        inputs[0].dispatchEvent(new Event("input", { bubbles: true }));
        inputs[1].value = "1";
        inputs[1].dispatchEvent(new Event("input", { bubbles: true }));
        inputs[3].value = "2";
        inputs[3].dispatchEvent(new Event("input", { bubbles: true }));

        picker.querySelector<HTMLButtonElement>('[data-testid="wf-focus-start-pomodoro"]')!.click();

        let blackout = document.getElementById("wf-focus-blackout")!;
        expect(blackout.textContent).toContain("POMODORO · CYCLE 1 OF 2");
        expect(notificationsBlocked()).toBe(true);

        // Advance 1 minute -> enters Short break with prompt copy.
        vi.advanceTimersByTime(60_000);
        blackout = document.getElementById("wf-focus-blackout")!;
        expect(blackout.textContent).toContain("SHORT BREAK");
        expect(blackout.textContent).toContain(
            "You can unlock WhatsApp now, or drink water or do light exercise."
        );
        const unlockBtn = blackout.querySelector<HTMLButtonElement>('[data-wf-focus-action="unlock-break"]')!;
        expect(unlockBtn).not.toBeNull();

        // Click "Unlock for this break" -> blackout lifts, break pill appears, notifications allowed during break.
        unlockBtn.click();
        expect(document.getElementById("wf-focus-blackout")).toBeNull();
        const breakPill = document.getElementById("wf-focus-break-pill")!;
        expect(breakPill).not.toBeNull();
        expect(breakPill.textContent).toContain("Break · 01:00");
        expect(notificationsBlocked()).toBe(false);

        // When break ends (60s later), Cycle 2 Focus snaps blackout back in place!
        vi.advanceTimersByTime(60_000);
        expect(document.getElementById("wf-focus-break-pill")).toBeNull();
        blackout = document.getElementById("wf-focus-blackout")!;
        expect(blackout).not.toBeNull();
        expect(blackout.textContent).toContain("POMODORO · CYCLE 2 OF 2");
        expect(notificationsBlocked()).toBe(true);
    });

    it("enforces Strict Study Lock with no unlock button, DOM watchdog repair, and synchronous restart persistence", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 2, 16, 0, 0));
        setupAppDom();

        const h1 = domContext(focus, { defaultStrict: true });
        h1.start();

        railRegistry.buttons.get("focus-mode")?.onClick();
        document
            .getElementById("wf-focus-picker")!
            .querySelector<HTMLButtonElement>('[data-testid="wf-focus-start-timer"]')!
            .click();

        const blackout = document.getElementById("wf-focus-blackout")!;
        expect(blackout.textContent).toContain(
            "Strict lock active · Quit WhatsForge from tray to stop early"
        );
        expect(blackout.querySelector('[data-wf-focus-action="end-session"]')).toBeNull();
        expect(localStorage.getItem(FOCUS_SESSION_STORAGE_KEY)).not.toBeNull();

        // Watchdog repairs blackout if removed from DOM.
        blackout.remove();
        expect(document.getElementById("wf-focus-blackout")).toBeNull();
        await Promise.resolve();
        expect(document.getElementById("wf-focus-blackout")).not.toBeNull();

        // Simulate plugin teardown & fresh page restart while session is still un-expired.
        h1.stop();
        expect(document.getElementById("wf-focus-blackout")).toBeNull();

        const h2 = domContext(focus, { defaultStrict: true });
        h2.start();
        cleanup.push(h2.stop);

        // Synchronously engages blackout & suppression immediately on init()!
        const restored = document.getElementById("wf-focus-blackout")!;
        expect(restored).not.toBeNull();
        expect(restored.textContent).toContain("Strict lock active");
        expect(notificationsBlocked()).toBe(true);
    });

    it("shows a 15s pre-lock warning for recurring schedules and auto-locks or allows Skip today", () => {
        vi.useFakeTimers();
        // Wednesday 2026-12-02 at 08:59:40 (20s before 09:00 schedule)
        vi.setSystemTime(new Date(2026, 11, 2, 8, 59, 40));
        setupAppDom();

        localStorage.setItem(
            FOCUS_SCHEDULES_STORAGE_KEY,
            JSON.stringify([
                {
                    id: "morning",
                    label: "Morning deep work",
                    enabled: true,
                    days: [3], // Wednesday
                    startMin: 9 * 60,
                    endMin: 10 * 60,
                    strict: true
                }
            ])
        );

        const h = domContext(focus);
        h.start();
        cleanup.push(h.stop);

        expect(document.getElementById("wf-focus-prelock-toast")).toBeNull();
        expect(document.getElementById("wf-focus-blackout")).toBeNull();

        // Advance 15s to 08:59:55 -> inside 15s lead window -> warning toast appears!
        vi.advanceTimersByTime(15_000);
        const toast = document.getElementById("wf-focus-prelock-toast")!;
        expect(toast).not.toBeNull();
        expect(toast.textContent).toContain("Focus schedule starts in 5s — Morning deep work");

        // Advance 5s to 09:00:00 -> schedule engages blackout!
        vi.advanceTimersByTime(5_000);
        expect(document.getElementById("wf-focus-prelock-toast")).toBeNull();
        const blackout = document.getElementById("wf-focus-blackout")!;
        expect(blackout).not.toBeNull();
        expect(blackout.textContent).toContain("SCHEDULED FOCUS");
        expect(blackout.textContent).toContain("Morning deep work");
        h.stop();

        // Verify "Skip today" cancels only today's pending occurrence before lock engages.
        saveHostFocusSession(null);
        delete (globalThis as Record<PropertyKey, unknown>)[Symbol.for("whatsforge.host_state")];
        vi.setSystemTime(new Date(2026, 11, 2, 8, 59, 50));
        const hSkip = domContext(focus);
        hSkip.start();
        cleanup.push(hSkip.stop);

        const skipToast = document.getElementById("wf-focus-prelock-toast")!;
        expect(skipToast).not.toBeNull();
        skipToast.querySelector<HTMLButtonElement>('[data-wf-focus-action="skip-schedule-today"]')!.click();
        expect(document.getElementById("wf-focus-prelock-toast")).toBeNull();

        vi.advanceTimersByTime(15_000);
        expect(document.getElementById("wf-focus-blackout")).toBeNull();
    });
});

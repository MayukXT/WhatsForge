import type { PluginContext } from "@whatsforge/core";
import { formatCountdown } from "./blackout";
import type { FocusEngine, FocusEngineSnapshot, FocusSchedule } from "./engine";
import { createFocusUiStyles, PICKER_ID } from "./styles";

export { createFocusUiStyles, PICKER_ID };
export type PickerTab = "timer" | "pomodoro" | "schedule";

const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"] as const;
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function formatMinutesHHMM(min: number): string {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function parseTimeToMinutes(value: string, fallback: number): number {
    const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
    if (!match) return fallback;
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (h === 24 && m === 0) return 1440;
    if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
        return fallback;
    }
    return h * 60 + m;
}

function summarizeDays(days: number[]): string {
    if (days.length === 7) return "Every day";
    if (days.length === 5 && [1, 2, 3, 4, 5].every(d => days.includes(d))) return "Weekdays";
    if (days.length === 2 && days.includes(0) && days.includes(6)) return "Weekends";
    return days
        .map(d => DAY_SHORT[d] ?? "")
        .filter(Boolean)
        .join(", ");
}

function buildToggleRow(
    title: string,
    hint: string,
    checked: boolean,
    testId: string,
    onToggle: (next: boolean) => void
): HTMLElement {
    const row = document.createElement("div");
    row.className = "wf-fp-toggle-row";

    const copy = document.createElement("div");
    copy.className = "wf-fp-toggle-copy";
    const t = document.createElement("p");
    t.className = "wf-fp-toggle-title";
    t.textContent = title;
    const h = document.createElement("p");
    h.className = "wf-fp-toggle-hint";
    h.textContent = hint;
    copy.append(t, h);

    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "wf-fp-switch";
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-checked", checked ? "true" : "false");
    sw.setAttribute("aria-label", title);
    sw.dataset.testid = testId;
    sw.addEventListener("click", () => onToggle(!checked));

    row.append(copy, sw);
    return row;
}

function buildNumberField(
    label: string,
    val: number,
    min: number,
    max: number,
    onVal: (n: number) => void,
    onInvalid?: (message: string) => void
): HTMLElement {
    const wrap = document.createElement("div");
    const l = document.createElement("label");
    l.className = "wf-fp-label";
    l.textContent = label;
    const input = document.createElement("input");
    input.type = "number";
    input.className = "wf-fp-input";
    input.min = String(min);
    input.max = String(max);
    input.value = String(val);
    input.addEventListener("input", () => {
        const n = Number(input.value);
        if (Number.isFinite(n) && n >= min && n <= max) {
            onInvalid?.("");
            onVal(Math.round(n));
        } else {
            onInvalid?.(`Enter a value between ${min} and ${max}.`);
        }
    });
    input.addEventListener("blur", () => {
        const raw = Number(input.value);
        const clamped = Number.isFinite(raw) ? Math.max(min, Math.min(max, Math.round(raw))) : val;
        input.value = String(clamped);
        onVal(clamped);
        onInvalid?.("");
    });
    wrap.append(l, input);
    return wrap;
}

function buildScheduleRow(schedule: FocusSchedule, engine: FocusEngine): HTMLElement {
    const card = document.createElement("div");
    card.className = "wf-fp-schedule-card";

    const meta = document.createElement("div");
    meta.className = "wf-fp-schedule-meta";
    const name = document.createElement("p");
    name.className = "wf-fp-schedule-name";
    name.textContent = schedule.label;
    const sub = document.createElement("p");
    sub.className = "wf-fp-schedule-sub";
    sub.textContent = `${summarizeDays(schedule.days)} · ${formatMinutesHHMM(schedule.startMin)}–${formatMinutesHHMM(schedule.endMin)}${schedule.strict ? " · Strict" : ""}`;
    meta.append(name, sub);

    const controls = document.createElement("div");
    controls.className = "wf-fp-row";
    controls.style.gap = "6px";

    const sw = document.createElement("button");
    sw.type = "button";
    sw.className = "wf-fp-switch";
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-checked", schedule.enabled ? "true" : "false");
    sw.setAttribute("aria-label", `Toggle ${schedule.label}`);
    sw.addEventListener("click", () => {
        engine.toggleSchedule(schedule.id);
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "wf-fp-del";
    del.setAttribute("aria-label", `Remove ${schedule.label}`);
    del.textContent = "×";
    del.addEventListener("click", () => {
        engine.removeSchedule(schedule.id);
    });

    controls.append(sw, del);
    card.append(meta, controls);
    return card;
}

interface PickerDraftState {
    activeTab: PickerTab;
    timerMinutes: number;
    timerGoal: string;
    timerStrict: boolean;
    timerError: string;
    pomoFocus: number;
    pomoShort: number;
    pomoLong: number;
    pomoCycles: number;
    pomoGoal: string;
    pomoStrict: boolean;
    pomoError: string;
    addingSchedule: boolean;
    schedLabel: string;
    schedDays: number[];
    schedStart: string;
    schedEnd: string;
    schedAllDay: boolean;
    schedStrict: boolean;
    schedError: string;
}

function renderTimerTab(
    body: HTMLElement,
    draft: PickerDraftState,
    engine: FocusEngine,
    renderSheet: () => void,
    close: () => void
): void {
    const durWrap = document.createElement("div");
    const durLabel = document.createElement("span");
    durLabel.className = "wf-fp-label";
    durLabel.textContent = "Duration";
    const presets = document.createElement("div");
    presets.className = "wf-fp-presets";

    for (const mins of [15, 25, 45, 60, 90]) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "wf-fp-chip";
        chip.textContent = `${mins}m`;
        chip.setAttribute("aria-pressed", draft.timerMinutes === mins ? "true" : "false");
        chip.addEventListener("click", () => {
            draft.timerMinutes = mins;
            renderSheet();
        });
        presets.append(chip);
    }

    const customRow = document.createElement("div");
    customRow.className = "wf-fp-row";
    customRow.style.marginTop = "8px";
    const customLbl = document.createElement("span");
    customLbl.className = "wf-fp-label";
    customLbl.style.margin = "0";
    customLbl.textContent = "Custom minutes";
    const customInput = document.createElement("input");
    customInput.type = "number";
    customInput.min = "1";
    customInput.max = "480";
    customInput.value = String(draft.timerMinutes);
    customInput.className = "wf-fp-input wf-fp-input--compact";
    customInput.setAttribute("aria-label", "Custom focus minutes");
    const errEl = document.createElement("p");
    errEl.className = "wf-fp-toggle-hint";
    errEl.style.color = "var(--wf-danger-ink, #ffb9b2)";
    errEl.hidden = !draft.timerError;
    errEl.textContent = draft.timerError;

    customInput.addEventListener("input", () => {
        const val = Number(customInput.value);
        if (Number.isFinite(val) && val >= 1 && val <= 480) {
            draft.timerMinutes = Math.round(val);
            draft.timerError = "";
            errEl.hidden = true;
            errEl.textContent = "";
        } else {
            draft.timerError = "Enter between 1 and 480 minutes.";
            errEl.hidden = false;
            errEl.textContent = draft.timerError;
        }
    });
    customInput.addEventListener("blur", () => {
        const val = Number(customInput.value);
        const clamped = Number.isFinite(val)
            ? Math.max(1, Math.min(480, Math.round(val)))
            : draft.timerMinutes;
        customInput.value = String(clamped);
        draft.timerMinutes = clamped;
        draft.timerError = "";
        errEl.hidden = true;
    });
    customRow.append(customLbl, customInput);
    durWrap.append(durLabel, presets, customRow, errEl);

    const goalWrap = document.createElement("div");
    const goalLbl = document.createElement("label");
    goalLbl.className = "wf-fp-label";
    goalLbl.textContent = "Session goal";
    const goalInput = document.createElement("input");
    goalInput.type = "text";
    goalInput.className = "wf-fp-input";
    goalInput.placeholder = "What are you focusing on? (optional)";
    goalInput.value = draft.timerGoal;
    goalInput.maxLength = 120;
    goalInput.addEventListener("input", () => {
        draft.timerGoal = goalInput.value;
    });
    goalWrap.append(goalLbl, goalInput);

    const strictRow = buildToggleRow(
        "Strict Study Lock",
        "No unlock button until timer ends",
        draft.timerStrict,
        "wf-focus-timer-strict",
        next => {
            draft.timerStrict = next;
            renderSheet();
        }
    );

    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = "wf-fp-primary";
    startBtn.dataset.testid = "wf-focus-start-timer";
    startBtn.textContent = "Start focus";
    startBtn.addEventListener("click", () => {
        close();
        engine.startTimer({
            minutes: draft.timerMinutes,
            strict: draft.timerStrict,
            label: draft.timerGoal
        });
    });

    body.append(durWrap, goalWrap, strictRow, startBtn);
}

function renderPomodoroTab(
    body: HTMLElement,
    draft: PickerDraftState,
    engine: FocusEngine,
    renderSheet: () => void,
    close: () => void
): void {
    const presetsWrap = document.createElement("div");
    const pLabel = document.createElement("span");
    pLabel.className = "wf-fp-label";
    pLabel.textContent = "Preset";
    const presets = document.createElement("div");
    presets.className = "wf-fp-presets";

    const presetDefs = [
        { label: "25 / 5", focus: 25, short: 5, long: 15, cycles: 4 },
        { label: "50 / 10", focus: 50, short: 10, long: 20, cycles: 3 }
    ];
    for (const preset of presetDefs) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "wf-fp-chip";
        chip.textContent = preset.label;
        chip.setAttribute(
            "aria-pressed",
            draft.pomoFocus === preset.focus && draft.pomoShort === preset.short ? "true" : "false"
        );
        chip.addEventListener("click", () => {
            draft.pomoFocus = preset.focus;
            draft.pomoShort = preset.short;
            draft.pomoLong = preset.long;
            draft.pomoCycles = preset.cycles;
            renderSheet();
        });
        presets.append(chip);
    }
    presetsWrap.append(pLabel, presets);

    const pomoErr = document.createElement("p");
    pomoErr.className = "wf-fp-toggle-hint";
    pomoErr.style.color = "var(--wf-danger-ink, #ffb9b2)";
    pomoErr.hidden = !draft.pomoError;
    pomoErr.textContent = draft.pomoError;
    const setPomoError = (msg: string) => {
        draft.pomoError = msg;
        pomoErr.hidden = !msg;
        pomoErr.textContent = msg;
    };

    const grid = document.createElement("div");
    grid.className = "wf-fp-grid2";
    grid.append(
        buildNumberField(
            "Focus (min)",
            draft.pomoFocus,
            1,
            180,
            n => {
                draft.pomoFocus = n;
            },
            setPomoError
        ),
        buildNumberField(
            "Short break (min)",
            draft.pomoShort,
            0,
            60,
            n => {
                draft.pomoShort = n;
            },
            setPomoError
        ),
        buildNumberField(
            "Long break (min)",
            draft.pomoLong,
            0,
            90,
            n => {
                draft.pomoLong = n;
            },
            setPomoError
        ),
        buildNumberField(
            "Cycles",
            draft.pomoCycles,
            1,
            12,
            n => {
                draft.pomoCycles = n;
            },
            setPomoError
        )
    );

    const goalWrap = document.createElement("div");
    const goalLbl = document.createElement("label");
    goalLbl.className = "wf-fp-label";
    goalLbl.textContent = "Session goal";
    const goalInput = document.createElement("input");
    goalInput.type = "text";
    goalInput.className = "wf-fp-input";
    goalInput.placeholder = "What are you studying? (optional)";
    goalInput.value = draft.pomoGoal;
    goalInput.maxLength = 120;
    goalInput.addEventListener("input", () => {
        draft.pomoGoal = goalInput.value;
    });
    goalWrap.append(goalLbl, goalInput);

    const strictRow = buildToggleRow(
        "Strict Study Lock",
        "No early exit during focus blocks",
        draft.pomoStrict,
        "wf-focus-pomo-strict",
        next => {
            draft.pomoStrict = next;
            renderSheet();
        }
    );

    const startBtn = document.createElement("button");
    startBtn.type = "button";
    startBtn.className = "wf-fp-primary";
    startBtn.dataset.testid = "wf-focus-start-pomodoro";
    startBtn.textContent = "Start Pomodoro";
    startBtn.addEventListener("click", () => {
        close();
        engine.startPomodoro({
            focusMinutes: draft.pomoFocus,
            shortBreakMinutes: draft.pomoShort,
            longBreakMinutes: draft.pomoLong,
            totalCycles: draft.pomoCycles,
            strict: draft.pomoStrict,
            label: draft.pomoGoal
        });
    });

    body.append(presetsWrap, grid, pomoErr, goalWrap, strictRow, startBtn);
}

function renderScheduleTab(
    body: HTMLElement,
    draft: PickerDraftState,
    latestSnapshot: FocusEngineSnapshot,
    engine: FocusEngine,
    renderSheet: () => void
): void {
    const list = document.createElement("div");
    list.className = "wf-fp-schedule-list";
    if (latestSnapshot.schedules.length === 0) {
        const empty = document.createElement("p");
        empty.className = "wf-fp-empty";
        empty.textContent = "No focus schedules yet. Set recurring quiet hours below.";
        list.append(empty);
    } else {
        for (const s of latestSnapshot.schedules) list.append(buildScheduleRow(s, engine));
    }
    body.append(list);

    if (!draft.addingSchedule) {
        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "wf-fp-secondary";
        addBtn.dataset.testid = "wf-focus-add-schedule";
        addBtn.textContent = "+ Add schedule";
        addBtn.addEventListener("click", () => {
            draft.addingSchedule = true;
            draft.schedError = "";
            renderSheet();
        });
        body.append(addBtn);
        return;
    }

    const labelInput = document.createElement("input");
    labelInput.type = "text";
    labelInput.className = "wf-fp-input";
    labelInput.placeholder = "Schedule name (e.g. Morning study)";
    labelInput.value = draft.schedLabel;
    labelInput.addEventListener("input", () => {
        draft.schedLabel = labelInput.value;
    });

    const daysRow = document.createElement("div");
    daysRow.className = "wf-fp-days";
    DAY_LETTERS.forEach((letter, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "wf-fp-day";
        btn.textContent = letter;
        btn.setAttribute("aria-label", DAY_SHORT[idx] ?? letter);
        btn.setAttribute("aria-pressed", draft.schedDays.includes(idx) ? "true" : "false");
        btn.addEventListener("click", () => {
            draft.schedDays = draft.schedDays.includes(idx)
                ? draft.schedDays.filter(d => d !== idx)
                : [...draft.schedDays, idx].sort((a, b) => a - b);
            renderSheet();
        });
        daysRow.append(btn);
    });

    const times = document.createElement("div");
    times.className = "wf-fp-grid2";
    const makeTimeField = (label: string, value: string, onChange: (val: string) => void) => {
        const wrap = document.createElement("div");
        const lbl = document.createElement("label");
        lbl.className = "wf-fp-label";
        lbl.textContent = label;
        const input = document.createElement("input");
        input.type = "time";
        input.className = "wf-fp-input";
        input.value = value;
        input.addEventListener("input", () => onChange(input.value));
        wrap.append(lbl, input);
        return wrap;
    };
    times.append(
        makeTimeField("Starts", draft.schedStart, val => {
            draft.schedAllDay = false;
            draft.schedStart = val;
        }),
        makeTimeField("Ends", draft.schedEnd, val => {
            draft.schedAllDay = false;
            draft.schedEnd = val;
        })
    );

    const allDayRow = buildToggleRow(
        "All day (24 hours)",
        "Lock for the entire selected day (00:00–24:00)",
        draft.schedAllDay,
        "wf-focus-sched-allday",
        next => {
            draft.schedAllDay = next;
            if (next) {
                draft.schedStart = "00:00";
                draft.schedEnd = "24:00";
            } else if (draft.schedEnd === "24:00") {
                draft.schedEnd = "12:00";
            }
            renderSheet();
        }
    );

    const strictRow = buildToggleRow(
        "Strict lock",
        "15s warning before auto-lock",
        draft.schedStrict,
        "wf-focus-sched-strict",
        next => {
            draft.schedStrict = next;
            renderSheet();
        }
    );

    body.append(labelInput, daysRow, times, allDayRow, strictRow);

    if (draft.schedError) {
        const err = document.createElement("p");
        err.className = "wf-fp-toggle-hint";
        err.style.color = "var(--wf-danger-ink, #ffb9b2)";
        err.textContent = draft.schedError;
        body.append(err);
    }

    const actions = document.createElement("div");
    actions.className = "wf-fp-grid2";
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "wf-fp-secondary";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => {
        draft.addingSchedule = false;
        draft.schedError = "";
        renderSheet();
    });
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "wf-fp-primary";
    saveBtn.dataset.testid = "wf-focus-save-schedule";
    saveBtn.textContent = "Save schedule";
    saveBtn.addEventListener("click", () => {
        const startMin = draft.schedAllDay ? 0 : parseTimeToMinutes(draft.schedStart, -1);
        const endMin = draft.schedAllDay ? 1440 : parseTimeToMinutes(draft.schedEnd, -1);
        if (draft.schedDays.length === 0) {
            draft.schedError = "Pick at least one day.";
            renderSheet();
            return;
        }
        if (startMin < 0 || endMin < 0 || startMin === endMin) {
            draft.schedError = "Choose distinct start and end times.";
            renderSheet();
            return;
        }
        engine.addSchedule({
            label: draft.schedLabel,
            days: draft.schedDays,
            startMin,
            endMin,
            strict: draft.schedStrict,
            enabled: true
        });
        draft.addingSchedule = false;
        draft.schedAllDay = false;
        draft.schedError = "";
        renderSheet();
    });
    actions.append(cancelBtn, saveBtn);
    body.append(actions);
}

export interface FocusPickerController {
    isOpen: () => boolean;
    open: (tab?: PickerTab) => void;
    close: () => void;
    toggle: () => void;
    sync: (snapshot: FocusEngineSnapshot) => void;
    dispose: () => void;
}

export type FocusPicker = FocusPickerController;

export function createFocusPicker(
    ctx: PluginContext,
    engine: FocusEngine,
    onVisibilityChange?: (open: boolean) => void
): FocusPickerController {
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
        return {
            isOpen: () => false,
            open: () => undefined,
            close: () => undefined,
            toggle: () => undefined,
            sync: () => undefined,
            dispose: () => undefined
        };
    }

    let lastDefaultStrict = ctx.settings.defaultStrict !== false;
    const draft: PickerDraftState = {
        activeTab: "timer",
        timerMinutes: 25,
        timerGoal: "",
        timerStrict: lastDefaultStrict,
        timerError: "",
        pomoFocus: 25,
        pomoShort: 5,
        pomoLong: 15,
        pomoCycles: 4,
        pomoGoal: "",
        pomoStrict: lastDefaultStrict,
        pomoError: "",
        addingSchedule: false,
        schedLabel: "Deep work",
        schedDays: [1, 2, 3, 4, 5],
        schedStart: "09:00",
        schedEnd: "12:00",
        schedAllDay: false,
        schedStrict: lastDefaultStrict,
        schedError: ""
    };

    let openState = false;
    let root: HTMLElement | null = null;
    let latestSnapshot: FocusEngineSnapshot = engine.getSnapshot();
    let listenersAttached = false;
    let lastStructureKey = "";

    const onDocPointerDown = (event: Event) => {
        if (!openState) return;
        const target = event.target as HTMLElement | null;
        if (!target) return;
        if (root?.contains(target)) return;
        if (target.closest?.('[data-testid="wf-focus-navbar-item"]')) return;
        close();
    };

    const onKeyDown = (event: Event) => {
        if (!openState) return;
        const ke = event as KeyboardEvent;
        if (ke.key === "Escape") {
            ke.preventDefault();
            ke.stopPropagation();
            close();
        }
    };

    const attachDismissListeners = () => {
        if (listenersAttached) return;
        listenersAttached = true;
        document.addEventListener("pointerdown", onDocPointerDown, true);
        if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
            window.addEventListener("keydown", onKeyDown, true);
        }
    };

    const detachDismissListeners = () => {
        if (!listenersAttached) return;
        listenersAttached = false;
        document.removeEventListener("pointerdown", onDocPointerDown, true);
        if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
            window.removeEventListener("keydown", onKeyDown, true);
        }
    };

    const renderSheet = () => {
        lastStructureKey = structureSignature(latestSnapshot);
        if (!openState || latestSnapshot.blackoutActive) {
            root?.remove();
            root = null;
            return;
        }

        if (!root?.isConnected) {
            document.getElementById(PICKER_ID)?.remove();
            root = document.createElement("div");
            root.id = PICKER_ID;
            root.setAttribute("role", "dialog");
            root.setAttribute("aria-label", "Focus mode setup");
            (document.body ?? document.documentElement)?.append(root);
        }

        root.replaceChildren();

        const header = document.createElement("div");
        header.className = "wf-fp-header";
        const title = document.createElement("h2");
        title.className = "wf-fp-title";
        title.textContent = "Focus mode";
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "wf-fp-close";
        closeBtn.setAttribute("aria-label", "Close Focus setup");
        closeBtn.textContent = "×";
        closeBtn.addEventListener("click", () => close());
        header.append(title, closeBtn);
        root.append(header);

        if (latestSnapshot.sessionRunning && !latestSnapshot.blackoutActive && latestSnapshot.session) {
            const banner = document.createElement("div");
            banner.className = "wf-fp-banner";
            const info = document.createElement("span");
            info.className = "wf-fp-banner-text";
            info.textContent = `Break · ${formatCountdown(latestSnapshot.remainingMs)}`;
            const relockBtn = document.createElement("button");
            relockBtn.type = "button";
            relockBtn.className = "wf-fp-secondary";
            relockBtn.textContent = "Re-lock";
            relockBtn.addEventListener("click", () => {
                close();
                engine.relockBreak();
            });
            banner.append(info, relockBtn);
            root.append(banner);
        }

        const tabs = document.createElement("div");
        tabs.className = "wf-fp-tabs";
        tabs.setAttribute("role", "tablist");
        for (const [id, label] of [
            ["timer", "Timer"],
            ["pomodoro", "Pomodoro"],
            ["schedule", "Schedule"]
        ] as const) {
            const tab = document.createElement("button");
            tab.type = "button";
            tab.className = "wf-fp-tab";
            tab.setAttribute("role", "tab");
            tab.setAttribute("aria-selected", draft.activeTab === id ? "true" : "false");
            tab.dataset.testid = `wf-focus-tab-${id}`;
            tab.textContent = label;
            tab.addEventListener("click", () => {
                draft.activeTab = id;
                renderSheet();
            });
            tabs.append(tab);
        }
        root.append(tabs);

        const body = document.createElement("div");
        body.className = "wf-fp-body";
        if (draft.activeTab === "timer") renderTimerTab(body, draft, engine, renderSheet, close);
        else if (draft.activeTab === "pomodoro") renderPomodoroTab(body, draft, engine, renderSheet, close);
        else renderScheduleTab(body, draft, latestSnapshot, engine, renderSheet);

        root.append(body);
    };

    const open = (tab?: PickerTab) => {
        if (latestSnapshot.blackoutActive) return;
        if (tab) draft.activeTab = tab;
        openState = true;
        attachDismissListeners();
        renderSheet();
        onVisibilityChange?.(true);
    };

    const close = () => {
        if (!openState) return;
        openState = false;
        detachDismissListeners();
        root?.remove();
        root = null;
        onVisibilityChange?.(false);
    };

    const toggle = () => {
        if (openState) close();
        else open();
    };

    const structureSignature = (snap: FocusEngineSnapshot): string => {
        const showBanner = snap.sessionRunning && !snap.blackoutActive && Boolean(snap.session);
        const schedSig = snap.schedules
            .map(
                s =>
                    `${s.id}:${s.enabled}:${s.label}:${s.startMin}-${s.endMin}:${s.strict}:${s.days.join(",")}`
            )
            .join("|");
        return `${showBanner ? 1 : 0}::${schedSig}`;
    };

    const sync = (snapshot: FocusEngineSnapshot) => {
        latestSnapshot = snapshot;
        const nextStrict = ctx.settings.defaultStrict !== false;
        let strictChanged = false;
        if (nextStrict !== lastDefaultStrict) {
            lastDefaultStrict = nextStrict;
            draft.timerStrict = nextStrict;
            draft.pomoStrict = nextStrict;
            draft.schedStrict = nextStrict;
            strictChanged = true;
        }
        if (snapshot.blackoutActive && openState) {
            close();
            return;
        }
        if (!openState) return;
        const sig = structureSignature(snapshot);
        if (!strictChanged && sig === lastStructureKey && root?.isConnected) {
            const bannerText = root.querySelector<HTMLElement>(".wf-fp-banner-text");
            if (bannerText && snapshot.sessionRunning && !snapshot.blackoutActive) {
                bannerText.textContent = `Break · ${formatCountdown(snapshot.remainingMs)}`;
            }
            return;
        }
        lastStructureKey = sig;
        renderSheet();
    };

    const dispose = () => {
        openState = false;
        detachDismissListeners();
        root?.remove();
        root = null;
    };

    return {
        isOpen: () => openState,
        open,
        close,
        toggle,
        sync,
        dispose
    };
}

import { type PluginContext, railButtonTarget } from "@whatsforge/core";
import { formatCountdown } from "./blackout";
import type { FocusEngine, FocusEngineSnapshot, FocusSchedule } from "./engine";
import { createPickerMotion } from "./picker-motion";
import { createFocusUiStyles, PICKER_ID } from "./styles";

export { createFocusUiStyles, PICKER_ID };
export type PickerTab = "timer" | "pomodoro" | "schedule";
export const FOCUS_RAIL = { id: "focus-mode", title: "Focus mode", testid: "wf-focus-navbar-item" };
const TABS = ["timer", "pomodoro", "schedule"] as const;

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
    sw.addEventListener("click", () => {
        const next = sw.getAttribute("aria-checked") !== "true";
        sw.setAttribute("aria-checked", String(next));
        onToggle(next);
    });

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
    input.setAttribute("aria-label", label);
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
            customInput.value = String(mins);
            draft.timerError = "";
            errEl.hidden = true;
            syncPreset();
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
    function syncPreset() {
        for (const chip of presets.children) {
            chip.setAttribute("aria-pressed", String(chip.textContent === `${draft.timerMinutes}m`));
        }
    }

    customInput.addEventListener("input", () => {
        const val = Number(customInput.value);
        if (Number.isFinite(val) && val >= 1 && val <= 480) {
            draft.timerMinutes = Math.round(val);
            syncPreset();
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
        syncPreset();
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
    goalInput.setAttribute("aria-label", "Session goal");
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
            const values = [preset.focus, preset.short, preset.long, preset.cycles];
            grid.querySelectorAll("input").forEach((input, i) => {
                input.value = String(values[i]);
            });
            for (const item of presets.children) item.setAttribute("aria-pressed", String(item === chip));
            setPomoError("");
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
    goalInput.setAttribute("aria-label", "Session goal");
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
    labelInput.setAttribute("aria-label", "Schedule name");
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
            btn.setAttribute("aria-pressed", String(draft.schedDays.includes(idx)));
        });
        daysRow.append(btn);
    });

    const times = document.createElement("div");
    times.className = "wf-fp-grid2";
    const timeFields: HTMLInputElement[] = [];
    const makeTimeField = (label: string, value: string, onChange: (val: string) => void) => {
        const wrap = document.createElement("div");
        const lbl = document.createElement("label");
        lbl.className = "wf-fp-label";
        lbl.textContent = label;
        const input = document.createElement("input");
        input.type = "time";
        input.className = "wf-fp-input";
        input.setAttribute("aria-label", label);
        input.value = value === "24:00" ? "00:00" : value;
        input.disabled = draft.schedAllDay;
        input.addEventListener("input", () => onChange(input.value));
        timeFields.push(input);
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
            for (const input of timeFields) input.disabled = next;
            timeFields[0]!.value = draft.schedStart;
            timeFields[1]!.value = next ? "00:00" : draft.schedEnd;
        }
    );

    const strictRow = buildToggleRow(
        "Strict lock",
        "15s warning before auto-lock",
        draft.schedStrict,
        "wf-focus-sched-strict",
        next => {
            draft.schedStrict = next;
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
    toggle: (event?: MouseEvent) => void;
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
    let pointerMotion = false;
    let trigger: HTMLElement | undefined;
    let sheet: ReturnType<typeof buildSheet> | undefined;
    let body: HTMLElement | undefined;
    let latestSnapshot = engine.getSnapshot();
    let lastStructureKey = "";

    function buildSheet() {
        const root = document.createElement("div");
        root.id = PICKER_ID;
        root.setAttribute("role", "dialog");
        root.setAttribute("aria-label", "Focus mode setup");
        const surface = document.createElement("div");
        surface.className = "wf-fp-surface";
        surface.setAttribute("aria-hidden", "true");
        const scroll = document.createElement("div");
        scroll.className = "wf-fp-scroll";
        const header = document.createElement("div");
        header.className = "wf-fp-header";
        const title = document.createElement("h2");
        title.className = "wf-fp-title";
        title.textContent = "Focus mode";
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "wf-fp-close";
        closeBtn.setAttribute("aria-label", "Close Focus setup");
        closeBtn.addEventListener("click", event => close(event.detail > 0));
        header.append(title, closeBtn);

        const banner = document.createElement("div");
        banner.className = "wf-fp-banner";
        const bannerText = document.createElement("span");
        bannerText.className = "wf-fp-banner-text";
        const relock = document.createElement("button");
        relock.type = "button";
        relock.className = "wf-fp-secondary";
        relock.textContent = "Re-lock";
        relock.addEventListener("click", () => {
            close(false, false);
            engine.relockBreak();
        });
        banner.append(bannerText, relock);

        const tabs = document.createElement("div");
        tabs.className = "wf-fp-tabs";
        tabs.setAttribute("role", "tablist");
        tabs.setAttribute("aria-label", "Session type");
        const indicator = document.createElement("span");
        indicator.className = "wf-fp-indicator";
        indicator.setAttribute("aria-hidden", "true");
        tabs.append(indicator);
        const stage = document.createElement("div");
        stage.className = "wf-fp-stage";
        stage.id = "wf-focus-pane";
        stage.setAttribute("role", "tabpanel");

        const buttons = TABS.map((id, index) => {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "wf-fp-tab";
            button.id = `wf-focus-tab-${id}`;
            button.dataset.testid = button.id;
            button.setAttribute("role", "tab");
            button.setAttribute("aria-controls", stage.id);
            button.textContent = ["Timer", "Pomodoro", "Schedule"][index]!;
            button.addEventListener("click", event => selectTab(id, event.detail > 0));
            button.addEventListener("keydown", event => {
                const forward = tabs.matches(":dir(rtl)") ? -1 : 1;
                const next = {
                    ArrowLeft: index - forward,
                    ArrowRight: index + forward,
                    Home: 0,
                    End: TABS.length - 1
                }[event.key];
                if (next === undefined) return;
                event.preventDefault();
                const wrapped = (next + TABS.length) % TABS.length;
                selectTab(TABS[wrapped]!, false);
                buttons[wrapped]?.focus();
            });
            tabs.append(button);
            return button;
        });

        scroll.append(header, banner, tabs, stage);
        root.append(surface, scroll);
        (document.body ?? document.documentElement).append(root);
        return {
            root,
            surface,
            scroll,
            stage,
            buttons,
            indicator,
            banner,
            bannerText,
            motion: createPickerMotion(root, surface, scroll)
        };
    }

    function markInput(animate: boolean) {
        pointerMotion = animate;
        if (sheet) sheet.root.dataset.motion = animate ? "pointer" : "instant";
    }

    function onDocPointerDown(event: Event) {
        if (!openState || !(event.target instanceof Element)) return;
        markInput(true);
        if (sheet?.root.contains(event.target) || railButtonTarget(event.target, FOCUS_RAIL)) return;
        close(true, false);
    }

    function onKeyDown(event: KeyboardEvent) {
        if (!openState) return;
        markInput(false);
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close(false);
        }
    }

    function renderSheet(direction = 0) {
        if (!sheet || !openState) return;
        lastStructureKey = structureSignature(latestSnapshot);
        const { banner, bannerText, buttons, stage, indicator, motion } = sheet;
        const height = body ? motion.visibleHeight(pointerMotion) : 0;
        const index = TABS.indexOf(draft.activeTab);
        indicator.style.setProperty("--wf-tab-index", String(index));
        buttons.forEach((button, i) => {
            button.setAttribute("aria-selected", String(i === index));
            button.tabIndex = i === index ? 0 : -1;
        });
        banner.hidden = !(
            latestSnapshot.sessionRunning &&
            !latestSnapshot.blackoutActive &&
            latestSnapshot.session
        );
        if (!banner.hidden) bannerText.textContent = `Break · ${formatCountdown(latestSnapshot.remainingMs)}`;

        const previous = body;
        body = document.createElement("div");
        body.className = "wf-fp-body";
        stage.setAttribute("aria-labelledby", buttons[index]!.id);
        const startSession = () => close(false, false);
        if (draft.activeTab === "timer") renderTimerTab(body, draft, engine, startSession);
        else if (draft.activeTab === "pomodoro") renderPomodoroTab(body, draft, engine, startSession);
        else renderScheduleTab(body, draft, latestSnapshot, engine, renderSheet);
        stage.append(body);
        const forward = stage.matches(":dir(rtl)") ? -direction : direction;
        motion.changePane(previous, body, forward, pointerMotion);
        motion.fit(height);
    }

    function selectTab(tab: PickerTab, animate: boolean) {
        markInput(animate);
        const direction = Math.sign(TABS.indexOf(tab) - TABS.indexOf(draft.activeTab));
        if (!direction) return;
        draft.activeTab = tab;
        renderSheet(direction);
    }

    function removeSheet() {
        sheet?.motion.dispose();
        sheet?.root.remove();
        sheet = undefined;
        body = undefined;
    }

    function open(tab?: PickerTab) {
        if (latestSnapshot.blackoutActive) return;
        if (openState) {
            if (tab) selectTab(tab, pointerMotion);
            return;
        }
        openState = true;
        if (!sheet?.root.isConnected) {
            removeSheet();
            sheet = buildSheet();
        }
        sheet.root.inert = false;
        sheet.root.removeAttribute("aria-hidden");
        markInput(pointerMotion);
        if (tab) draft.activeTab = tab;
        renderSheet();
        if (trigger) sheet.motion.setOrigin(trigger);
        sheet.motion.show(true, pointerMotion);
        document.addEventListener("pointerdown", onDocPointerDown, true);
        window.addEventListener("keydown", onKeyDown, true);
        if (!pointerMotion) sheet.buttons[TABS.indexOf(draft.activeTab)]?.focus({ preventScroll: true });
        onVisibilityChange?.(true);
    }

    function close(animate = pointerMotion, restoreFocus = true) {
        if (!openState) return;
        openState = false;
        document.removeEventListener("pointerdown", onDocPointerDown, true);
        window.removeEventListener("keydown", onKeyDown, true);
        onVisibilityChange?.(false);
        if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
        if (!sheet) return;
        sheet.root.inert = true;
        sheet.root.setAttribute("aria-hidden", "true");
        sheet.motion.show(false, animate, removeSheet);
    }

    function toggle(event?: MouseEvent) {
        const target = event?.target;
        if (target instanceof Element) {
            const button = railButtonTarget(target, FOCUS_RAIL);
            if (button instanceof HTMLElement) trigger = button;
        }
        markInput(Boolean(event?.detail));
        if (openState) close();
        else open();
    }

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
        if (snapshot.blackoutActive) {
            close(false, false);
            removeSheet();
            return;
        }
        if (!openState) return;
        if (!sheet?.root.isConnected) {
            close(false, false);
            return;
        }
        const sig = structureSignature(snapshot);
        if (!strictChanged && sig === lastStructureKey && sheet?.root.isConnected) {
            const bannerText = sheet.bannerText;
            if (bannerText && snapshot.sessionRunning && !snapshot.blackoutActive) {
                bannerText.textContent = `Break · ${formatCountdown(snapshot.remainingMs)}`;
            }
            return;
        }
        lastStructureKey = sig;
        renderSheet();
    };

    const dispose = () => {
        close(false, false);
        removeSheet();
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

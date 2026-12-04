import {
    type FocusSessionRecord,
    notifyHostStateChanged,
    type PluginContext,
    readHostFocusSession,
    saveHostFocusSession
} from "@whatsforge/core";

export const FOCUS_SCHEDULES_STORAGE_KEY = "whatsforge.focus_schedules";
export const FOCUS_SKIPPED_STORAGE_KEY = "whatsforge.focus_skipped";
export const SCHEDULE_LEAD_MS = 15_000;
const SCHEDULE_POLL_MS = 15_000;
const NEAR_SCHEDULE_POLL_MS = 2_000;
const NEAR_SCHEDULE_WINDOW_MS = 120_000;
const ACTIVE_TICK_MS = 1_000;
const DAY_MS = 86_400_000;

export type FocusModeKind = "timer" | "pomodoro" | "schedule";
export type FocusPhase = "focus" | "short_break" | "long_break";
export type BreakPolicy = "prompt" | "auto-unlock" | "strict-break";

export interface FocusSchedule {
    id: string;
    label: string;
    enabled: boolean;
    /** 0 = Sunday .. 6 = Saturday */
    days: number[];
    /** Minutes from midnight [0..1439] */
    startMin: number;
    /** Minutes from midnight [0..1439]; <= startMin wraps overnight */
    endMin: number;
    strict: boolean;
}

export interface FocusPreLockWarning {
    scheduleId: string;
    label: string;
    startsAt: number;
    secondsRemaining: number;
    strict: boolean;
}

export interface FocusEngineSnapshot {
    session: FocusSessionRecord | null;
    sessionRunning: boolean;
    blackoutActive: boolean;
    remainingMs: number;
    totalMs: number;
    pendingScheduleWarning: FocusPreLockWarning | null;
    schedules: FocusSchedule[];
}

export interface TimerStartOptions {
    minutes: number;
    strict: boolean;
    label?: string;
}

export interface PomodoroStartOptions {
    focusMinutes: number;
    shortBreakMinutes: number;
    longBreakMinutes: number;
    totalCycles: number;
    strict: boolean;
    label?: string;
}

export interface ScheduleInput {
    label: string;
    days: number[];
    startMin: number;
    endMin: number;
    strict: boolean;
    enabled?: boolean;
}

export interface FocusEngine {
    init: () => void;
    dispose: () => void;
    subscribe: (listener: (snapshot: FocusEngineSnapshot) => void) => () => void;
    getSnapshot: () => FocusEngineSnapshot;
    isEngaged: () => boolean;
    isSilencingActive: () => boolean;
    startTimer: (opts: TimerStartOptions) => FocusSessionRecord;
    startPomodoro: (opts: PomodoroStartOptions) => FocusSessionRecord;
    stopSession: (force?: boolean) => boolean;
    unlockForBreak: () => boolean;
    relockBreak: () => boolean;
    addSchedule: (input: ScheduleInput) => FocusSchedule | null;
    updateSchedule: (id: string, patch: Partial<ScheduleInput>) => FocusSchedule | null;
    toggleSchedule: (id: string) => FocusSchedule | null;
    removeSchedule: (id: string) => boolean;
    skipScheduleToday: (scheduleId: string) => void;
    refreshSettings: () => void;
    reloadSchedules: () => void;
    tick: (now?: number) => void;
}

function readBreakPolicy(ctx: PluginContext): BreakPolicy {
    const raw = ctx.settings.breakBehavior;
    if (raw === "auto-unlock" || raw === "strict-break" || raw === "prompt") return raw;
    return "prompt";
}

function clampInt(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, Math.round(value)));
}

function sanitizeDays(days: unknown): number[] {
    if (!Array.isArray(days)) return [];
    const unique = new Set<number>();
    for (const day of days) {
        if (typeof day === "number" && Number.isInteger(day) && day >= 0 && day <= 6) {
            unique.add(day);
        }
    }
    return [...unique].sort((a, b) => a - b);
}

function isValidSchedule(value: unknown): value is FocusSchedule {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const item = value as Partial<FocusSchedule>;
    return (
        typeof item.id === "string" &&
        item.id.length > 0 &&
        typeof item.label === "string" &&
        typeof item.enabled === "boolean" &&
        Array.isArray(item.days) &&
        typeof item.startMin === "number" &&
        Number.isInteger(item.startMin) &&
        item.startMin >= 0 &&
        item.startMin < 1440 &&
        typeof item.endMin === "number" &&
        Number.isInteger(item.endMin) &&
        item.endMin >= 0 &&
        item.endMin <= 1440 &&
        item.startMin !== item.endMin &&
        typeof item.strict === "boolean"
    );
}

function loadSkippedFromStorage(nowMs: number): Set<string> {
    if (typeof localStorage === "undefined") return new Set();
    try {
        const raw = localStorage.getItem(FOCUS_SKIPPED_STORAGE_KEY);
        if (!raw) return new Set();
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return new Set();
        const cutoff = nowMs - DAY_MS * 2;
        return new Set(
            parsed.filter((key): key is string => {
                if (typeof key !== "string") return false;
                const sep = key.lastIndexOf(":");
                const ts = sep >= 0 ? Number(key.slice(sep + 1)) : NaN;
                return Number.isFinite(ts) && ts >= cutoff;
            })
        );
    } catch {
        return new Set();
    }
}

function saveSkippedToStorage(keys: ReadonlySet<string>, nowMs: number): void {
    if (typeof localStorage === "undefined") return;
    const cutoff = nowMs - DAY_MS * 2;
    const pruned = [...keys].filter(key => {
        const sep = key.lastIndexOf(":");
        const ts = sep >= 0 ? Number(key.slice(sep + 1)) : NaN;
        return Number.isFinite(ts) && ts >= cutoff;
    });
    try {
        localStorage.setItem(FOCUS_SKIPPED_STORAGE_KEY, JSON.stringify(pruned));
    } catch {
        // Ignore localStorage quota failure.
    }
}

function loadSchedulesFromStorage(): FocusSchedule[] {
    if (typeof localStorage === "undefined") return [];
    try {
        const raw = localStorage.getItem(FOCUS_SCHEDULES_STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(isValidSchedule).map(s => ({
            ...s,
            days: sanitizeDays(s.days)
        }));
    } catch {
        return [];
    }
}

function saveSchedulesToStorage(schedules: FocusSchedule[]): void {
    if (typeof localStorage !== "undefined") {
        try {
            localStorage.setItem(FOCUS_SCHEDULES_STORAGE_KEY, JSON.stringify(schedules));
        } catch {
            // Ignore localStorage quota failure.
        }
    }
    try {
        notifyHostStateChanged(true);
    } catch {
        // Ignore in minimal test environments without host bridge.
    }
}

function makeId(prefix: string): string {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

interface ScheduleOccurrence {
    schedule: FocusSchedule;
    occStart: number;
    occEnd: number;
    key: string;
}

function listCandidateOccurrences(schedules: readonly FocusSchedule[], nowMs: number): ScheduleOccurrence[] {
    const d = new Date(nowMs);
    const anchors = [-1, 0, 1].map(delta => {
        const dayDate = new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta);
        return { dayDate, dow: dayDate.getDay() };
    });

    const out: ScheduleOccurrence[] = [];
    for (const schedule of schedules) {
        if (!schedule.enabled || schedule.days.length === 0 || schedule.startMin === schedule.endMin)
            continue;
        for (const { dayDate, dow } of anchors) {
            if (!schedule.days.includes(dow)) continue;
            const y = dayDate.getFullYear();
            const m = dayDate.getMonth();
            const day = dayDate.getDate();
            const occStart = new Date(
                y,
                m,
                day,
                Math.floor(schedule.startMin / 60),
                schedule.startMin % 60,
                0,
                0
            ).getTime();
            const endOffsetDays = schedule.endMin > schedule.startMin ? 0 : 1;
            const occEnd = new Date(
                y,
                m,
                day + endOffsetDays,
                Math.floor(schedule.endMin / 60),
                schedule.endMin % 60,
                0,
                0
            ).getTime();
            out.push({
                schedule,
                occStart,
                occEnd,
                key: `${schedule.id}:${occStart}`
            });
        }
    }
    return out;
}

export function createFocusEngine(ctx: PluginContext): FocusEngine {
    let session: FocusSessionRecord | null = null;
    let schedules: FocusSchedule[] = [];
    let pendingWarning: FocusPreLockWarning | null = null;
    let pendingOccurrenceKey: string | null = null;
    const skippedOccurrences = new Set<string>();
    const listeners = new Set<(snapshot: FocusEngineSnapshot) => void>();

    let fastTimer: ReturnType<typeof setInterval> | undefined;
    let scheduleTimer: ReturnType<typeof setInterval> | undefined;
    let schedulePollMs = 0;
    let disposed = false;

    const persistSession = (next: FocusSessionRecord | null) => {
        try {
            saveHostFocusSession(next);
        } catch {
            // Ignore in minimal contexts without localStorage.
        }
    };

    const advanceSessionAt = (current: FocusSessionRecord, nowMs: number): FocusSessionRecord | null => {
        let cur: FocusSessionRecord | null = { ...current };
        const policy = readBreakPolicy(ctx);
        cur.breakPolicy = policy;

        // Guard against pathological loops if clock jumped far ahead.
        let steps = 0;
        while (cur && nowMs >= cur.endsAt && steps < 64) {
            steps++;
            const currentPhaseRecord: FocusSessionRecord = cur;
            if (currentPhaseRecord.mode === "timer" || currentPhaseRecord.mode === "schedule") {
                cur = null;
                break;
            }

            // Pomodoro state machine
            if (currentPhaseRecord.phase === "focus") {
                const isFinalCycle = currentPhaseRecord.cycleIndex >= currentPhaseRecord.totalCycles;
                const shouldLongBreak =
                    (isFinalCycle &&
                        currentPhaseRecord.totalCycles >= 2 &&
                        currentPhaseRecord.longBreakMinutes > 0) ||
                    (!isFinalCycle &&
                        currentPhaseRecord.cycleIndex % 4 === 0 &&
                        currentPhaseRecord.longBreakMinutes > 0);

                if (isFinalCycle && !shouldLongBreak) {
                    cur = null;
                    break;
                }

                const nextPhase: FocusPhase = shouldLongBreak ? "long_break" : "short_break";
                const breakMins: number =
                    nextPhase === "long_break"
                        ? currentPhaseRecord.longBreakMinutes
                        : currentPhaseRecord.shortBreakMinutes;

                if (breakMins <= 0) {
                    if (isFinalCycle) {
                        cur = null;
                        break;
                    }
                    cur = {
                        ...currentPhaseRecord,
                        phase: "focus",
                        cycleIndex: currentPhaseRecord.cycleIndex + 1,
                        startedAt: currentPhaseRecord.endsAt,
                        endsAt:
                            currentPhaseRecord.endsAt + Math.max(1, currentPhaseRecord.focusMinutes) * 60_000,
                        breakUnlocked: false,
                        breakPolicy: policy
                    };
                    continue;
                }

                cur = {
                    ...currentPhaseRecord,
                    phase: nextPhase,
                    startedAt: currentPhaseRecord.endsAt,
                    endsAt: currentPhaseRecord.endsAt + breakMins * 60_000,
                    breakUnlocked: policy === "auto-unlock",
                    breakPolicy: policy
                };
            } else {
                // Returning from short_break or long_break
                if (currentPhaseRecord.cycleIndex >= currentPhaseRecord.totalCycles) {
                    cur = null;
                    break;
                }
                cur = {
                    ...currentPhaseRecord,
                    phase: "focus",
                    cycleIndex: currentPhaseRecord.cycleIndex + 1,
                    startedAt: currentPhaseRecord.endsAt,
                    endsAt: currentPhaseRecord.endsAt + Math.max(1, currentPhaseRecord.focusMinutes) * 60_000,
                    breakUnlocked: false,
                    breakPolicy: policy
                };
            }
        }

        if (cur && nowMs >= cur.endsAt) return null;
        return cur;
    };

    const evaluateSchedules = (nowMs: number): { sessionChanged: boolean; warningChanged: boolean } => {
        if (session) {
            const hadWarning = pendingWarning !== null;
            pendingWarning = null;
            pendingOccurrenceKey = null;
            return { sessionChanged: false, warningChanged: hadWarning };
        }

        const occurrences = listCandidateOccurrences(schedules, nowMs);
        // 1. Check if any enabled schedule is actively inside its window right now.
        const activeOcc = occurrences.find(
            occ => !skippedOccurrences.has(occ.key) && nowMs >= occ.occStart && nowMs < occ.occEnd
        );
        if (activeOcc) {
            pendingWarning = null;
            pendingOccurrenceKey = null;
            session = {
                id: makeId("sched"),
                mode: "schedule",
                strict: activeOcc.schedule.strict,
                phase: "focus",
                startedAt: activeOcc.occStart,
                endsAt: activeOcc.occEnd,
                focusMinutes: Math.max(1, Math.round((activeOcc.occEnd - activeOcc.occStart) / 60_000)),
                shortBreakMinutes: 0,
                longBreakMinutes: 0,
                cycleIndex: 1,
                totalCycles: 1,
                label: activeOcc.schedule.label,
                breakUnlocked: false,
                breakPolicy: readBreakPolicy(ctx),
                scheduleId: activeOcc.schedule.id
            };
            persistSession(session);
            return { sessionChanged: true, warningChanged: true };
        }

        // 2. Otherwise check if any enabled schedule enters its 15s lead window.
        let soonest: ScheduleOccurrence | undefined;
        for (const occ of occurrences) {
            if (skippedOccurrences.has(occ.key)) continue;
            if (nowMs < occ.occStart && occ.occStart - nowMs <= SCHEDULE_LEAD_MS) {
                if (!soonest || occ.occStart < soonest.occStart) soonest = occ;
            }
        }

        if (soonest) {
            const nextWarning: FocusPreLockWarning = {
                scheduleId: soonest.schedule.id,
                label: soonest.schedule.label,
                startsAt: soonest.occStart,
                secondsRemaining: Math.max(1, Math.ceil((soonest.occStart - nowMs) / 1000)),
                strict: soonest.schedule.strict
            };
            const changed =
                pendingWarning?.scheduleId !== nextWarning.scheduleId ||
                pendingWarning?.startsAt !== nextWarning.startsAt ||
                pendingWarning?.secondsRemaining !== nextWarning.secondsRemaining;
            pendingWarning = nextWarning;
            pendingOccurrenceKey = soonest.key;
            return { sessionChanged: false, warningChanged: changed };
        }

        const hadWarning = pendingWarning !== null;
        pendingWarning = null;
        pendingOccurrenceKey = null;
        return { sessionChanged: false, warningChanged: hadWarning };
    };

    const getSnapshot = (nowMs = Date.now()): FocusEngineSnapshot => {
        const sessionRunning = session !== null && nowMs < session.endsAt;
        const blackoutActive = sessionRunning && !session!.breakUnlocked;
        const remainingMs = sessionRunning ? Math.max(0, session!.endsAt - nowMs) : 0;
        const totalMs = sessionRunning ? Math.max(1, session!.endsAt - session!.startedAt) : 0;
        return {
            session: session ? { ...session } : null,
            sessionRunning,
            blackoutActive,
            remainingMs,
            totalMs,
            pendingScheduleWarning: pendingWarning ? { ...pendingWarning } : null,
            schedules: schedules.map(s => ({ ...s, days: [...s.days] }))
        };
    };

    const notify = (nowMs = Date.now()) => {
        const snap = getSnapshot(nowMs);
        for (const listener of listeners) {
            try {
                listener(snap);
            } catch (err) {
                ctx.log.error("focus-engine subscriber error", err);
            }
        }
    };

    const clearFastTimer = () => {
        if (fastTimer !== undefined) {
            clearInterval(fastTimer);
            fastTimer = undefined;
        }
    };

    const clearScheduleTimer = () => {
        if (scheduleTimer !== undefined) {
            clearInterval(scheduleTimer);
            scheduleTimer = undefined;
            schedulePollMs = 0;
        }
    };

    const ensureTimers = (nowMs = Date.now()) => {
        if (disposed) return;
        const needsFast = session !== null || pendingWarning !== null;
        if (needsFast) {
            clearScheduleTimer();
            if (fastTimer === undefined) {
                fastTimer = setInterval(() => tick(), ACTIVE_TICK_MS);
            }
            return;
        }

        clearFastTimer();
        const hasEnabledSchedule = schedules.some(s => s.enabled);
        if (hasEnabledSchedule) {
            const nearStart = listCandidateOccurrences(schedules, nowMs).some(
                occ =>
                    !skippedOccurrences.has(occ.key) &&
                    occ.occStart > nowMs &&
                    occ.occStart - nowMs <= NEAR_SCHEDULE_WINDOW_MS
            );
            const desiredMs = nearStart ? NEAR_SCHEDULE_POLL_MS : SCHEDULE_POLL_MS;
            if (scheduleTimer === undefined || schedulePollMs !== desiredMs) {
                clearScheduleTimer();
                schedulePollMs = desiredMs;
                scheduleTimer = setInterval(() => tick(), desiredMs);
            }
        } else {
            clearScheduleTimer();
        }
    };

    const tick = (nowMs = Date.now()) => {
        if (disposed) return;
        let changed = false;

        if (session) {
            if (nowMs >= session.endsAt) {
                const next = advanceSessionAt(session, nowMs);
                session = next;
                persistSession(session);
                changed = true;
            } else {
                // Active countdown ticks every second so UI timer updates cleanly.
                changed = true;
            }
        }

        const schedRes = evaluateSchedules(nowMs);
        if (schedRes.sessionChanged || schedRes.warningChanged) changed = true;

        ensureTimers(nowMs);
        if (changed) notify(nowMs);
    };

    const init = () => {
        if (disposed) return;
        schedules = loadSchedulesFromStorage();
        const nowMs = Date.now();
        skippedOccurrences.clear();
        for (const key of loadSkippedFromStorage(nowMs)) skippedOccurrences.add(key);
        let stored: FocusSessionRecord | null = null;
        try {
            stored = readHostFocusSession();
        } catch {
            stored = null;
        }

        if (stored) {
            if (stored.endsAt > nowMs) {
                session = { ...stored, breakPolicy: readBreakPolicy(ctx) };
            } else {
                session = advanceSessionAt(stored, nowMs);
                persistSession(session);
            }
        }

        evaluateSchedules(nowMs);
        ensureTimers();
        notify(nowMs);
    };

    const dispose = () => {
        disposed = true;
        clearFastTimer();
        clearScheduleTimer();
        listeners.clear();
    };

    const startTimer = (opts: TimerStartOptions): FocusSessionRecord => {
        const nowMs = Date.now();
        const mins = clampInt(opts.minutes, 1, 480);
        pendingWarning = null;
        pendingOccurrenceKey = null;
        session = {
            id: makeId("timer"),
            mode: "timer",
            strict: Boolean(opts.strict),
            phase: "focus",
            startedAt: nowMs,
            endsAt: nowMs + mins * 60_000,
            focusMinutes: mins,
            shortBreakMinutes: 0,
            longBreakMinutes: 0,
            cycleIndex: 1,
            totalCycles: 1,
            label: (opts.label ?? "").trim().slice(0, 120),
            breakUnlocked: false,
            breakPolicy: readBreakPolicy(ctx)
        };
        persistSession(session);
        ensureTimers();
        notify(nowMs);
        return { ...session };
    };

    const startPomodoro = (opts: PomodoroStartOptions): FocusSessionRecord => {
        const nowMs = Date.now();
        const focusMinutes = clampInt(opts.focusMinutes, 1, 180);
        const shortBreakMinutes = clampInt(opts.shortBreakMinutes, 0, 60);
        const longBreakMinutes = clampInt(opts.longBreakMinutes, 0, 90);
        const totalCycles = clampInt(opts.totalCycles, 1, 12);
        pendingWarning = null;
        pendingOccurrenceKey = null;
        session = {
            id: makeId("pomo"),
            mode: "pomodoro",
            strict: Boolean(opts.strict),
            phase: "focus",
            startedAt: nowMs,
            endsAt: nowMs + focusMinutes * 60_000,
            focusMinutes,
            shortBreakMinutes,
            longBreakMinutes,
            cycleIndex: 1,
            totalCycles,
            label: (opts.label ?? "").trim().slice(0, 120),
            breakUnlocked: false,
            breakPolicy: readBreakPolicy(ctx)
        };
        persistSession(session);
        ensureTimers();
        notify(nowMs);
        return { ...session };
    };

    const stopSession = (force = false): boolean => {
        if (!session) return false;
        if (session.strict && !force) return false;
        session = null;
        persistSession(null);
        ensureTimers();
        notify(Date.now());
        return true;
    };

    const unlockForBreak = (): boolean => {
        if (session?.mode !== "pomodoro" || session.phase === "focus") return false;
        if (readBreakPolicy(ctx) === "strict-break") return false;
        session = {
            ...session,
            breakUnlocked: true,
            breakPolicy: readBreakPolicy(ctx)
        };
        persistSession(session);
        notify(Date.now());
        return true;
    };

    const relockBreak = (): boolean => {
        if (session?.mode !== "pomodoro" || session.phase === "focus") return false;
        session = {
            ...session,
            breakUnlocked: false,
            breakPolicy: readBreakPolicy(ctx)
        };
        persistSession(session);
        notify(Date.now());
        return true;
    };

    const addSchedule = (input: ScheduleInput): FocusSchedule | null => {
        const days = sanitizeDays(input.days);
        const startMin = clampInt(input.startMin, 0, 1439);
        const endMin = clampInt(input.endMin, 0, 1440);
        if (days.length === 0 || startMin === endMin) return null;

        const created: FocusSchedule = {
            id: makeId("sch"),
            label: (input.label || "Scheduled focus").trim().slice(0, 80) || "Scheduled focus",
            enabled: input.enabled ?? true,
            days,
            startMin,
            endMin,
            strict: Boolean(input.strict)
        };
        schedules = [...schedules, created];
        saveSchedulesToStorage(schedules);
        const nowMs = Date.now();
        evaluateSchedules(nowMs);
        ensureTimers();
        notify(nowMs);
        return { ...created, days: [...created.days] };
    };

    const updateSchedule = (id: string, patch: Partial<ScheduleInput>): FocusSchedule | null => {
        const idx = schedules.findIndex(s => s.id === id);
        const current = idx >= 0 ? schedules[idx] : undefined;
        if (!current) return null;
        const nextDays = patch.days !== undefined ? sanitizeDays(patch.days) : current.days;
        const nextStart = patch.startMin !== undefined ? clampInt(patch.startMin, 0, 1439) : current.startMin;
        const nextEnd = patch.endMin !== undefined ? clampInt(patch.endMin, 0, 1440) : current.endMin;
        if (nextDays.length === 0 || nextStart === nextEnd) return null;

        const updated: FocusSchedule = {
            ...current,
            label:
                patch.label !== undefined
                    ? patch.label.trim().slice(0, 80) || "Scheduled focus"
                    : current.label,
            enabled: patch.enabled ?? current.enabled,
            days: nextDays,
            startMin: nextStart,
            endMin: nextEnd,
            strict: patch.strict ?? current.strict
        };
        schedules = schedules.map(s => (s.id === id ? updated : s));
        saveSchedulesToStorage(schedules);
        const nowMs = Date.now();
        evaluateSchedules(nowMs);
        ensureTimers();
        notify(nowMs);
        return { ...updated, days: [...updated.days] };
    };

    const toggleSchedule = (id: string): FocusSchedule | null => {
        const existing = schedules.find(s => s.id === id);
        if (!existing) return null;
        return updateSchedule(id, { enabled: !existing.enabled });
    };

    const removeSchedule = (id: string): boolean => {
        const next = schedules.filter(s => s.id !== id);
        if (next.length === schedules.length) return false;
        schedules = next;
        saveSchedulesToStorage(schedules);
        const nowMs = Date.now();
        evaluateSchedules(nowMs);
        ensureTimers();
        notify(nowMs);
        return true;
    };

    const skipScheduleToday = (scheduleId: string) => {
        if (session) return; // Zero skip once locked.
        if (pendingWarning?.scheduleId === scheduleId && pendingOccurrenceKey) {
            const nowMs = Date.now();
            skippedOccurrences.add(pendingOccurrenceKey);
            saveSkippedToStorage(skippedOccurrences, nowMs);
            pendingWarning = null;
            pendingOccurrenceKey = null;
            evaluateSchedules(nowMs);
            ensureTimers(nowMs);
            notify(nowMs);
        }
    };

    const refreshSettings = () => {
        const nowMs = Date.now();
        if (session) {
            const policy = readBreakPolicy(ctx);
            const updated: FocusSessionRecord = {
                ...session,
                breakPolicy: policy
            };
            if (session.phase !== "focus") {
                if (policy === "auto-unlock") updated.breakUnlocked = true;
                else if (policy === "strict-break") updated.breakUnlocked = false;
            }
            session = updated;
            persistSession(session);
        }
        notify(nowMs);
    };

    const reloadSchedules = () => {
        if (disposed) return;
        const nowMs = Date.now();
        schedules = loadSchedulesFromStorage();
        skippedOccurrences.clear();
        for (const key of loadSkippedFromStorage(nowMs)) skippedOccurrences.add(key);
        evaluateSchedules(nowMs);
        ensureTimers(nowMs);
        notify(nowMs);
    };

    return {
        init,
        dispose,
        subscribe(listener) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        getSnapshot,
        isEngaged: () => session !== null && Date.now() < session.endsAt,
        isSilencingActive: () => session !== null && Date.now() < session.endsAt && !session.breakUnlocked,
        startTimer,
        startPomodoro,
        stopSession,
        unlockForBreak,
        relockBreak,
        addSchedule,
        updateSchedule,
        toggleSchedule,
        removeSchedule,
        skipScheduleToday,
        refreshSettings,
        reloadSchedules,
        tick
    };
}

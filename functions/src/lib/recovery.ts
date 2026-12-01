import { WEEKDAYS, Weekday, normalizeDay } from "./days";
import { addDays, daysBetween } from "./checkinFormat";
import { RoadmapPhaseForContinuation, normalizeRoadmap, phaseDates, roadmapWithPhaseAfterEvent } from "./programDecisions";
import { lastDayOf } from "./eventReconciliation";
import type { EventOutput, ProgramOutput, SessionOutput } from "./schemas";

export const RECOVERY_PHASE_NAME = "Recover & Reset";
export const RECOVERY_SUMMARY = "Easy aerobic work and mobility. No hard sessions while your body recovers.";

const MIN_DAYS = 3;
const MAX_DAYS = 21;
const DEFAULT_DAYS = 7;
const NEXT_EVENT_LEAD_UP_DAYS = 14;
const DEFAULT_SESSION_MINUTES = 45;

export interface RecoveryLengthInput {
  eventLoad?: number | null;
  ctl?: number | null;
  durationMinutes?: number | null;
  multiDay?: boolean;
  daysToNextEvent?: number | null;
}

function daysForDuration(minutes: number, multiDay: boolean): number {
  if (multiDay) return 21;
  if (minutes < 30) return 3;
  if (minutes <= 90) return 7;
  if (minutes <= 180) return 10;
  return 14;
}

function baseRecoveryDays(input: RecoveryLengthInput): number {
  const { eventLoad, ctl, durationMinutes, multiDay = false } = input;
  if (eventLoad && eventLoad > 0 && ctl && ctl > 0) return Math.round(eventLoad / ctl);
  if (multiDay || (durationMinutes && durationMinutes > 0)) return daysForDuration(durationMinutes ?? 0, multiDay);
  return DEFAULT_DAYS;
}

export function recoveryLengthDays(input: RecoveryLengthInput): number {
  const clamped = Math.min(MAX_DAYS, Math.max(MIN_DAYS, baseRecoveryDays(input)));
  if (input.daysToNextEvent == null) return clamped;
  const roomBeforeLeadUp = input.daysToNextEvent - NEXT_EVENT_LEAD_UP_DAYS - 1;
  return Math.max(0, Math.min(clamped, roomBeforeLeadUp));
}

export interface StoredActivity {
  date?: string | null;
  training_load?: number | null;
  duration_s?: number | null;
  elapsed_s?: number | null;
}

function activitySeconds(activity: StoredActivity | null): number | null {
  return activity?.elapsed_s ?? activity?.duration_s ?? null;
}

export interface RecoveryEvent {
  name: string;
  date: string;
  endDate?: string | null;
  finishTimeMinutes?: number | null;
}

export function lastEventDay(event: RecoveryEvent): string {
  return lastDayOf(event) ?? event.date;
}

export function eventActivity<T extends StoredActivity>(activities: T[], event: RecoveryEvent): T | null {
  const during = activities.filter((a) => !!a.date && a.date >= event.date && a.date <= lastEventDay(event));
  const withLoad = during.filter((a) => (a.training_load ?? 0) > 0);
  const pool = withLoad.length ? withLoad : during;
  const score = (a: T) => (withLoad.length ? a.training_load ?? 0 : activitySeconds(a) ?? 0);
  return pool.reduce<T | null>((best, a) => (!best || score(a) > score(best) ? a : best), null);
}

export function recoveryLengthInput(params: {
  event: RecoveryEvent;
  activity: StoredActivity | null;
  ctl?: number | null;
  nextEventDate?: string | null;
}): RecoveryLengthInput {
  const { event, activity, ctl, nextEventDate } = params;
  const seconds = activitySeconds(activity);
  const activityMinutes = seconds ? seconds / 60 : null;
  return {
    eventLoad: activity?.training_load ?? null,
    ctl: ctl ?? null,
    durationMinutes: event.finishTimeMinutes ?? activityMinutes,
    multiDay: lastEventDay(event) > event.date,
    daysToNextEvent: nextEventDate ? daysBetween(lastEventDay(event), nextEventDate) : null,
  };
}

export interface RecoverySchedule {
  daysPerWeek: number;
  sessionLengthMinutes?: number | null;
  fixedSessions?: Array<{ day: string; activity: string }> | null;
}

const EASY_CUE = "Zone 1–2, conversational effort. Keep it easy.";

function easySession(day: Weekday, label: string, exercises: Array<[string, string]>): SessionOutput {
  return {
    day,
    label,
    focus_note: EASY_CUE,
    exercises: exercises.map(([name, reps]) => ({
      name, sets: 1, reps, rir: "n/a", rest_seconds: 0, load_note: null, substitution_note: null,
    })),
  };
}

function templateSession(day: Weekday, index: number, minutes: number): SessionOutput {
  const mobility = Math.max(5, Math.round(minutes / 3));
  if (index % 2 === 0) {
    return easySession(day, "Easy aerobic + mobility", [
      ["Easy aerobic session", `${minutes - mobility} min`],
      ["Mobility flow", `${mobility} min`],
    ]);
  }
  return easySession(day, "Mobility + light technique", [
    ["Mobility flow", `${mobility} min`],
    ["Light technique practice", `${minutes - mobility} min`],
  ]);
}

function trainingDaysPerWeek(schedule: RecoverySchedule): number {
  return Math.min(7, Math.max(1, schedule.daysPerWeek || 1));
}

function spreadEvenly<T>(items: T[], count: number): T[] {
  if (count <= 0) return [];
  return Array.from({ length: Math.min(count, items.length) }, (_, i) => items[Math.floor((i * items.length) / count)]);
}

export function recoveryWeek(schedule: RecoverySchedule): Pick<ProgramOutput, "weeklyStructure" | "sessions"> {
  const minutes = schedule.sessionLengthMinutes && schedule.sessionLengthMinutes > 0
    ? Math.max(15, schedule.sessionLengthMinutes)
    : DEFAULT_SESSION_MINUTES;
  const fixed = (schedule.fixedSessions ?? [])
    .map((s) => ({ day: normalizeDay(s.day), activity: s.activity }))
    .filter((s): s is { day: Weekday; activity: string } => s.day != null);
  const fixedDays = new Set(fixed.map((s) => s.day));
  const easyDays = spreadEvenly(WEEKDAYS.filter((d) => !fixedDays.has(d)), trainingDaysPerWeek(schedule) - fixedDays.size);

  const sessions = WEEKDAYS.flatMap((day) => {
    const fixedHere = fixed.filter((s) => s.day === day);
    if (fixedHere.length) {
      return fixedHere.map((s) => easySession(day, `${s.activity} (easy)`, [[s.activity, `${minutes} min`]]));
    }
    const easyIndex = easyDays.indexOf(day);
    return easyIndex >= 0 ? [templateSession(day, easyIndex, minutes)] : [];
  });
  const weeklyStructure = WEEKDAYS.map((day) => {
    const session = sessions.find((s) => s.day === day);
    return session
      ? { day, focus: session.label, note: fixedDays.has(day) ? "Your regular session, kept easy this phase." : EASY_CUE }
      : { day, focus: "Rest", note: "Rest day." };
  });
  return { weeklyStructure, sessions };
}

type RecoveryPhase = ProgramOutput["roadmap"][number];

const RECOVERY_NUTRITION = "Eat to appetite and keep protein steady to support recovery.";

function recoveryPhase(lastDay: string, days: number): RecoveryPhase {
  return {
    phase: RECOVERY_PHASE_NAME,
    ...phaseDates(addDays(lastDay, 1), addDays(lastDay, days)),
    focus: RECOVERY_SUMMARY,
    lifting: "Light technique and mobility only. No heavy or hard sets.",
    running: "Easy zone 1–2 aerobic work only.",
    nutrition: RECOVERY_NUTRITION,
  };
}

export function recoveryProgram(params: {
  event: RecoveryEvent;
  days: number;
  previousRoadmap: RoadmapPhaseForContinuation[] | null | undefined;
  events: EventOutput[];
  schedule: RecoverySchedule;
}): ProgramOutput {
  const { event, days, previousRoadmap, events, schedule } = params;
  const lastDay = lastEventDay(event);
  return {
    title: `${RECOVERY_PHASE_NAME} after ${event.name}`,
    goalSummary: RECOVERY_SUMMARY,
    split: "Recovery",
    daysPerWeek: trainingDaysPerWeek(schedule),
    currentState: null,
    events,
    roadmap: roadmapWithPhaseAfterEvent(normalizeRoadmap(previousRoadmap), lastDay, recoveryPhase(lastDay, days)),
    ...recoveryWeek(schedule),
    running: null,
    progressionRules: "No progression this phase. Keep every session easy and finish feeling fresher than you started.",
    deloadGuidance: "This whole phase is a lighter phase, so no extra deload is needed.",
    warmupNotes: "Start each session with 5–10 minutes of easy movement.",
    coachNotes: null,
    sportNotes: null,
    nutritionNote: RECOVERY_NUTRITION,
  };
}

export function recoveryChangeSummary(eventName: string, days: number): string[] {
  return [`${eventName} is done. Your plan now starts ${days} days of ${RECOVERY_PHASE_NAME}: ${RECOVERY_SUMMARY}`];
}

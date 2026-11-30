// The "Recover & Reset" phase after a target event: how long it lasts and
// the easy week it trains, built in code with no AI call. Pure, no Firebase.
import { WEEKDAYS, Weekday, normalizeDay } from "./days";
import { addDays, daysBetween } from "./checkinFormat";
import { RoadmapPhaseForContinuation, normalizeRoadmap, phaseDates, roadmapWithPhaseAfterEvent } from "./programDecisions";
import type { EventOutput, ProgramOutput, SessionOutput } from "./schemas";

export const RECOVERY_PHASE_NAME = "Recover & Reset";
export const RECOVERY_SUMMARY = "Easy aerobic work and mobility. No hard sessions while your body recovers.";

const MIN_DAYS = 3;
const MAX_DAYS = 21;
const DEFAULT_DAYS = 7;
const NEXT_EVENT_LEAD_UP_DAYS = 14;
const DEFAULT_SESSION_MINUTES = 45;

export type DebriefFeeling = "fresh" | "hurts" | "dnf";
const DEBRIEF_ADJUSTMENT: Record<DebriefFeeling, number> = { fresh: -2, hurts: 3, dnf: 3 };

export interface RecoveryLengthInput {
  eventLoad?: number | null;
  ctl?: number | null;
  durationMinutes?: number | null;
  multiDay?: boolean;
  debrief?: DebriefFeeling | null;
  /** Days from the event to the next upcoming event, when there is one. */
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

/**
 * Days of recovery after an event: its training load over the athlete's CTL
 * when both are known, else by its duration, adjusted by how the athlete
 * says they feel, kept within 3-21 days, and ended before the lead-up to a
 * next event starts (0 when there's no room for any).
 */
export function recoveryLengthDays(input: RecoveryLengthInput): number {
  const adjusted = baseRecoveryDays(input) + (input.debrief ? DEBRIEF_ADJUSTMENT[input.debrief] : 0);
  const clamped = Math.min(MAX_DAYS, Math.max(MIN_DAYS, adjusted));
  if (input.daysToNextEvent == null) return clamped;
  const roomBeforeLeadUp = input.daysToNextEvent - NEXT_EVENT_LEAD_UP_DAYS - 1;
  return Math.max(0, Math.min(clamped, roomBeforeLeadUp));
}

export interface StoredActivity {
  date?: string | null;
  training_load?: number | null;
  duration_s?: number | null;
}

/** The event's own activity: the one on its date with the highest load, or the longest when loads are missing. */
export function eventActivity<T extends StoredActivity>(activities: T[], eventDate: string): T | null {
  const onDay = activities.filter((a) => a.date === eventDate);
  const byLoad = onDay.filter((a) => (a.training_load ?? 0) > 0);
  const pool = byLoad.length ? byLoad : onDay;
  const score = (a: T) => (byLoad.length ? a.training_load ?? 0 : a.duration_s ?? 0);
  return pool.reduce<T | null>((best, a) => (!best || score(a) > score(best) ? a : best), null);
}

export interface RecoveryEvent {
  name: string;
  date: string;
  endDate?: string | null;
  finishTimeMinutes?: number | null;
}

/** Everything recoveryLengthDays needs, read from the event, its activity, the latest CTL and the next event. */
export function recoveryLengthInput(params: {
  event: RecoveryEvent;
  activity: StoredActivity | null;
  ctl?: number | null;
  nextEventDate?: string | null;
  debrief?: DebriefFeeling | null;
}): RecoveryLengthInput {
  const { event, activity, ctl, nextEventDate, debrief } = params;
  const activityMinutes = activity?.duration_s ? activity.duration_s / 60 : null;
  return {
    eventLoad: activity?.training_load ?? null,
    ctl: ctl ?? null,
    durationMinutes: event.finishTimeMinutes ?? activityMinutes,
    multiDay: !!event.endDate && event.endDate > event.date,
    debrief: debrief ?? null,
    daysToNextEvent: nextEventDate ? daysBetween(event.date, nextEventDate) : null,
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

/** The recovery week: fixed sessions kept on their days and marked easy, easy sessions on spread-out days, the rest Rest. */
export function recoveryWeek(schedule: RecoverySchedule): Pick<ProgramOutput, "weeklyStructure" | "sessions"> {
  const minutes = schedule.sessionLengthMinutes && schedule.sessionLengthMinutes > 0
    ? Math.max(15, schedule.sessionLengthMinutes)
    : DEFAULT_SESSION_MINUTES;
  const fixed = (schedule.fixedSessions ?? [])
    .map((s) => ({ day: normalizeDay(s.day), activity: s.activity }))
    .filter((s): s is { day: Weekday; activity: string } => s.day != null);
  const fixedDays = new Set(fixed.map((s) => s.day));
  const trainingDays = trainingDaysPerWeek(schedule);
  const easyDays = spreadEvenly(WEEKDAYS.filter((d) => !fixedDays.has(d)), trainingDays - fixedDays.size);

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

function recoveryPhase(eventDate: string, days: number): RecoveryPhase {
  return {
    phase: RECOVERY_PHASE_NAME,
    ...phaseDates(addDays(eventDate, 1), addDays(eventDate, days)),
    focus: RECOVERY_SUMMARY,
    lifting: "Light technique and mobility only. No heavy or hard sets.",
    running: "Easy zone 1–2 aerobic work only.",
    nutrition: RECOVERY_NUTRITION,
  };
}

/** The recovery program: the previous roadmap with the recovery phase after the event, and its easy week. */
export function recoveryProgram(params: {
  event: { name: string; date: string };
  days: number;
  previousRoadmap: RoadmapPhaseForContinuation[] | null | undefined;
  events: EventOutput[];
  schedule: RecoverySchedule;
}): ProgramOutput {
  const { event, days, previousRoadmap, events, schedule } = params;
  return {
    title: `${RECOVERY_PHASE_NAME} after ${event.name}`,
    goalSummary: RECOVERY_SUMMARY,
    split: "Recovery",
    daysPerWeek: trainingDaysPerWeek(schedule),
    currentState: null,
    events,
    roadmap: roadmapWithPhaseAfterEvent(normalizeRoadmap(previousRoadmap), event.date, recoveryPhase(event.date, days)),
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

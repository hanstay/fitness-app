import { Firestore } from "firebase-admin/firestore";
import { passedEventToRecoverFrom, RoadmapPhaseForDecision } from "../lib/programDecisions";
import { DatedEvent, lastDayOf, pastEvents, upcomingEvents } from "../lib/eventReconciliation";
import { addDays, daysBetween } from "../lib/checkinFormat";
import {
  MAX_RECOVERY_DAYS, RECOVERY_PHASE_NAME, RecoveryEvent, StoredActivity, daysBeforeNextEventLeadUp, eventActivity, lastEventDay, recoveryLengthDays,
  recoveryLengthInput,
} from "../lib/recovery";
import { EasyDaysPlan, EasyWindow, StoredEasyDays, easyDaysPlan, easyWindow, sameEasyEvent } from "../lib/easyDays";
import { eventKey, firstRecovery } from "../lib/afterRace";
import { DebriefScope, RecordWrite, debriefAnswers, recoveryRecordWrite } from "./afterRaceInputs";

type PlanEvent = DatedEvent & Pick<RecoveryEvent, "finishTimeMinutes">;

export interface PlannedRecovery {
  event: RecoveryEvent;
  days: number;
}

export interface FirstRecovery extends PlannedRecovery {
  record: RecordWrite | null;
}

function nextEventDateFrom(events: PlanEvent[] | null | undefined, today: string): string | null {
  return upcomingEvents(events, today)
    .map((e) => e.date)
    .filter((d): d is string => !!d)
    .sort()[0] ?? null;
}

function windowBeforeNextEvent(window: EasyWindow, lastDay: string, nextEventDate: string | null): EasyWindow | null {
  if (!nextEventDate) return window;
  const cap = addDays(lastDay, daysBeforeNextEventLeadUp(daysBetween(lastDay, nextEventDate)));
  const end = window.end < cap ? window.end : cap;
  return end >= window.start ? { start: window.start, end } : null;
}

async function recoveryAfter(
  db: Firestore,
  uid: string,
  passed: PlanEvent,
  events: PlanEvent[] | null | undefined,
  today: string
): Promise<PlannedRecovery> {
  const event = { ...passed, date: passed.date ?? (passed.endDate as string) };
  const [activitiesSnap, summarySnap] = await Promise.all([
    db.collection(`users/${uid}/activities`)
      .where("date", ">=", event.date).where("date", "<=", lastEventDay(event))
      .get().catch(() => null),
    db.doc(`users/${uid}/state/summary`).get(),
  ]);
  const activities = activitiesSnap?.docs.map((d) => d.data() as StoredActivity) ?? [];
  const nextEventDate = nextEventDateFrom(events, today);
  const days = recoveryLengthDays(recoveryLengthInput({
    event,
    activity: eventActivity(activities, event),
    ctl: summarySnap.get("wellness")?.ctl ?? null,
    nextEventDate,
  }));
  return { event, days };
}

/**
 * The first Recover & Reset build after a target event: its base length set
 * by the event's load, then adjusted by the debrief answers in scope. Null
 * when no event needs one, or when the answers leave none of it from today on.
 */
export async function planRecovery(
  db: Firestore,
  scope: DebriefScope,
  roadmap: RoadmapPhaseForDecision[] | null | undefined,
  events: PlanEvent[] | null | undefined,
  today: string,
  programId: string
): Promise<FirstRecovery | null> {
  const passed = passedEventToRecoverFrom(roadmap, events, today);
  if (!passed) return null;
  const { event, days: baseDays } = await recoveryAfter(db, scope.uid, passed, events, today);
  if (baseDays <= 0) return null;
  const key = eventKey(passed);
  const lastDay = lastEventDay(event);
  const answers = await debriefAnswers(db, scope, key);
  const recovery = firstRecovery({ lastDay, baseDays, answers: answers ?? [], today, events: events ?? [], programId });
  if (!recovery) return null;
  return {
    event,
    days: daysBetween(lastDay, recovery.appliedEnd),
    record: answers ? recoveryRecordWrite(db, scope, { key, name: event.name, date: event.date, endDate: event.endDate ?? null }, recovery) : null,
  };
}

export function recoveryForDecision(recovery: PlannedRecovery | null): { lastEventDay: string; days: number } | null {
  return recovery && { lastEventDay: lastEventDay(recovery.event), days: recovery.days };
}

export async function planEasyDays(
  db: Firestore,
  uid: string,
  roadmap: RoadmapPhaseForDecision[] | null | undefined,
  events: PlanEvent[] | null | undefined,
  today: string,
  stored: StoredEasyDays | null | undefined
): Promise<EasyDaysPlan | null> {
  const recovering = passedEventToRecoverFrom(roadmap, events, today);
  const upcomingDays = upcomingEvents(events, today).map((e) => e.date ?? lastDayOf(e)).filter((d): d is string => !!d);
  const isTuneUp = (e: PlanEvent) => {
    const lastDay = lastDayOf(e) as string;
    return e !== recovering &&
      addDays(lastDay, MAX_RECOVERY_DAYS) >= today &&
      upcomingDays.some((d) => d > lastDay) &&
      !(roadmap ?? []).some((p) => p.phase === RECOVERY_PHASE_NAME && p.startDate === addDays(lastDay, 1));
  };
  const tuneUp = pastEvents(events, today)
    .filter(isTuneUp)
    .reduce<PlanEvent | null>((latest, e) => (!latest || (lastDayOf(e) as string) > (lastDayOf(latest) as string) ? e : latest), null);
  if (!tuneUp) return null;
  const event = { name: tuneUp.name, date: tuneUp.date ?? (tuneUp.endDate as string) };
  const window = sameEasyEvent(stored, event)
    ? windowBeforeNextEvent(stored!.window, lastDayOf(tuneUp) as string, nextEventDateFrom(events, today))
    : easyWindow(lastDayOf(tuneUp) as string, (await recoveryAfter(db, uid, tuneUp, events, today)).days);
  return easyDaysPlan(event, window, today);
}

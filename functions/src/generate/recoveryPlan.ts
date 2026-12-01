import { Firestore } from "firebase-admin/firestore";
import { passedEventToRecoverFrom, RoadmapPhaseForDecision } from "../lib/programDecisions";
import { DatedEvent, lastDayOf, pastEvents, upcomingEvents } from "../lib/eventReconciliation";
import { addDays, weekdayOf } from "../lib/checkinFormat";
import { WEEKDAYS, Weekday } from "../lib/days";
import {
  EasyWindow, MAX_RECOVERY_DAYS, RecoveryEvent, StoredActivity, easyDatesInWeek, easyWindow, eventActivity, lastEventDay, recoveryLengthDays,
  recoveryLengthInput,
} from "../lib/recovery";

type PlanEvent = DatedEvent & Pick<RecoveryEvent, "finishTimeMinutes">;

export interface PlannedRecovery {
  event: RecoveryEvent;
  days: number;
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
  const nextEventDate = upcomingEvents(events, today)
    .map((e) => e.date)
    .filter((d): d is string => !!d)
    .sort()[0] ?? null;
  const days = recoveryLengthDays(recoveryLengthInput({
    event,
    activity: eventActivity(activities, event),
    ctl: summarySnap.get("wellness")?.ctl ?? null,
    nextEventDate,
  }));
  return { event, days };
}

export async function planRecovery(
  db: Firestore,
  uid: string,
  roadmap: RoadmapPhaseForDecision[] | null | undefined,
  events: PlanEvent[] | null | undefined,
  today: string
): Promise<PlannedRecovery | null> {
  const passed = passedEventToRecoverFrom(roadmap, events, today);
  return passed ? recoveryAfter(db, uid, passed, events, today) : null;
}

export function recoveryForDecision(recovery: PlannedRecovery | null): { lastEventDay: string; days: number } | null {
  return recovery && { lastEventDay: lastEventDay(recovery.event), days: recovery.days };
}

export interface PlannedEasyDays {
  eventName: string;
  window: EasyWindow;
  dates: string[];
  weekdays: Weekday[];
}

export async function planEasyDays(
  db: Firestore,
  uid: string,
  roadmap: RoadmapPhaseForDecision[] | null | undefined,
  events: PlanEvent[] | null | undefined,
  today: string
): Promise<PlannedEasyDays | null> {
  const recovering = passedEventToRecoverFrom(roadmap, events, today);
  const tuneUp = pastEvents(events, today)
    .filter((e) => e !== recovering && addDays(lastDayOf(e) as string, MAX_RECOVERY_DAYS) >= today)
    .reduce<PlanEvent | null>((latest, e) => (!latest || (lastDayOf(e) as string) > (lastDayOf(latest) as string) ? e : latest), null);
  if (!tuneUp) return null;
  const { event, days } = await recoveryAfter(db, uid, tuneUp, events, today);
  const window = easyWindow(event, days);
  const dates = window ? easyDatesInWeek(window, today) : [];
  if (!window || !dates.length) return null;
  const weekdays = WEEKDAYS.filter((d) => dates.some((date) => weekdayOf(date) === d));
  return { eventName: event.name, window, dates, weekdays };
}

export function sameEasyDays(stored: { weekdays?: string[] } | null | undefined, planned: PlannedEasyDays | null): boolean {
  return (stored?.weekdays ?? []).join() === (planned?.weekdays ?? []).join();
}

export function easyDaysNowOver(stored: { weekdays?: string[] } | null | undefined, planned: PlannedEasyDays | null): string[] {
  return (stored?.weekdays ?? []).filter((d) => !planned?.weekdays.some((w) => w === d));
}

import { Firestore } from "firebase-admin/firestore";
import { passedEventToRecoverFrom, RoadmapPhaseForDecision } from "../lib/programDecisions";
import { DatedEvent, lastDayOf, pastEvents, upcomingEvents } from "../lib/eventReconciliation";
import { addDays } from "../lib/checkinFormat";
import {
  MAX_RECOVERY_DAYS, RECOVERY_PHASE_NAME, RecoveryEvent, StoredActivity, eventActivity, lastEventDay, recoveryLengthDays,
  recoveryLengthInput,
} from "../lib/recovery";
import { EasyDaysPlan, StoredEasyDays, easyDaysPlan, easyWindow, sameEasyEvent } from "../lib/easyDays";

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
    ? stored!.window
    : easyWindow(lastDayOf(tuneUp) as string, (await recoveryAfter(db, uid, tuneUp, events, today)).days);
  return easyDaysPlan(event, window, today);
}

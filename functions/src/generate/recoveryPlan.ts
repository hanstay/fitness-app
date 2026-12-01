import { Firestore } from "firebase-admin/firestore";
import { passedEventToRecoverFrom, RoadmapPhaseForDecision } from "../lib/programDecisions";
import { DatedEvent, upcomingEvents } from "../lib/eventReconciliation";
import {
  RecoveryEvent, StoredActivity, eventActivity, lastEventDay, recoveryLengthDays, recoveryLengthInput,
} from "../lib/recovery";

export interface PlannedRecovery {
  event: RecoveryEvent;
  days: number;
}

export async function planRecovery(
  db: Firestore,
  uid: string,
  roadmap: RoadmapPhaseForDecision[] | null | undefined,
  events: Array<DatedEvent & Pick<RecoveryEvent, "finishTimeMinutes">> | null | undefined,
  today: string
): Promise<PlannedRecovery | null> {
  const passed = passedEventToRecoverFrom(roadmap, events, today);
  if (!passed) return null;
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

export function recoveryForDecision(recovery: PlannedRecovery | null): { lastEventDay: string; days: number } | null {
  return recovery && { lastEventDay: lastEventDay(recovery.event), days: recovery.days };
}

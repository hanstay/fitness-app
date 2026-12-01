import { DocumentData, DocumentReference, DocumentSnapshot, Firestore } from "firebase-admin/firestore";
import { CoachLimiter, RecoveryRecord, afterRaceBrief, hasDebriefAnswers, needsInjuryNote } from "../lib/afterRace";
import type { RaceDebriefAnswers } from "../lib/schemas";

const RECENT_DEBRIEFS = 10;

export const debriefRef = (db: Firestore, uid: string, key: string) => db.doc(`users/${uid}/raceDebriefs/${key}`);
export const afterRaceRef = (db: Firestore, groupId: string, key: string) => db.doc(`groups/${groupId}/afterRace/${key}`);

/** Whose debriefs a plan reads: `uid` is the athlete, or a group's leader, whose coach findings the group's plan uses. */
export interface DebriefScope {
  uid: string;
  groupId: string | null;
  memberUids: string[];
}

export const soloScope = (uid: string): DebriefScope => ({ uid, groupId: null, memberUids: [uid] });

const inScope = (scope: DebriefScope, doc: DocumentSnapshot) =>
  doc.exists && (!scope.groupId || doc.get("groupId") === scope.groupId);

/** The answers given for the event, or null when nobody in scope has a debrief for it. */
export async function debriefAnswers(db: Firestore, scope: DebriefScope, key: string): Promise<RaceDebriefAnswers[] | null> {
  const docs = (await db.getAll(...scope.memberUids.map((m) => debriefRef(db, m, key)))).filter((d) => inScope(scope, d));
  if (!docs.length) return null;
  return docs.filter((d) => hasDebriefAnswers(d.get("status"))).map((d) => d.get("answers") as RaceDebriefAnswers);
}

export interface RecordWrite {
  ref: DocumentReference;
  data: DocumentData;
}

export function recoveryRecordWrite(
  db: Firestore,
  scope: DebriefScope,
  event: { key: string; name: string; date: string; endDate: string | null },
  recovery: RecoveryRecord
): RecordWrite {
  return scope.groupId
    ? { ref: afterRaceRef(db, scope.groupId, event.key), data: { eventName: event.name, eventDate: event.date, eventEndDate: event.endDate, recovery } }
    : { ref: debriefRef(db, scope.uid, event.key), data: { recovery } };
}

export async function afterRaceBriefFor(db: Firestore, scope: DebriefScope, lastDay: string): Promise<string | null> {
  const snaps = await Promise.all(scope.memberUids.map((m) =>
    db.collection(`users/${m}/raceDebriefs`).where("eventDate", "<=", lastDay).orderBy("eventDate", "desc").limit(RECENT_DEBRIEFS).get()));
  const docs = snaps.flatMap((s) => s.docs)
    .filter((d) => inScope(scope, d) && (d.get("eventEndDate") ?? d.get("eventDate")) === lastDay);
  if (!docs.length) return null;
  const own = docs.find((d) => d.ref.parent.parent?.id === scope.uid && d.get("status") === "answered");
  return afterRaceBrief({
    eventName: (own ?? docs[0]).get("eventName"),
    coach: (own?.get("coach") as CoachLimiter | undefined) ?? null,
    injury: docs.some((d) => hasDebriefAnswers(d.get("status")) && needsInjuryNote(d.get("answers"))),
  });
}

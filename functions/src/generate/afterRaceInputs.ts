import { DocumentData, DocumentReference, DocumentSnapshot, Firestore } from "firebase-admin/firestore";
import { CoachLimiter, RecoveryRecord, afterRaceBrief, hasDebriefAnswers, needsInjuryNote } from "../lib/afterRace";
import type { RaceDebriefAnswers } from "../lib/schemas";
import { DatedEvent, lastDayOf } from "../lib/eventReconciliation";
import { eventDocId } from "../lib/eventId";
import { EVENT_ID } from "../lib/eventIdFormat";

const RECENT_DEBRIEFS = 10;

export const debriefRef = (db: Firestore, uid: string, key: string) => db.doc(`users/${uid}/raceDebriefs/${key}`);
export const afterRaceRef = (db: Firestore, groupId: string, key: string) => db.doc(`groups/${groupId}/afterRace/${key}`);

export interface DebriefScope {
  uid: string;
  groupId: string | null;
  memberUids: string[];
}

export const soloScope = (uid: string): DebriefScope => ({ uid, groupId: null, memberUids: [uid] });

const inScope = (scope: DebriefScope, doc: DocumentSnapshot) =>
  doc.exists && (!scope.groupId || doc.get("groupId") === scope.groupId);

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

export function eventIdEndingOn(events: DatedEvent[] | null | undefined, lastDay: string): string | null {
  const ending = (events ?? []).filter((e) => lastDayOf(e) === lastDay);
  return ending.length === 1 ? eventDocId(ending[0]) : null;
}

async function debriefsEndingOn(db: Firestore, scope: DebriefScope, lastDay: string): Promise<DocumentSnapshot[]> {
  const snaps = await Promise.all(scope.memberUids.map((m) =>
    db.collection(`users/${m}/raceDebriefs`).where("eventDate", "<=", lastDay).orderBy("eventDate", "desc").limit(RECENT_DEBRIEFS).get()));
  return snaps.flatMap((s) => s.docs)
    .filter((d) => inScope(scope, d) && (d.get("eventEndDate") ?? d.get("eventDate")) === lastDay);
}

async function debriefsOf(db: Firestore, scope: DebriefScope, key: string): Promise<DocumentSnapshot[]> {
  if (!scope.memberUids.length) return [];
  return (await db.getAll(...scope.memberUids.map((m) => debriefRef(db, m, key)))).filter((d) => inScope(scope, d));
}

export async function afterRaceBriefFor(db: Firestore, scope: DebriefScope, lastDay: string, eventId?: string | null): Promise<string | null> {
  const docs = eventId && EVENT_ID.test(eventId) ? await debriefsOf(db, scope, eventId) : await debriefsEndingOn(db, scope, lastDay);
  if (!docs.length) return null;
  const own = docs.find((d) => d.ref.parent.parent?.id === scope.uid && d.get("status") === "answered");
  const named = own ?? docs.find((d) => hasDebriefAnswers(d.get("status"))) ?? docs[0];
  return afterRaceBrief({
    eventName: named.get("eventName"),
    coach: (own?.get("coach") as CoachLimiter | undefined) ?? null,
    injury: docs.some((d) => hasDebriefAnswers(d.get("status")) && needsInjuryNote(d.get("answers"))),
  });
}

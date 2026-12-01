// After a target event: the how-did-it-go questions, the debrief the model
// writes from the answers and the logged data, the Recover & Reset length
// the answers set, and the next goal. Answers are kept per athlete at
// users/{uid}/raceDebriefs/{eventKey}; a group's shared choices at
// groups/{groupId}/afterRace/{eventKey}. Both are written only here. The
// pure logic is in lib/afterRace.ts and lib/raceDebriefPrompt.ts.
import { onCall, HttpsError, CallableRequest } from "firebase-functions/v2/https";
import { getFirestore, FieldValue, Firestore, DocumentData, DocumentSnapshot, Timestamp } from "firebase-admin/firestore";
import { createHash } from "node:crypto";
import type { z } from "zod";
import {
  AFTER_RACE_WINDOW_DAYS, AfterRaceEvent, adjustedRecoveryEnd, debriefNextLine, didNotRaceRecoveryEnd, eventKey, findAfterRaceEvent, groupAdjustment,
  nextEventAfter, nextGoalOpen, recoveryPhaseIndex, withRecoveryEnd, PlanSnapshot,
} from "../lib/afterRace";
import { buildRaceDebriefPrompt, RACE_DEBRIEF_TOOL, RACE_DEBRIEF_TOOL_DESCRIPTION } from "../lib/raceDebriefPrompt";
import {
  GroupEventInput, NextGoalInput, RaceDebriefAnswers, RaceDebriefOutput, afterRaceRequestSchema, nextGoalInputSchema,
  raceDebriefOutputJsonSchema, raceDebriefOutputSchema, raceDebriefRequestSchema, saveRaceDebriefInputSchema,
} from "../lib/schemas";
import { extractStructuredJson, MODEL } from "../lib/claude";
import { DatedEvent, lastDayOf } from "../lib/eventReconciliation";
import { RoadmapPhaseForDecision } from "../lib/programDecisions";
import { addDays, daysBetween } from "../lib/checkinFormat";
import { localDate, validTimeZone } from "../lib/timeZone";
import { isGenerationInFlight } from "../lib/staleGeneration";
import { storedSessionDate } from "../lib/hevyAnalyzer";
import { formatRecentLog, weeklySessionCounts } from "../lib/trainingLog";
import { groupEventsSchema } from "../generate/groupDetailsInput";
import { ActivityDoc, formatActivityLine, toStrengthSessions } from "../generate/groundingData";

const NOT_IN_PLAN = "This race isn't in your plan any more. Reload the page.";
const ANSWERS_SAVED_UPDATING = "Your plan is being updated right now. Your answers are saved. Try again once it's done to change your easy days.";
const GOAL_SAVED_UPDATING = "Your plan is being updated right now. Your goal is saved. Try again once it's done to fit your easy days around it.";
const LEADER_ONLY = "Only your group's leader can set the group's next goal.";
const DEBRIEF_UNAVAILABLE = "Your debrief couldn't be written right now. Try again in a minute.";
const LEADER_FALLBACK = "your group leader";

const HISTORY_ROWS = 20;
const LISTED_DEBRIEFS = 10;
const ANSWER_HISTORY = 5;
const PREVIOUS_DEBRIEFS = 3;
const LEAD_UP_WEEKS = 6;
const MIN_LEAD_UP_WEEKS = 2;
const DAY_MS = 86400000;

const SOURCES = { activities: "Activities", workouts: "Workouts" } as const;
const BASED_ON = {
  answers: "Your answers",
  activities: "Event-day activities",
  workouts: "Event-day workouts",
  leadUp: "Training before the event",
  wellness: "Training load",
} as const;

type Phase = RoadmapPhaseForDecision & Record<string, unknown>;
type Role = "solo" | "leader" | "member";
type Status = "answered" | "skipped" | "didNotRace";

interface Plan {
  uid: string;
  role: Role;
  groupId: string | null;
  leaderUid: string | null;
  events: DatedEvent[];
  programId: string | null;
  roadmap: Phase[];
  viewerToday: string;
  planToday: string;
}

function signedIn(request: CallableRequest): string {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign in required.");
  return request.auth.uid;
}

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, data: unknown): T {
  const parsed = schema.safeParse(data ?? {});
  if (!parsed.success) throw new HttpsError("invalid-argument", parsed.error.issues[0]?.message ?? "Check your answers.");
  return parsed.data;
}

const lastDayOfEvent = (event: AfterRaceEvent) => event.endDate ?? event.date;
const debriefRef = (db: Firestore, uid: string, key: string) => db.doc(`users/${uid}/raceDebriefs/${key}`);
const afterRaceRef = (db: Firestore, groupId: string, key: string) => db.doc(`groups/${groupId}/afterRace/${key}`);
const activeGroupProgram = (db: Firestore, groupId: string) =>
  db.collection(`groups/${groupId}/programs`).where("status", "==", "active").limit(1);
const inFlight = (summary: DocumentSnapshot) =>
  isGenerationInFlight(summary.get("programGenerationStatus"), summary.get("programGenerationStartedAt")?.toDate?.() ?? null, Date.now());
const hasAnswers = (status: unknown) => status === "answered" || status === "didNotRace";

async function loadPlan(db: Firestore, uid: string, timeZone: string | undefined): Promise<Plan> {
  const [summary, user] = await Promise.all([db.doc(`users/${uid}/state/summary`).get(), db.doc(`users/${uid}`).get()]);
  const zone = timeZone ?? validTimeZone(summary.get("timeZone"));
  const now = new Date();
  const viewerToday = localDate(now, zone);
  const groupId = summary.get("activeProgramSource") === "group" ? (summary.get("groupId") as string | undefined) : undefined;
  const group = groupId ? await db.doc(`groups/${groupId}`).get() : null;
  if (groupId && group?.exists && ((group.get("memberUids") ?? []) as string[]).includes(uid)) {
    const leaderUid = (group.get("leaderUid") as string | undefined) ?? null;
    const [programs, leaderSummary] = await Promise.all([
      activeGroupProgram(db, groupId).get(),
      leaderUid ? db.doc(`users/${leaderUid}/state/summary`).get() : null,
    ]);
    const program = programs.docs[0] ?? null;
    return {
      uid, role: leaderUid === uid ? "leader" : "member", groupId, leaderUid,
      events: group.get("events") ?? [],
      programId: program?.id ?? null,
      roadmap: program?.get("roadmap") ?? [],
      viewerToday,
      planToday: localDate(now, validTimeZone(leaderSummary?.get("timeZone")) ?? zone),
    };
  }
  const programId = summary.get("currentProgramId") as string | undefined;
  const program = programId ? await db.doc(`users/${uid}/programs/${programId}`).get() : null;
  const active = program?.exists && program.get("status") === "active" ? program : null;
  return {
    uid, role: "solo", groupId: null, leaderUid: null,
    events: user.get("athlete")?.events ?? [],
    programId: active?.id ?? null,
    roadmap: active?.get("roadmap") ?? [],
    viewerToday,
    planToday: viewerToday,
  };
}

async function recentPlans(db: Firestore, plan: Plan): Promise<PlanSnapshot[]> {
  const rows = await db.collection(`users/${plan.uid}/planHistory`).orderBy("createdAt", "desc").limit(HISTORY_ROWS).get();
  const since = Date.now() - AFTER_RACE_WINDOW_DAYS * DAY_MS;
  const paths = new Set<string>();
  for (const row of rows.docs) {
    const programId = row.get("programId");
    if (typeof programId !== "string" || programId === plan.programId || (row.get("createdAt")?.toMillis?.() ?? 0) < since) continue;
    if (row.get("source") === "group") {
      if (plan.groupId) paths.add(`groups/${plan.groupId}/programs/${programId}`);
    } else {
      paths.add(`users/${plan.uid}/programs/${programId}`);
    }
  }
  if (!paths.size) return [];
  const programs = await db.getAll(...[...paths].map((p) => db.doc(p)));
  return programs.filter((p) => p.exists).map((p) => ({ roadmap: p.get("roadmap") ?? [], events: p.get("events") ?? [] }));
}

async function listedDebriefs(db: Firestore, uid: string): Promise<DocumentData[]> {
  const snap = await db.collection(`users/${uid}/raceDebriefs`).orderBy("eventDate", "desc").limit(LISTED_DEBRIEFS).get();
  return snap.docs.map((d) => d.data());
}

const debriefEvent = (d: DocumentData): DatedEvent => ({ name: d.eventName, date: d.eventDate, endDate: d.eventEndDate ?? null });

async function findEvent(db: Firestore, plan: Plan, debriefs: DocumentData[]): Promise<AfterRaceEvent | null> {
  return findAfterRaceEvent({
    roadmap: plan.roadmap,
    events: plan.events,
    today: plan.viewerToday,
    history: await recentPlans(db, plan),
    debriefed: debriefs.map(debriefEvent),
  });
}

/** The event `key` names: the one the athlete is coming back from, or one they have a debrief for. */
async function resolveEvent(db: Firestore, plan: Plan, key: string): Promise<AfterRaceEvent> {
  const [found, stored] = await Promise.all([
    findEvent(db, plan, await listedDebriefs(db, plan.uid)),
    debriefRef(db, plan.uid, key).get(),
  ]);
  if (found?.key === key) return found;
  if (stored.exists) return { key, name: stored.get("eventName"), date: stored.get("eventDate"), endDate: stored.get("eventEndDate") ?? null };
  throw new HttpsError("failed-precondition", NOT_IN_PLAN);
}

function eventFields(plan: Plan, event: AfterRaceEvent) {
  return {
    eventKey: event.key, eventName: event.name, eventDate: event.date, eventEndDate: event.endDate,
    source: plan.role === "solo" ? "personal" : "group", groupId: plan.groupId,
  };
}

const NEW_DEBRIEF = {
  status: null, version: 0, answers: null, answersHash: null, answerHistory: [], debrief: null, previousDebriefs: [],
  coach: null, recovery: null, nextGoal: null,
};

function answersHash(a: RaceDebriefAnswers): string {
  const canonical = [a.outcome, a.finishTimeMinutes, a.heldBack, a.body, a.next];
  return createHash("sha1").update(JSON.stringify(canonical)).digest("hex");
}

async function saveAnswers(db: Firestore, plan: Plan, event: AfterRaceEvent, answers: RaceDebriefAnswers | null) {
  const ref = debriefRef(db, plan.uid, event.key);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const prev = snap.exists ? snap.data()! : null;
    const common = {
      ...(prev ? {} : NEW_DEBRIEF), ...eventFields(plan, event),
      version: (prev?.version ?? 0) + 1, updatedAt: FieldValue.serverTimestamp(),
    };
    if (!answers) {
      tx.set(ref, { ...common, status: "skipped" }, { merge: true });
      return { status: "skipped" as Status, needsDebrief: false };
    }
    const hash = answersHash(answers);
    const status: Status = answers.outcome === "didNotRace" ? "didNotRace" : "answered";
    const history = (prev?.answerHistory ?? []) as unknown[];
    const changed = prev?.answers && prev.answersHash !== hash;
    tx.set(ref, {
      ...common, status, answers, answersHash: hash, answeredAt: FieldValue.serverTimestamp(),
      answerHistory: changed ? [...history, { answers: prev.answers, at: prev.answeredAt ?? Timestamp.now() }].slice(-ANSWER_HISTORY) : history,
    }, { merge: true });
    return { status, needsDebrief: status === "answered" && prev?.debrief?.answersHash !== hash };
  });
}

interface RecoveryRecord {
  baseDays: number;
  baseEnd: string;
  adjustDays: number;
  appliedEnd: string;
  programId: string;
}

function plannedRecovery(params: {
  lastDay: string;
  phaseEnd: string;
  stored: Partial<RecoveryRecord> | null | undefined;
  answers: RaceDebriefAnswers[];
  today: string;
  events: DatedEvent[];
  programId: string;
}): RecoveryRecord {
  const { lastDay, phaseEnd, stored, answers, events, programId } = params;
  const firstDay = addDays(lastDay, 1);
  const today = params.today < firstDay ? firstDay : params.today;
  const baseDays = stored?.baseDays ?? daysBetween(lastDay, phaseEnd);
  const baseEnd = stored?.baseEnd ?? phaseEnd;
  if (answers.length && answers.every((a) => a.outcome === "didNotRace")) {
    const appliedEnd = didNotRaceRecoveryEnd({ today, body: answers.some((a) => a.body === "hurts") ? "hurts" : "fresh" });
    return { baseDays, baseEnd, adjustDays: daysBetween(lastDay, appliedEnd) - baseDays, appliedEnd, programId };
  }
  const next = nextEventAfter(events, lastDay, today);
  const adjustDays = groupAdjustment(answers);
  const appliedEnd = adjustedRecoveryEnd({
    lastDay, baseDays, adjustDays, today, nextEventDate: next ? (next.date ?? lastDayOf(next)) : null,
  }) ?? today;
  return { baseDays, baseEnd, adjustDays, appliedEnd, programId };
}

/**
 * Sets the end of the Recover & Reset phase after the event from the saved
 * answers, recomputed from its first length each time. Null when the plan
 * has no such phase yet. Refused while a plan update is running, which
 * would write over it.
 */
function applyRecovery(db: Firestore, plan: Plan, event: AfterRaceEvent, events: DatedEvent[], updatingMessage: string) {
  return plan.groupId
    ? applyGroupRecovery(db, plan, plan.groupId, event, events, updatingMessage)
    : applyPersonalRecovery(db, plan, event, events, updatingMessage);
}

async function applyPersonalRecovery(db: Firestore, plan: Plan, event: AfterRaceEvent, events: DatedEvent[], updatingMessage: string) {
  if (!plan.programId) return null;
  const summaryRef = db.doc(`users/${plan.uid}/state/summary`);
  const programRef = db.doc(`users/${plan.uid}/programs/${plan.programId}`);
  const ref = debriefRef(db, plan.uid, event.key);
  const lastDay = lastDayOfEvent(event);
  return db.runTransaction(async (tx) => {
    const [summary, program, debrief] = await tx.getAll(summaryRef, programRef, ref);
    if (!program.exists || program.get("status") !== "active" || summary.get("currentProgramId") !== program.id) return null;
    const roadmap = (program.get("roadmap") ?? []) as Phase[];
    const index = recoveryPhaseIndex(roadmap, lastDay);
    if (index < 0) return null;
    if (inFlight(summary)) throw new HttpsError("failed-precondition", updatingMessage);
    const recovery = plannedRecovery({
      lastDay, phaseEnd: roadmap[index].endDate as string, stored: debrief.get("recovery"),
      answers: hasAnswers(debrief.get("status")) ? [debrief.get("answers")] : [],
      today: plan.planToday, events, programId: program.id,
    });
    tx.update(programRef, { roadmap: withRecoveryEnd(roadmap, index, recovery.appliedEnd) });
    tx.set(ref, { ...(debrief.exists ? {} : { ...NEW_DEBRIEF, ...eventFields(plan, event) }), recovery }, { merge: true });
    return recovery.appliedEnd;
  });
}

async function applyGroupRecovery(
  db: Firestore, plan: Plan, groupId: string, event: AfterRaceEvent, events: DatedEvent[], updatingMessage: string
) {
  const groupRef = db.doc(`groups/${groupId}`);
  const afterRef = afterRaceRef(db, groupId, event.key);
  const lastDay = lastDayOfEvent(event);
  return db.runTransaction(async (tx) => {
    const [group, after] = await tx.getAll(groupRef, afterRef);
    const program = (await tx.get(activeGroupProgram(db, groupId))).docs[0];
    if (!group.exists || !program) return null;
    const roadmap = (program.get("roadmap") ?? []) as Phase[];
    const index = recoveryPhaseIndex(roadmap, lastDay);
    if (index < 0) return null;
    const memberUids = (group.get("memberUids") ?? []) as string[];
    if (!memberUids.length) return null;
    const summaries = await tx.getAll(...memberUids.map((m) => db.doc(`users/${m}/state/summary`)));
    const following = summaries.filter((s) => s.get("activeProgramSource") === "group" && s.get("groupId") === groupId);
    if (following.some(inFlight)) throw new HttpsError("failed-precondition", updatingMessage);
    const debriefs = await tx.getAll(...memberUids.map((m) => debriefRef(db, m, event.key)));
    const answers = debriefs
      .filter((d) => d.get("groupId") === groupId && hasAnswers(d.get("status")))
      .map((d) => d.get("answers") as RaceDebriefAnswers);
    const recovery = plannedRecovery({
      lastDay, phaseEnd: roadmap[index].endDate as string, stored: after.get("recovery"),
      answers, today: plan.planToday, events, programId: program.id,
    });
    tx.update(program.ref, { roadmap: withRecoveryEnd(roadmap, index, recovery.appliedEnd) });
    tx.set(afterRef, { eventName: event.name, eventDate: event.date, eventEndDate: event.endDate, recovery }, { merge: true });
    return recovery.appliedEnd;
  });
}

function recoveryEndIn(roadmap: Phase[], event: AfterRaceEvent): string | null {
  const index = recoveryPhaseIndex(roadmap, lastDayOfEvent(event));
  return index < 0 ? null : (roadmap[index].endDate as string);
}

async function loggedOnEventDay(db: Firestore, uid: string, event: AfterRaceEvent): Promise<string[]> {
  const lastDay = lastDayOfEvent(event);
  const [activities, sessions] = await Promise.all([
    db.collection(`users/${uid}/activities`).where("date", ">=", event.date).where("date", "<=", lastDay).limit(1).get(),
    db.collection(`users/${uid}/strengthSessions`).where("date", ">=", addDays(event.date, -1)).where("date", "<=", addDays(lastDay, 1))
      .select("date", "start_time").get(),
  ]);
  const onEventDay = sessions.docs.some((d) => {
    const day = storedSessionDate(d.get("start_time"), d.get("date"));
    return day >= event.date && day <= lastDay;
  });
  return [...(activities.empty ? [] : [SOURCES.activities]), ...(onEventDay ? [SOURCES.workouts] : [])];
}

function weekLine(start: string, activities: ActivityDoc[], workouts: number): string {
  const km = Math.round(activities.reduce((sum, a) => sum + (a.distance_km ?? 0), 0) * 10) / 10;
  const load = Math.round(activities.reduce((sum, a) => sum + (a.training_load ?? 0), 0));
  const parts = [`${activities.length} activities`, ...(km ? [`${km} km`] : []), ...(load ? [`load ${load}`] : []), `${workouts} workouts`];
  return `- Week of ${start}: ${parts.join(", ")}`;
}

function phaseLines(roadmap: Phase[], lastDay: string): string[] {
  const phases = roadmap.filter((p) => p.startDate && (p.startDate as string) <= lastDay);
  return phases.length ? ["Plan phases:", ...phases.map((p) => `- ${p.phase ?? "Phase"}: ${p.startDate} to ${p.endDate}`)] : [];
}

interface DebriefData {
  eventDayData: string;
  leadUp: string | null;
  wellness: { asOf: string; text: string } | null;
  basedOn: string[];
}

async function gatherDebriefData(db: Firestore, plan: Plan, event: AfterRaceEvent): Promise<DebriefData> {
  const lastDay = lastDayOfEvent(event);
  const leadStart = addDays(event.date, -LEAD_UP_WEEKS * 7);
  const [summary, activitySnap, sessionSnap] = await Promise.all([
    db.doc(`users/${plan.uid}/state/summary`).get(),
    db.collection(`users/${plan.uid}/activities`).where("date", ">=", leadStart).where("date", "<=", lastDay).get(),
    db.collection(`users/${plan.uid}/strengthSessions`).where("date", ">=", addDays(leadStart, -1)).where("date", "<=", addDays(lastDay, 1)).get(),
  ]);
  const activities = activitySnap.docs.map((d) => d.data() as ActivityDoc).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
  const sessions = toStrengthSessions(sessionSnap.docs).filter((s) => s.date >= leadStart && s.date <= lastDay);
  const during = <T extends { date?: string | null }>(items: T[], from: string, to: string) =>
    items.filter((i) => !!i.date && i.date >= from && i.date <= to);

  const dayActivities = during(activities, event.date, lastDay);
  const daySessions = during(sessions, event.date, lastDay);
  const dayLines = [
    ...dayActivities.map(formatActivityLine),
    ...(daySessions.length ? [formatRecentLog(daySessions, lastDay, daysBetween(event.date, lastDay))] : []),
  ];

  const before = addDays(event.date, -1);
  const workoutCounts = weeklySessionCounts(during(sessions, leadStart, before), before, LEAD_UP_WEEKS).reverse();
  const weeks = Array.from({ length: LEAD_UP_WEEKS }, (_, w) => {
    const start = addDays(leadStart, w * 7);
    return { start, activities: during(activities, start, addDays(start, 6)), workouts: workoutCounts[w] ?? 0 };
  });
  const weeksWithData = weeks.filter((w) => w.activities.length || w.workouts).length;
  const leadUp = weeksWithData >= MIN_LEAD_UP_WEEKS
    ? [...weeks.map((w) => weekLine(w.start, w.activities, w.workouts)), ...phaseLines(plan.roadmap, lastDay)].join("\n")
    : null;

  const w = summary.get("wellness") as { ctl?: number; atl?: number; tsb?: number; asOf?: string } | undefined;
  const wellness = w?.asOf && w.ctl != null
    ? { asOf: w.asOf, text: `Fitness (CTL) ${w.ctl}, fatigue (ATL) ${w.atl ?? "n/a"}, form (TSB) ${w.tsb ?? "n/a"}` }
    : null;

  return {
    eventDayData: dayLines.length ? dayLines.join("\n") : "Nothing logged on the event day.",
    leadUp,
    wellness,
    basedOn: [
      BASED_ON.answers,
      ...(dayActivities.length ? [BASED_ON.activities] : []),
      ...(daySessions.length ? [BASED_ON.workouts] : []),
      ...(leadUp ? [BASED_ON.leadUp] : []),
      ...(wellness ? [BASED_ON.wellness] : []),
    ],
  };
}

function nextLineFor(plan: Plan, event: AfterRaceEvent, answers: RaceDebriefAnswers | null): string | null {
  if (!answers) return null;
  return debriefNextLine({
    next: answers.next,
    recoveryEnd: recoveryEndIn(plan.roadmap, event),
    nextEvent: nextEventAfter(plan.events, lastDayOfEvent(event), plan.viewerToday),
  });
}

const sectionsOf = (d: DocumentData) => ({ result: d.result, wentWell: d.wentWell, limitedYou: d.limitedYou, leadUp: d.leadUp ?? null });

async function nextGoalView(db: Firestore, plan: Plan, event: AfterRaceEvent | null, own: DocumentData | null) {
  if (!event) return { show: false, waiting: false };
  if (plan.role === "solo") {
    const open = nextGoalOpen({ event, events: plan.events, today: plan.viewerToday, nextGoal: own?.nextGoal });
    return { show: open && !!own?.status, waiting: false };
  }
  const after = await afterRaceRef(db, plan.groupId!, event.key).get();
  const open = nextGoalOpen({ event, events: plan.events, today: plan.viewerToday, nextGoal: after.get("nextGoal") });
  if (plan.role === "member") {
    const myPick = hasAnswers(own?.status) ? own!.answers.next : null;
    return { show: false, waiting: open, myPick };
  }
  const group = await db.doc(`groups/${plan.groupId}`).get();
  const memberUids = (group.get("memberUids") ?? []) as string[];
  const docs = memberUids.length ? await db.getAll(...memberUids.map((m) => debriefRef(db, m, event.key))) : [];
  const picks = { anotherEvent: 0, keepFit: 0, takeBreak: 0, noAnswer: 0 };
  for (const d of docs) {
    const next: unknown = hasAnswers(d.get("status")) ? d.get("answers.next") : null;
    picks[next === "anotherEvent" || next === "keepFit" || next === "takeBreak" ? next : "noAnswer"]++;
  }
  return { show: open && !!own?.status, waiting: false, picks };
}

async function leaderName(db: Firestore, plan: Plan): Promise<string> {
  const leader = plan.leaderUid ? await db.doc(`users/${plan.leaderUid}`).get() : null;
  const name = leader?.get("displayName");
  return typeof name === "string" && name.trim() ? name.trim() : LEADER_FALLBACK;
}

/** Everything the after-race card shows. Read-only. */
export const getAfterRace = onCall(async (request) => {
  const uid = signedIn(request);
  const { timeZone } = parse(afterRaceRequestSchema, request.data);
  const db = getFirestore();
  const plan = await loadPlan(db, uid, timeZone);
  const debriefs = await listedDebriefs(db, uid);
  const event = await findEvent(db, plan, debriefs);
  const own = event ? debriefs.find((d) => d.eventKey === event.key) ?? (await debriefRef(db, uid, event.key).get()).data() ?? null : null;
  const status = (own?.status ?? null) as Status | null;
  const pending = status === "answered" && (!own?.debrief || own.debrief.answersHash !== own.answersHash);

  const [sources, nextGoal, leader] = await Promise.all([
    event && !status ? loggedOnEventDay(db, uid, event) : Promise.resolve([]),
    nextGoalView(db, plan, event, own),
    plan.role === "member" ? leaderName(db, plan) : Promise.resolve(undefined),
  ]);

  return {
    today: plan.viewerToday,
    role: plan.role,
    ...(leader ? { leaderName: leader } : {}),
    event,
    banner: event && !status ? { kind: sources.length ? "done" : "howDidItGo", sources } : null,
    debrief: event && status ? {
      status,
      answers: own!.answers ?? null,
      sections: status === "answered" && !pending ? sectionsOf(own!.debrief) : null,
      nextLine: nextLineFor(plan, event, hasAnswers(status) ? own!.answers : null),
      pending,
    } : null,
    recoveryEnd: event ? recoveryEndIn(plan.roadmap, event) : null,
    nextGoal,
    pastDebriefs: debriefs.filter((d) => d.status).map((d) => ({
      eventKey: d.eventKey, name: d.eventName, date: d.eventDate, status: d.status,
      finishTimeMinutes: d.answers?.finishTimeMinutes ?? null,
    })),
  };
});

/** Saves the answers (or a skip), then fits the recovery phase to them. */
export const saveRaceDebrief = onCall(async (request) => {
  const uid = signedIn(request);
  const input = parse(saveRaceDebriefInputSchema, request.data);
  const db = getFirestore();
  const plan = await loadPlan(db, uid, input.timeZone);
  const event = await resolveEvent(db, plan, input.eventKey);
  const saved = await saveAnswers(db, plan, event, "answers" in input ? input.answers : null);
  const recoveryEnd = saved.status === "skipped"
    ? recoveryEndIn(plan.roadmap, event)
    : await applyRecovery(db, plan, event, plan.events, ANSWERS_SAVED_UPDATING);
  return { status: saved.status, recoveryEnd, needsDebrief: saved.needsDebrief };
});

/** The model's debrief for the saved answers, written once per set of answers. */
export const generateRaceDebrief = onCall({ secrets: ["ANTHROPIC_API_KEY"], timeoutSeconds: 120 }, async (request) => {
  const uid = signedIn(request);
  const input = parse(raceDebriefRequestSchema, request.data);
  const db = getFirestore();
  const plan = await loadPlan(db, uid, input.timeZone);
  const event = await resolveEvent(db, plan, input.eventKey);
  const ref = debriefRef(db, uid, event.key);
  const doc = (await ref.get()).data();
  const status = doc?.status as Status | null | undefined;
  if (!doc || !status) throw new HttpsError("failed-precondition", "Answer a few questions about the race first.");
  const answers = hasAnswers(status) ? (doc.answers as RaceDebriefAnswers) : null;
  const nextLine = nextLineFor(plan, event, answers);
  if (status !== "answered" || !answers) return { status, sections: null, nextLine, basedOn: [] };
  if (doc.debrief?.answersHash === doc.answersHash) {
    return { status, sections: sectionsOf(doc.debrief), nextLine, basedOn: doc.debrief.basedOn ?? [] };
  }

  const data = await gatherDebriefData(db, plan, event);
  const prompt = buildRaceDebriefPrompt({ event, answers, eventDayData: data.eventDayData, leadUp: data.leadUp, wellness: data.wellness });
  let output: RaceDebriefOutput;
  try {
    output = await extractStructuredJson({
      ...prompt,
      toolName: RACE_DEBRIEF_TOOL,
      toolDescription: RACE_DEBRIEF_TOOL_DESCRIPTION,
      inputSchema: raceDebriefOutputJsonSchema,
      validator: raceDebriefOutputSchema,
      maxTokens: 1500,
    });
  } catch {
    throw new HttpsError("unavailable", DEBRIEF_UNAVAILABLE);
  }
  const sections = { ...sectionsOf(output), leadUp: data.leadUp ? output.leadUp : null };
  const debrief = { ...sections, basedOn: data.basedOn, answersHash: doc.answersHash, model: MODEL, createdAt: Timestamp.now() };
  await db.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    const old = current.get("debrief");
    if (old?.answersHash === doc.answersHash) return;
    const previous = (current.get("previousDebriefs") ?? []) as unknown[];
    tx.update(ref, {
      debrief,
      coach: { limiter: output.limiter.cause, evidence: output.limiter.evidence },
      previousDebriefs: old ? [...previous, old].slice(-PREVIOUS_DEBRIEFS) : previous,
    });
  });
  return { status, sections, nextLine, basedOn: data.basedOn };
});

function storedEvent(event: GroupEventInput) {
  return {
    name: event.name.trim(),
    date: event.date,
    ...(event.endDate ? { endDate: event.endDate } : {}),
    ...(event.finishTimeMinutes != null ? { finishTimeMinutes: event.finishTimeMinutes } : {}),
  };
}

function withNewEvent(events: DatedEvent[], added: DatedEvent | null, today: string): DatedEvent[] {
  if (!added) return events;
  if ((lastDayOf(added) as string) < today) throw new HttpsError("invalid-argument", "Pick a date that's still ahead.");
  if (events.some((e) => eventKey(e) === eventKey(added))) return events;
  return [...events, added];
}

/** Records the next goal, adding its event to the profile's or group's events, and returns the events after it. */
async function recordNextGoal(db: Firestore, plan: Plan, event: AfterRaceEvent, input: NextGoalInput): Promise<DatedEvent[]> {
  const added = input.choice === "event" ? storedEvent(input.event) : null;
  return db.runTransaction(async (tx) => {
    if (plan.groupId) {
      const groupRef = db.doc(`groups/${plan.groupId}`);
      const group = await tx.get(groupRef);
      if (group.get("leaderUid") !== plan.uid) throw new HttpsError("permission-denied", LEADER_ONLY);
      const before = (group.get("events") ?? []) as DatedEvent[];
      const events = withNewEvent(before, added, plan.planToday);
      if (events !== before) {
        const valid = groupEventsSchema.safeParse(events);
        if (!valid.success) throw new HttpsError("invalid-argument", valid.error.issues[0]?.message ?? "Check the event.");
        tx.update(groupRef, { events });
      }
      tx.set(afterRaceRef(db, plan.groupId, event.key), {
        eventName: event.name, eventDate: event.date, eventEndDate: event.endDate,
        nextGoal: { choice: input.choice, setBy: plan.uid, at: FieldValue.serverTimestamp() },
      }, { merge: true });
      return events;
    }
    const userRef = db.doc(`users/${plan.uid}`);
    const ref = debriefRef(db, plan.uid, event.key);
    const [user, debrief] = await tx.getAll(userRef, ref);
    const before = (user.get("athlete")?.events ?? []) as DatedEvent[];
    const events = withNewEvent(before, added, plan.planToday);
    if (events !== before) tx.set(userRef, { athlete: { events } }, { merge: true });
    tx.set(ref, {
      ...(debrief.exists ? {} : { ...NEW_DEBRIEF, ...eventFields(plan, event) }),
      nextGoal: { choice: input.choice, at: FieldValue.serverTimestamp() },
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    return events;
  });
}

/** The athlete's (or group leader's) next goal: an event to add, or none for now. */
export const setNextGoal = onCall(async (request) => {
  const uid = signedIn(request);
  const input = parse(nextGoalInputSchema, request.data);
  const db = getFirestore();
  const plan = await loadPlan(db, uid, input.timeZone);
  if (plan.role === "member") throw new HttpsError("permission-denied", LEADER_ONLY);
  const event = await resolveEvent(db, plan, input.eventKey);
  const events = await recordNextGoal(db, plan, event, input);
  const recoveryEnd = await applyRecovery(db, plan, event, events, GOAL_SAVED_UPDATING);
  return { choice: input.choice, recoveryEnd };
});

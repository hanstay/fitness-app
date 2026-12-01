import { applicationDefault, initializeApp } from "firebase-admin/app";
import { DocumentData, Firestore, getFirestore } from "firebase-admin/firestore";
import { readOnlyFirestore } from "./readOnlyFirestore";
import { localDate, validTimeZone } from "../lib/timeZone";
import { addDays } from "../lib/checkinFormat";
import {
  AthleteProfileSnapshot, RegenDecision, buildContinuationText, decideRegen, groupStructuralChange, inferBlockStart,
  passedEventToRecoverFrom, personalStructuralChange,
} from "../lib/programDecisions";
import { DatedEvent, eventDates, lastDayOf, pastEvents, reconcileEvents, upcomingEvents } from "../lib/eventReconciliation";
import {
  RecoveryEvent, RecoverySchedule, StoredActivity, Week, eventActivity, lastEventDay, recoveryChangeSummary, recoveryLengthDays,
  recoveryLengthInput, recoveryProgram,
} from "../lib/recovery";
import { EasyDaysPlan, StoredEasyDays, easyDaysWeek } from "../lib/easyDays";
import { planEasyDays, planRecovery, recoveryForDecision } from "../generate/recoveryPlan";
import { normalizeWeek } from "../lib/programMerge";
import { EventOutput, ProgramOutput, programSharedSchema } from "../lib/schemas";

const DEFAULT_PROJECT_ID = "fitness-app-47a06";
const FORBIDDEN_MODULES = ["/lib/claude.js", "/lib/intervalsClient.js", "@anthropic-ai", "secret-manager", "firebase-functions"];

type PlanEvent = DatedEvent & Pick<RecoveryEvent, "finishTimeMinutes">;

interface Args {
  uid: string;
  groupId?: string;
  today?: string;
}

interface PlanContext {
  label: string;
  dataUid: string;
  timeZone?: string;
  zoneSource: string;
  activeProgram: DocumentData | null;
  blockStartedAtMs: number | null;
  events: PlanEvent[];
  schedule: RecoverySchedule;
  structuralChange: (today: string) => boolean;
  recoveryEvents: (today: string, todayStart: Date) => EventOutput[];
  validateRecovery?: (program: ProgramOutput) => string | null;
  precondition?: string;
}

function parseArgs(argv: string[]): Args {
  const usage = "Usage: node lib/scripts/dryRunAfterRace.js <uid> [--group <groupId>] [--today YYYY-MM-DD]";
  const positional: string[] = [];
  const args: Partial<Args> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--group") args.groupId = argv[++i];
    else if (arg === "--today") args.today = argv[++i];
    else if (arg.startsWith("--")) throw new Error(`Unknown option ${arg}\n${usage}`);
    else positional.push(arg);
  }
  if (positional.length !== 1) throw new Error(usage);
  if (args.groupId === undefined && argv.includes("--group")) throw new Error(usage);
  if (args.today !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(args.today)) throw new Error(`--today must be YYYY-MM-DD\n${usage}`);
  return { ...args, uid: positional[0] };
}

function assertNoOutboundModules(): void {
  const loaded = Object.keys(require.cache).filter((path) => FORBIDDEN_MODULES.some((name) => path.includes(name)));
  if (loaded.length) throw new Error(`Dry run refused: modules that reach outside services are loaded: ${loaded.join(", ")}`);
}

function nowForLocalDate(day: string, timeZone?: string): Date {
  const noonUtc = new Date(`${day}T12:00:00Z`).getTime();
  for (const hours of [0, -12, 12, -14, 14]) {
    const candidate = new Date(noonUtc + hours * 3600000);
    if (localDate(candidate, timeZone) === day) return candidate;
  }
  throw new Error(`Couldn't pin today to ${day} in ${timeZone ?? "UTC"}`);
}

async function activeProgramOf(db: Firestore, path: string): Promise<DocumentData | null> {
  const snap = await db.collection(path).where("status", "==", "active").get();
  return snap.docs[0]?.data() ?? null;
}

async function storedZone(db: Firestore, uid: string | null | undefined): Promise<string | undefined> {
  if (!uid) return undefined;
  return validTimeZone((await db.doc(`users/${uid}/state/summary`).get()).get("timeZone"));
}

async function groupContext(db: Firestore, uid: string, groupId: string, memberZone: string | undefined): Promise<PlanContext> {
  const groupSnap = await db.doc(`groups/${groupId}`).get();
  if (!groupSnap.exists) throw new Error(`Group ${groupId} not found.`);
  const group = groupSnap.data() ?? {};
  const memberUids: string[] = group.memberUids ?? [];
  const leaderUid: string | null = group.leaderUid ?? null;
  const leaderZone = await storedZone(db, leaderUid);
  const timeZone = leaderZone ?? memberZone;
  const zoneSource = leaderZone
    ? `the group leader's stored zone (leader ${leaderUid})`
    : memberZone ? "your stored zone (the leader has none)" : "UTC (neither the leader nor you have a stored zone)";
  const memberAthletes = Object.fromEntries(await Promise.all(memberUids.map(async (muid) =>
    [muid, ((await db.doc(`users/${muid}`).get()).get("athlete") ?? {}) as AthleteProfileSnapshot & { session_length_minutes?: number | null }] as const)));
  const activeProgram = await activeProgramOf(db, `groups/${groupId}/programs`);
  const dataUid = leaderUid ?? uid;
  const events: PlanEvent[] = group.events ?? [];
  const groupDetails = { goal: group.goal ?? "", daysPerWeek: group.daysPerWeek, events, fixedSessions: group.fixedSessions ?? [] };
  return {
    label: `group plan (group ${groupId}${group.name ? `, "${group.name}"` : ""}, ${memberUids.length} members, data from ${dataUid === leaderUid ? "the leader" : "you"} ${dataUid})`,
    dataUid,
    timeZone,
    zoneSource,
    activeProgram,
    blockStartedAtMs: activeProgram?.blockStartedAt?.toMillis?.() ?? activeProgram?.createdAt?.toMillis?.() ?? null,
    events,
    schedule: {
      daysPerWeek: group.daysPerWeek,
      sessionLengthMinutes: memberAthletes[dataUid]?.session_length_minutes,
      fixedSessions: group.fixedSessions ?? [],
    },
    structuralChange: (today) => activeProgram != null && groupStructuralChange({
      memberAthletes,
      group: groupDetails,
      activeProgram: { profileSnapshots: activeProgram.profileSnapshots, groupSnapshot: activeProgram.groupSnapshot },
      today,
    }),
    recoveryEvents: (_today, todayStart) => reconcileEvents(activeProgram?.events ?? [], events, todayStart),
    validateRecovery: (program) => {
      const parsed = programSharedSchema.safeParse(program);
      return parsed.success ? null : parsed.error.message;
    },
    precondition: memberUids.length === 0 ? "the group has no members, so the update would fail" : undefined,
  };
}

async function personalContext(db: Firestore, uid: string, athlete: DocumentData | undefined, timeZone: string | undefined): Promise<PlanContext> {
  const activeProgram = await activeProgramOf(db, `users/${uid}/programs`);
  let blockStartedAtMs: number | null = activeProgram?.blockStartedAt?.toMillis?.() ?? null;
  if (activeProgram && blockStartedAtMs == null) {
    const history = await db.collection(`users/${uid}/programs`).orderBy("createdAt", "desc").limit(30).get();
    blockStartedAtMs = inferBlockStart(history.docs.map((d) => ({
      createdAtMs: d.data().createdAt?.toMillis?.() ?? null,
      roadmap: d.data().roadmap,
      blockStartedAtMs: d.data().blockStartedAt?.toMillis?.() ?? null,
    })));
  }
  return {
    label: "personal plan",
    dataUid: uid,
    timeZone,
    zoneSource: timeZone ? "your stored zone" : "UTC (no stored zone)",
    activeProgram,
    blockStartedAtMs,
    events: athlete?.events ?? [],
    schedule: {
      daysPerWeek: athlete?.training_days_per_week,
      sessionLengthMinutes: athlete?.session_length_minutes,
      fixedSessions: athlete?.fixed_sessions,
    },
    structuralChange: (today) => activeProgram != null && personalStructuralChange(athlete as AthleteProfileSnapshot, activeProgram, today),
    recoveryEvents: (today, todayStart) => reconcileEvents(activeProgram?.events ?? [], upcomingEvents(athlete?.events, today), todayStart),
    precondition: !athlete?.training_days_per_week || !athlete?.session_length_minutes
      ? "the profile has no days/week or session length, so the update would stop with \"Complete your training profile first\""
      : undefined,
  };
}

const out: string[] = [];
const line = (text = "") => out.push(text);
const heading = (text: string) => { line(); line(`== ${text} ==`); };
const show = (value: unknown) => (value == null || value === "" ? "-" : String(value));
const minutes = (seconds: number | null | undefined) => (seconds ? `${seconds} s (${(seconds / 60).toFixed(1)} min)` : "-");

function printWeek(week: Week, onlyDays?: string[]): void {
  for (const entry of week.weeklyStructure) {
    if (onlyDays && !onlyDays.includes(entry.day)) continue;
    const sessions = week.sessions.filter((s) => s.day === entry.day);
    if (!sessions.length) {
      line(`  ${entry.day.padEnd(9)} ${entry.focus}`);
      continue;
    }
    for (const s of sessions) {
      line(`  ${s.day.padEnd(9)} ${s.label}: ${s.exercises.map((e) => `${e.name} ${e.reps}`).join(" + ")}`);
    }
  }
}

function printRoadmap(roadmap: Array<{ phase: string; startDate?: string | null; endDate?: string | null }>, marker?: number | null): void {
  if (!roadmap.length) line("  (no phases)");
  roadmap.forEach((p, i) => {
    line(`  ${i}. ${p.phase}  ${show(p.startDate)} → ${show(p.endDate)}${i === marker ? "   <- current" : ""}`);
  });
}

async function printActivitiesAroundPastEvents(db: Firestore, ctx: PlanContext, today: string): Promise<void> {
  heading(`Stored activities around passed events (users/${ctx.dataUid}/activities)`);
  const past = pastEvents(ctx.events, today);
  if (!past.length) line("  no passed events");
  for (const event of past) {
    const first = event.date ?? (event.endDate as string);
    const last = lastDayOf(event) as string;
    const snap = await db.collection(`users/${ctx.dataUid}/activities`)
      .where("date", ">=", addDays(first, -1)).where("date", "<=", addDays(last, 1)).get();
    line(`  ${event.name} (${eventDates(event)}), ${first} -1 day to ${last} +1 day: ${snap.size} activit${snap.size === 1 ? "y" : "ies"}`);
    for (const doc of snap.docs.sort((a, b) => String(a.get("date")).localeCompare(String(b.get("date"))))) {
      const a = doc.data();
      line(`    ${a.date}  ${show(a.type)} "${show(a.name)}"  load ${show(a.training_load)}  elapsed ${minutes(a.elapsed_s)}  moving ${minutes(a.duration_s)}  avg HR ${show(a.avg_hr)}  ${a.distance_km != null ? `${a.distance_km} km` : ""}`.trimEnd());
    }
  }
}

async function printRecovery(
  db: Firestore,
  ctx: PlanContext,
  decision: RegenDecision,
  today: string,
  wellnessCtl: number | null
): Promise<void> {
  const recovery = await planRecovery(db, ctx.dataUid, ctx.activeProgram?.roadmap, ctx.events, today);
  if (!recovery) return;
  const { event, days } = recovery;
  const lastDay = lastEventDay(event);
  const activitiesSnap = await db.collection(`users/${ctx.dataUid}/activities`)
    .where("date", ">=", event.date).where("date", "<=", lastDay).get();
  const activities = activitiesSnap.docs.map((d) => d.data() as StoredActivity);
  const chosen = eventActivity(activities, event);
  const nextEventDate = upcomingEvents(ctx.events, today).map((e) => e.date).filter((d): d is string => !!d).sort()[0] ?? null;
  const input = recoveryLengthInput({ event, activity: chosen, ctl: wellnessCtl, nextEventDate });
  const recomputed = recoveryLengthDays(input);

  heading("Recovery");
  line(`  Event:              ${event.name} on ${eventDates(event)}`);
  line(`  Stated finish time: ${event.finishTimeMinutes != null ? `${event.finishTimeMinutes} min` : "-"}`);
  line(`  Event activity:     ${chosen ? `${chosen.date}, load ${show(chosen.training_load)}, elapsed ${minutes(chosen.elapsed_s)}, moving ${minutes(chosen.duration_s)}` : "none stored on the event dates"}`);
  line(`  CTL:                ${show(input.ctl)}`);
  line(`  Length inputs:      load ${show(input.eventLoad)}, CTL ${show(input.ctl)}, duration ${input.durationMinutes != null ? `${input.durationMinutes.toFixed(1)} min` : "-"}, multi-day ${input.multiDay}, days to next event ${show(input.daysToNextEvent)}`);
  line(`  Rule:               ${input.eventLoad && input.ctl ? `load / CTL = ${input.eventLoad} / ${input.ctl} = ${(input.eventLoad / input.ctl).toFixed(2)}, rounded and kept within 3-21 days` : "duration bands (no load or CTL)"}${input.daysToNextEvent != null ? ", shortened to leave 14 days before the next event" : ""}`);
  line(`  Recovery days:      ${days}${recomputed !== days ? `  (WARNING: recomputed ${recomputed}, check the inputs above)` : ""}`);

  if (decision.mode !== "recover") {
    line(`  Not used: decideRegen chose "${decision.mode}" because the recovery window (to ${addDays(lastDay, days)}) has ended or a new phase was forced.`);
    return;
  }

  const todayStart = new Date(`${today}T00:00:00Z`);
  const program = recoveryProgram({
    event,
    days,
    previousRoadmap: ctx.activeProgram!.roadmap,
    events: ctx.recoveryEvents(today, todayStart),
    schedule: ctx.schedule,
  });
  const phase = program.roadmap[program.roadmap.length - 1];
  line(`  Phase:              ${phase.phase}, ${phase.startDate} → ${phase.endDate} (${phase.dates})`);
  line(`  Change summary:     ${recoveryChangeSummary(event.name, days).join(" ")}`);
  const invalid = ctx.validateRecovery?.(program);
  if (invalid) line(`  WARNING: the shared program would fail validation: ${invalid}`);

  heading("Roadmap after this update");
  printRoadmap(program.roadmap, decision.targetPhaseIndex);
  line(`  Events kept on the plan: ${program.events.length ? program.events.map((e) => `${e.name} ${show(e.date)}`).join(", ") : "none"}`);

  heading(`Code-built recovery week (${program.daysPerWeek} training days)`);
  printWeek(program);

  const dayAfter = addDays(lastDay, days + 1);
  const laterNow = nowForLocalDate(dayAfter, ctx.timeZone);
  const laterRecovery = await planRecovery(db, ctx.dataUid, program.roadmap, ctx.events, dayAfter);
  const later = decideRegen({
    hasActiveProgram: true,
    structuralChange: false,
    state: { roadmap: program.roadmap, currentPhaseIndex: decision.targetPhaseIndex, blockStartedAtMs: laterNow.getTime() },
    force: false,
    weekReadable: true,
    recovery: recoveryForDecision(laterRecovery),
    now: laterNow,
    timeZone: ctx.timeZone,
  });
  heading(`After recovery (first update on or after ${dayAfter}, assuming no profile or group edits)`);
  line(`  decideRegen: mode "${later.mode}", reason "${later.reason}"`);
  if (later.mode === "full") {
    const continuation = buildContinuationText({
      mode: "full",
      roadmap: program.roadmap,
      targetIndex: later.targetPhaseIndex ?? 0,
      reason: later.reason,
      hasUpcomingEvent: upcomingEvents(ctx.events, dayAfter).length > 0,
    });
    const upcoming = upcomingEvents(ctx.events, dayAfter);
    line(`  Upcoming events then: ${upcoming.length ? upcoming.map((e) => `${e.name} ${eventDates(e)}`).join(", ") : "none"}`);
    line(`  ${upcoming.length ? "Next block toward the remaining event (model-written)" : "4-week general-fitness block (model-written)"}:`);
    line(`  "${continuation.split("\n").pop()}"`);
  }
}

function printEasyDays(ctx: PlanContext, decision: RegenDecision, easyPlan: EasyDaysPlan | null): void {
  heading("Easy days after a tune-up race");
  const stored: StoredEasyDays | null = ctx.activeProgram?.easyDays ?? null;
  if (stored) line(`  Stored on the plan: after ${stored.eventName} (${stored.eventDate}), ${stored.window.start} → ${stored.window.end}, ${stored.weekdays.join(", ")}`);
  if (decision.mode === "recover") {
    line("  Not applied: a recovery update is built in code and doesn't add easy days.");
    return;
  }
  if (!easyPlan) {
    line(stored ? "  None apply now: this update would put the stored days back to their original sessions." : "  None apply.");
    return;
  }
  line(`  After:    ${easyPlan.eventName} (${easyPlan.eventDate})`);
  line(`  Window:   ${easyPlan.window.start} → ${easyPlan.window.end}`);
  line(`  This week: ${easyPlan.dates.join(", ")} (${easyPlan.weekdays.join(", ")})`);
  const existingWeek = ctx.activeProgram ? normalizeWeek(ctx.activeProgram) : null;
  if (!existingWeek) {
    line("  The current week can't be read by weekday, so the easy sessions can't be previewed.");
    return;
  }
  const { week } = easyDaysWeek({ ...ctx.activeProgram, ...existingWeek } as Week, stored, easyPlan, ctx.schedule);
  line(decision.mode === "incremental"
    ? "  Easy sessions in this week:"
    : `  The "${decision.mode}" update writes a new week; shown here applied to the current week:`);
  printWeek(week, easyPlan.weekdays);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  assertNoOutboundModules();
  const projectId = process.env.GCLOUD_PROJECT ?? DEFAULT_PROJECT_ID;
  initializeApp({ credential: applicationDefault(), projectId });
  const rawDb = getFirestore();
  const db = readOnlyFirestore(rawDb);

  try {
    const [userSnap, summarySnap] = await Promise.all([db.doc(`users/${args.uid}`).get(), db.doc(`users/${args.uid}/state/summary`).get()]);
    if (!userSnap.exists) throw new Error(`users/${args.uid} not found.`);
    const athlete = userSnap.get("athlete") as DocumentData | undefined;
    const summary = summarySnap.data() ?? {};
    const ownZone = validTimeZone(summary.timeZone);
    const followsGroup = summary.activeProgramSource === "group" && !!summary.groupId;
    const groupId = args.groupId ?? (followsGroup ? summary.groupId : undefined);

    const ctx = groupId ? await groupContext(db, args.uid, groupId, ownZone) : await personalContext(db, args.uid, athlete, ownZone);
    const today = args.today ?? localDate(new Date(), ctx.timeZone);
    const now = args.today ? nowForLocalDate(args.today, ctx.timeZone) : new Date();
    const wellness = (await db.doc(`users/${ctx.dataUid}/state/summary`).get()).get("wellness") ?? null;

    line("Plan update dry run (read-only: no writes, no AI calls)");
    line(`Project:   ${projectId}${process.env.FIRESTORE_EMULATOR_HOST ? ` (emulator ${process.env.FIRESTORE_EMULATOR_HOST})` : ""}`);
    line(`User:      ${args.uid}`);
    line(`Plan:      ${ctx.label}${args.groupId && !followsGroup ? " (from --group; the user's own setting is not a group plan)" : ""}`);
    line(`Today:     ${today} in ${ctx.timeZone ?? "UTC"}, from ${ctx.zoneSource}${args.today ? " (pinned with --today)" : ""}`);
    line(`Wellness:  ${wellness ? `CTL ${show(wellness.ctl)}, ATL ${show(wellness.atl)}, TSB ${show(wellness.tsb)} (as of ${show(wellness.asOf)})` : "none stored"}`);
    if (ctx.precondition) line(`WARNING:   ${ctx.precondition}`);

    heading("Events, as tagged today");
    const recoverFrom = ctx.activeProgram ? passedEventToRecoverFrom(ctx.activeProgram.roadmap, ctx.events, today) : null;
    const easyPlan = await planEasyDays(db, ctx.dataUid, ctx.activeProgram?.roadmap, ctx.events, today, ctx.activeProgram?.easyDays);
    if (!ctx.events.length) line("  none stated");
    for (const e of pastEvents(ctx.events, today)) {
      const tag = e === recoverFrom ? "  <- recovery target" : easyPlan && easyPlan.eventName === e.name ? "  <- tune-up (easy days)" : "";
      line(`  past      ${e.name} (${eventDates(e)})${e.finishTimeMinutes != null ? `, finish ${e.finishTimeMinutes} min` : ""}${tag}`);
    }
    for (const e of upcomingEvents(ctx.events, today)) line(`  upcoming  ${e.name} (${eventDates(e)})`);

    heading("Active program");
    if (!ctx.activeProgram) {
      line("  none");
    } else {
      line(`  Title: ${show(ctx.activeProgram.title)}`);
      line(`  Block started: ${ctx.blockStartedAtMs != null ? localDate(new Date(ctx.blockStartedAtMs), ctx.timeZone) : "-"}, stored phase index ${show(ctx.activeProgram.currentPhaseIndex)}`);
      printRoadmap(ctx.activeProgram.roadmap ?? [], ctx.activeProgram.currentPhaseIndex);
    }

    await printActivitiesAroundPastEvents(db, ctx, today);

    const recovery = ctx.activeProgram ? await planRecovery(db, ctx.dataUid, ctx.activeProgram.roadmap, ctx.events, today) : null;
    const structuralChange = ctx.structuralChange(today);
    const decision = decideRegen({
      hasActiveProgram: ctx.activeProgram != null,
      structuralChange,
      state: { roadmap: ctx.activeProgram?.roadmap, currentPhaseIndex: ctx.activeProgram?.currentPhaseIndex, blockStartedAtMs: ctx.blockStartedAtMs },
      force: false,
      weekReadable: ctx.activeProgram ? normalizeWeek(ctx.activeProgram) != null : false,
      recovery: recoveryForDecision(recovery),
      now,
      timeZone: ctx.timeZone,
    });
    heading("Decision");
    line(`  decideRegen: mode "${decision.mode}", reason "${decision.reason}"`);
    line(`  Phase index: from ${show(decision.fromPhaseIndex)} to ${show(decision.targetPhaseIndex)}; structural change ${structuralChange}`);
    line(`  ${decision.mode === "recover" ? "Built in code, no AI call." : "The real update would call the AI for this mode; this dry run does not."}`);

    await printRecovery(db, ctx, decision, today, wellness?.ctl ?? null);
    printEasyDays(ctx, decision, easyPlan);
    assertNoOutboundModules();
  } finally {
    await rawDb.terminate();
  }
  console.log(out.join("\n"));
}

main().catch((err) => {
  if (out.length) console.log(out.join("\n"));
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

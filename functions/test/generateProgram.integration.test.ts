// Emulator-backed: the personal (non-group) path of runGenerateProgram —
// full-vs-incremental branching and mergeIncrementalSessions — with only the
// LLM boundary mocked. See functions/test/README.md for how to run this.
import { vi, describe, it, expect, beforeEach, afterEach } from "vitest";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getTestDb, clearFirestoreEmulator } from "./helpers/emulatorFirestore";
import { defaultFixtureResponse, FIXTURES } from "./fixtures/llmFixtures";
import { runGenerateProgram } from "../src/generate/generateProgram";
import { REBUILD_CHANGE_NOTE } from "../src/lib/programDecisions";
import { weekWithoutEasyDays } from "../src/lib/easyDays";

type EasyWeek = Parameters<typeof weekWithoutEasyDays>[0];

const mockExtractStructuredJson = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/claude", () => ({
  extractStructuredJson: mockExtractStructuredJson,
  MODEL: "claude-sonnet-5-5",
}));

const db = getTestDb();

function baseAthlete(overrides: Record<string, unknown> = {}) {
  return {
    goal: "Get stronger", training_days_per_week: 4, session_length_minutes: 60,
    preferred_split: null, equipment: ["barbell"], events: [], fixed_sessions: [],
    injuries_constraints: "", current_lifts: [],
    ...overrides,
  };
}

async function seedUser(uid: string, athleteOverrides: Record<string, unknown> = {}) {
  await db.doc(`users/${uid}`).set({ uid, athlete: baseAthlete(athleteOverrides) });
  await db.doc(`users/${uid}/state/summary`).set({ currentProgramId: null, activeProgramSource: "personal" });
}

function toolNamesCalled(): string[] {
  return mockExtractStructuredJson.mock.calls.map((call) => (call[0] as { toolName: string }).toolName);
}

beforeEach(async () => {
  await clearFirestoreEmulator();
  mockExtractStructuredJson.mockReset();
  mockExtractStructuredJson.mockImplementation(defaultFixtureResponse);
});

describe("personal program generation", () => {
  it("scenario 1: first-ever generation runs the full path", async () => {
    await seedUser("u1");

    const result = await runGenerateProgram("u1");

    expect(toolNamesCalled()).toEqual(expect.arrayContaining(["record_program_overview", "record_program_schedule"]));
    expect(toolNamesCalled()).not.toContain("record_program_update");

    const activeSnap = await db.collection("users/u1/programs").where("status", "==", "active").get();
    expect(activeSnap.size).toBe(1);
    expect(result.programId).toBe(activeSnap.docs[0].id);
    // When it read its data, before it was saved (the check-in measures new data from it).
    const program = activeSnap.docs[0].data();
    expect(program.inputsReadAt.toMillis()).toBeLessThanOrEqual(program.createdAt.toMillis());

    const summary = await db.doc("users/u1/state/summary").get();
    expect(summary.data()?.currentProgramId).toBe(activeSnap.docs[0].id);
  });

  it("scenario 2: routine check-in with no structural change runs only the incremental update, carrying forward untouched sessions", async () => {
    await seedUser("u2");
    const athlete = baseAthlete();
    await db.collection("users/u2/programs").add({
      status: "active",
      createdAt: FieldValue.serverTimestamp(),
      title: "Existing plan", goalSummary: "x", split: "Upper/Lower", daysPerWeek: 4,
      events: [], roadmap: [], progressionRules: "x", deloadGuidance: "x", warmupNotes: "x",
      coachNotes: null, sportNotes: null, nutritionNote: null, running: null,
      currentState: null,
      weeklyStructure: [{ day: "Monday", focus: "Upper", note: null }, { day: "Tuesday", focus: "Lower", note: null }],
      sessions: [
        { day: "Monday", label: "Upper (old)", focus_note: null, exercises: [{ name: "Old Bench", sets: 3, reps: "8", rir: "2", rest_seconds: 90, load_note: null, substitution_note: null }] },
        { day: "Tuesday", label: "Lower (old)", focus_note: null, exercises: [{ name: "Old Squat", sets: 3, reps: "8", rir: "2", rest_seconds: 90, load_note: null, substitution_note: null }] },
      ],
      profileSnapshot: athlete,
    });

    await runGenerateProgram("u2");

    expect(toolNamesCalled()).toEqual(["record_program_update"]);

    const activeSnap = await db.collection("users/u2/programs").where("status", "==", "active").get();
    expect(activeSnap.size).toBe(1);
    const sessions = activeSnap.docs[0].data().sessions as Array<{ day: string; label: string }>;
    // Monday replaced by the fixture's update, Tuesday carried forward untouched.
    expect(sessions.find((s) => s.day === "Monday")?.label).not.toBe("Upper (old)");
    expect(sessions.find((s) => s.day === "Tuesday")?.label).toBe("Lower (old)");
  });

  it("scenario 3: a structural profile change forces the full path even with an existing program", async () => {
    await seedUser("u3", { training_days_per_week: 5 }); // differs from the seeded snapshot's 4
    await db.collection("users/u3/programs").add({
      status: "active",
      createdAt: FieldValue.serverTimestamp(),
      title: "Existing plan", goalSummary: "x", split: "Upper/Lower", daysPerWeek: 4,
      events: [], roadmap: [], progressionRules: "x", deloadGuidance: "x", warmupNotes: "x",
      coachNotes: null, sportNotes: null, nutritionNote: null, running: null,
      currentState: null, weeklyStructure: [], sessions: [],
      profileSnapshot: baseAthlete({ training_days_per_week: 4 }),
    });

    await runGenerateProgram("u3");

    expect(toolNamesCalled()).toEqual(expect.arrayContaining(["record_program_overview", "record_program_schedule"]));
  });

  it("keeps only the athlete's stated events, on their stated dates, with the coach's goal text", async () => {
    await seedUser("u4", { events: [{ name: "Spring 10k", date: "2027-04-03" }] });
    const overview = FIXTURES.record_program_overview as { events: Array<Record<string, unknown>> };
    const extra = { name: "Autumn half", date: "2027-09-01", weeksOut: "~40 weeks", goal: "Run a steady half." };
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) =>
      params.toolName === "record_program_overview" ? { ...overview, events: [...overview.events, extra] } : defaultFixtureResponse(params));

    await runGenerateProgram("u4");

    const p = (await db.collection("users/u4/programs").where("status", "==", "active").get()).docs[0].data();
    expect(p.events).toEqual([
      { name: "Spring 10k", date: "2027-04-03", weeksOut: expect.any(String), goal: "Finish comfortably under 55 minutes." },
    ]);
  });
});

describe("phase transitions", () => {
  const DAY = 86400000;
  const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
  const phase = (name: string, start: number | null, end: number | null) => ({
    phase: name, dates: name, startDate: start == null ? null : iso(start), endDate: end == null ? null : iso(end),
    focus: `${name} focus`, lifting: `${name} lifting`, running: null, nutrition: null,
  });
  // Today falls in Base; Build starts in 5 days; Peak after that.
  const datedRoadmap = [phase("Base", -30, 4), phase("Build", 5, 40), phase("Peak", 41, 60)];

  async function seedProgram(uid: string, fields: Record<string, unknown>) {
    return db.collection(`users/${uid}/programs`).add({
      status: "active",
      createdAt: FieldValue.serverTimestamp(),
      title: "Existing plan", goalSummary: "x", split: "Upper/Lower", daysPerWeek: 4,
      events: [], progressionRules: "x", deloadGuidance: "x", warmupNotes: "x",
      coachNotes: null, sportNotes: null, nutritionNote: null, running: null, currentState: null,
      weeklyStructure: [{ day: "Monday", focus: "Upper", note: null }],
      sessions: [{ day: "Monday", label: "Upper", focus_note: null, exercises: [{ name: "Bench Press (Barbell)", sets: 3, reps: "8", rir: "2", rest_seconds: 90, load_note: null, substitution_note: null }] }],
      profileSnapshot: baseAthlete(),
      ...fields,
    });
  }

  async function activeProgram(uid: string) {
    const snap = await db.collection(`users/${uid}/programs`).where("status", "==", "active").get();
    expect(snap.size).toBe(1);
    return snap.docs[0].data();
  }

  it("'move to the next phase' keeps the roadmap, re-dates the switch to today, and programs the next phase", async () => {
    await seedUser("p1");
    await seedProgram("p1", { roadmap: datedRoadmap, currentPhaseIndex: 0, blockStartedAt: Timestamp.fromMillis(Date.now() - 25 * DAY) });

    const result = await runGenerateProgram("p1", { force: true });

    expect(toolNamesCalled()).toEqual(expect.arrayContaining(["record_program_overview", "record_program_schedule"]));
    const overviewCall = mockExtractStructuredJson.mock.calls.find((c) => c[0].toolName === "record_program_overview")!;
    expect(overviewCall[0].userText).toContain("MOVING TO ITS NEXT PHASE");
    expect(overviewCall[0].userText).toContain(`Phase to program now: "Build"`);

    const p = await activeProgram("p1");
    expect(p.roadmap.map((r: { phase: string }) => r.phase)).toEqual(["Base", "Build", "Peak"]); // not the fixture's roadmap
    expect(p.roadmap[0].endDate).toBe(iso(-1));
    expect(p.roadmap[1].startDate).toBe(iso(0));
    expect(p.roadmap[2]).toMatchObject({ startDate: datedRoadmap[2].startDate, endDate: datedRoadmap[2].endDate });
    expect(p.currentPhaseIndex).toBe(1);
    expect(p.blockStartedAt.toMillis()).toBeGreaterThan(Date.now() - 60000);
    expect(result.changeSummary?.[0]).toContain("Base → Build");
  });

  it("a weekly update keeps the block's start date and phase instead of resetting them", async () => {
    await seedUser("p2");
    const started = Timestamp.fromMillis(Date.now() - 20 * DAY);
    await seedProgram("p2", { roadmap: datedRoadmap, currentPhaseIndex: 0, blockStartedAt: started });

    await runGenerateProgram("p2");

    expect(toolNamesCalled()).toEqual(["record_program_update"]);
    const p = await activeProgram("p2");
    expect(p.blockStartedAt.toMillis()).toBe(started.toMillis());
    expect(p.currentPhaseIndex).toBe(0);
    expect(p.roadmap).toEqual(datedRoadmap);
  });

  it("after a passed event, builds Recover & Reset in code from the event's load and CTL", async () => {
    const race = { name: "Hyrox Singapore", date: iso(-3) };
    await seedUser("r1", { events: [race], fixed_sessions: [{ day: "Tuesday", activity: "Hyrox class" }] });
    await db.doc("users/r1/state/summary").set({ wellness: { ctl: 13, atl: 10, tsb: 2, asOf: iso(-1) } }, { merge: true });
    await db.doc("users/r1/activities/a1").set({ date: race.date, type: "Run", training_load: 90, duration_s: 5400 });
    await db.doc("users/r1/activities/a2").set({ date: race.date, type: "Walk", training_load: 5, duration_s: 900 });
    await db.doc("users/r1/feedbackNotes/n1").set({ tags: ["too_hard"], text: "Sore", status: "pending", createdAt: FieldValue.serverTimestamp() });
    const roadmap = [phase("Build", -40, -18), phase("Taper & Peak", -17, -3)];
    const inputsReadAt = Timestamp.fromMillis(Date.now() - 6 * DAY);
    await seedProgram("r1", { roadmap, currentPhaseIndex: 1, inputsReadAt, events: [{ ...race, weeksOut: "~2 weeks", goal: "Race well" }] });

    const result = await runGenerateProgram("r1");

    expect(toolNamesCalled()).toEqual([]);
    const p = await activeProgram("r1");
    expect(p.inputsReadAt.toMillis()).toBe(inputsReadAt.toMillis());
    expect(p.currentPhaseIndex).toBe(2);
    expect(p.roadmap[2]).toMatchObject({ phase: "Recover & Reset", startDate: iso(-2), endDate: iso(4) });
    expect(p.events).toEqual([]);
    expect(p.sessions.find((s: { day: string }) => s.day === "Tuesday").label).toBe("Hyrox class (easy)");
    expect(result.changeSummary?.[0]).toContain("7 days of Recover & Reset");
    expect((await db.doc("users/r1/feedbackNotes/n1").get()).get("status")).toBe("pending");

    mockExtractStructuredJson.mockClear();
    await runGenerateProgram("r1");
    expect(toolNamesCalled()).toEqual(["record_program_update"]);
  });

  async function seedPassedRace(uid: string, nextEvent?: { name: string; date: string }) {
    const race = { name: "Hyrox Singapore", date: iso(-3) };
    const events = nextEvent ? [race, nextEvent] : [race];
    await seedUser(uid, { events });
    await db.doc(`users/${uid}/state/summary`).set({ wellness: { ctl: 13, atl: 10, tsb: 2, asOf: iso(-1) } }, { merge: true });
    await db.doc(`users/${uid}/activities/a1`).set({ date: race.date, type: "Run", training_load: 90, duration_s: 5400 });
    const roadmap = [phase("Build", -40, -18), phase("Taper & Peak", -17, -3)];
    await seedProgram(uid, { roadmap, currentPhaseIndex: 1, profileSnapshot: baseAthlete({ events }) });
  }

  it("ends recovery 15 days before a next event 18 days after the race: 3 days instead of 7", async () => {
    const nextRace = { name: "Spring 10k", date: iso(15) };
    await seedPassedRace("r3", nextRace);

    const result = await runGenerateProgram("r3");

    expect(toolNamesCalled()).toEqual([]);
    const p = await activeProgram("r3");
    expect(p.roadmap[2]).toMatchObject({ phase: "Recover & Reset", startDate: iso(-2), endDate: iso(0) });
    expect(p.events.map((e: { name: string }) => e.name)).toEqual(["Spring 10k"]);
    expect(result.changeSummary?.[0]).toContain("3 days of Recover & Reset");
  });

  it("'move to the next phase' after a passed event plans the next block with the coach instead of recovering", async () => {
    await seedPassedRace("r4");

    await runGenerateProgram("r4", { force: true });

    expect(toolNamesCalled()).toEqual(expect.arrayContaining(["record_program_overview", "record_program_schedule"]));
    const p = await activeProgram("r4");
    expect(p.roadmap.map((r: { phase: string }) => r.phase)).not.toContain("Recover & Reset");
  });

  it("once recovery is over with no upcoming event, plans a general-fitness block and keeps the past event as history", async () => {
    const race = { name: "Hyrox Singapore", date: iso(-12) };
    await seedUser("r2", { events: [race], goal: "Go sub-90 at Hyrox Singapore" });
    const roadmap = [phase("Taper & Peak", -30, -12), { ...phase("Recover & Reset", -11, -1) }];
    await seedProgram("r2", { roadmap, currentPhaseIndex: 1, profileSnapshot: baseAthlete({ events: [race], goal: "Go sub-90 at Hyrox Singapore" }) });

    await runGenerateProgram("r2");

    const overview = mockExtractStructuredJson.mock.calls.find((c) => c[0].toolName === "record_program_overview")![0];
    expect(overview.userText).toContain(`Target events:\nnone listed\nPast events`);
    expect(overview.userText).toContain("The goal text mentions Hyrox Singapore, which is already done.");
    expect(overview.userText).toContain("4-week general-fitness block");
    expect((await activeProgram("r2")).events.map((e: { name: string }) => e.name)).not.toContain("Hyrox Singapore");
  });

  it("an older undated plan updated weekly still moves to its next phase after 6 weeks", async () => {
    await seedUser("p3");
    const undated = [phase("Base", null, null), phase("Build", null, null)];
    // The block's original generation 7 weeks ago, then weekly updates since — each with its own createdAt.
    await seedProgram("p3", { status: "archived", roadmap: undated, createdAt: Timestamp.fromMillis(Date.now() - 49 * DAY) });
    await seedProgram("p3", { status: "archived", roadmap: undated, createdAt: Timestamp.fromMillis(Date.now() - 9 * DAY) });
    await seedProgram("p3", { roadmap: undated, createdAt: Timestamp.fromMillis(Date.now() - 2 * DAY) });

    await runGenerateProgram("p3");

    expect(toolNamesCalled()).toEqual(expect.arrayContaining(["record_program_overview", "record_program_schedule"]));
    const p = await activeProgram("p3");
    expect(p.roadmap.map((r: { phase: string }) => r.phase)).toEqual(["Base", "Build"]);
    expect(p.currentPhaseIndex).toBe(1);
  });

  it("an older undated plan updated weekly within 6 weeks stays a weekly update (and is still valid)", async () => {
    await seedUser("p4");
    const legacy = [{ phase: "Base", dates: "Weeks 1-6", focus: "f", lifting: "l", running: null, nutrition: null }]; // no startDate/endDate keys at all
    const created = Timestamp.fromMillis(Date.now() - 10 * DAY);
    await seedProgram("p4", { roadmap: legacy, createdAt: created });

    await runGenerateProgram("p4");

    expect(toolNamesCalled()).toEqual(["record_program_update"]);
    const p = await activeProgram("p4");
    expect(p.currentPhaseIndex).toBe(0);
    expect(p.blockStartedAt.toMillis()).toBe(created.toMillis()); // recovered from history, then kept
    expect(p.roadmap[0]).toMatchObject({ phase: "Base", startDate: null, endDate: null });
  });
});

describe("older plans' day names", () => {
  const exercise = (name: string) => ({ name, sets: 3, reps: "8", rir: "2", rest_seconds: 90, load_note: null, substitution_note: null });
  const DAY = 86400000;

  async function seedProgram(uid: string, days: [string, string]) {
    await db.collection(`users/${uid}/programs`).add({
      status: "active",
      createdAt: FieldValue.serverTimestamp(),
      title: "Existing plan", goalSummary: "x", split: "Upper/Lower", daysPerWeek: 4,
      events: [], progressionRules: "x", deloadGuidance: "x", warmupNotes: "x",
      coachNotes: null, sportNotes: null, nutritionNote: null, running: null, currentState: null,
      roadmap: [{ phase: "Base", dates: "Weeks 1-6", startDate: null, endDate: null, focus: "f", lifting: "l", running: null, nutrition: null }],
      currentPhaseIndex: 0,
      blockStartedAt: Timestamp.fromMillis(Date.now() - 10 * DAY),
      weeklyStructure: [{ day: days[0], focus: "Upper", note: null }, { day: days[1], focus: "Lower", note: null }],
      sessions: [
        { day: days[0], label: "Upper (old)", focus_note: null, exercises: [exercise("Old Bench")] },
        { day: days[1], label: "Lower (old)", focus_note: null, exercises: [exercise("Old Squat")] },
      ],
      profileSnapshot: baseAthlete(),
    });
  }

  async function activeProgram(uid: string) {
    const snap = await db.collection(`users/${uid}/programs`).where("status", "==", "active").get();
    return snap.docs[0].data();
  }

  it("an abbreviated week is still a weekly update, merged by weekday", async () => {
    await seedUser("d1");
    await seedProgram("d1", ["Mon", "tue."]);

    await runGenerateProgram("d1");

    expect(toolNamesCalled()).toEqual(["record_program_update"]);
    expect(mockExtractStructuredJson.mock.calls[0][0].userText).toContain(`"day":"Tuesday","label":"Lower (old)"`);
    const sessions = (await activeProgram("d1")).sessions as Array<{ day: string; label: string }>;
    // Monday replaced by the fixture's update, Tuesday carried forward under its full name.
    expect(sessions.map((s) => [s.day, s.label])).toEqual([["Monday", "Upper"], ["Tuesday", "Lower (old)"]]);
  });

  it("a week with days that aren't weekdays is rebuilt for the same phase, keeping its roadmap and block", async () => {
    await seedUser("d2");
    await seedProgram("d2", ["Day 1", "Day 2"]);
    const before = await activeProgram("d2");

    const result = await runGenerateProgram("d2");

    expect(toolNamesCalled()).toEqual(expect.arrayContaining(["record_program_overview", "record_program_schedule"]));
    expect(toolNamesCalled()).not.toContain("record_program_update");
    const overviewCall = mockExtractStructuredJson.mock.calls.find((c) => c[0].toolName === "record_program_overview")!;
    expect(overviewCall[0].userText).toContain("REBUILDING THIS PHASE'S WEEK");

    const p = await activeProgram("d2");
    expect(p.roadmap).toEqual(before.roadmap); // not the fixture's roadmap
    expect(p.currentPhaseIndex).toBe(0);
    expect(p.blockStartedAt.toMillis()).toBe(before.blockStartedAt.toMillis());
    expect(p.sessions.map((s: { day: string }) => s.day)).toEqual(["Monday", "Tuesday", "Thursday", "Friday"]);
    expect(result.changeSummary?.[0]).toBe(REBUILD_CHANGE_NOTE);
  });
});

describe("feedback notes and exercise swaps in a weekly update", () => {
  const ex = (name: string) => ({ name, sets: 3, reps: "8", rir: "2", rest_seconds: 90, load_note: null, substitution_note: null });
  const swap = (scope: "this_week" | "rest_of_block", noteId: string | null = null) => ({
    id: "s1", day: "Tuesday", sessionIndex: 1, exerciseIndex: 0, from: ex("Old Squat"), to: ex("Box Step-Up (Dumbbell)"),
    reason: noteId ? "hurts" : "dislike", scope, noteId, createdAt: "2026-10-14T10:00:00.000Z",
  });

  async function seedSwappedProgram(uid: string, swaps: unknown[]) {
    await db.collection(`users/${uid}/programs`).add({
      status: "active",
      createdAt: FieldValue.serverTimestamp(),
      title: "Existing plan", goalSummary: "x", split: "Upper/Lower", daysPerWeek: 4,
      events: [], roadmap: [], progressionRules: "x", deloadGuidance: "x", warmupNotes: "x",
      coachNotes: null, sportNotes: null, nutritionNote: null, running: null,
      currentState: null,
      weeklyStructure: [{ day: "Monday", focus: "Upper", note: null }, { day: "Tuesday", focus: "Lower", note: null }],
      sessions: [
        { day: "Monday", label: "Upper (old)", focus_note: null, exercises: [ex("Old Bench")] },
        { day: "Tuesday", label: "Lower (old)", focus_note: null, exercises: [ex("Box Step-Up (Dumbbell)")] },
      ],
      swaps,
      profileSnapshot: baseAthlete(),
    });
  }

  const addNote = (uid: string, id: string, fields: Record<string, unknown>, ageMs: number) =>
    db.doc(`users/${uid}/feedbackNotes/${id}`).set({
      tags: ["pain"], text: "", exercise: null, day: null, duration: "week", worse: false, source: "checkin",
      createdAt: Timestamp.fromMillis(Date.now() - ageMs), ...fields,
    });

  it("gives the update every active note, answers them, moves them on, and puts back a finished swap", async () => {
    await seedUser("f1");
    await seedSwappedProgram("f1", [swap("this_week")]);
    await addNote("f1", "pend", { tags: ["question"], text: "Why only 3 sets?", status: "pending" }, 1000);
    await addNote("f1", "open", { exercise: "Old Bench", text: "Shoulder twinge", duration: "ongoing", status: "open", worse: true }, 3000);
    await addNote("f1", "res", { exercise: "Lunge", duration: "ongoing", text: "Knee", status: "resolved", announced: false }, 2000);
    await addNote("f1", "old", { text: "Handled long ago", status: "done" }, 4000);
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) => ({
      ...(await defaultFixtureResponse(params) as object),
      feedbackResponses: [
        { id: "n1", status: "changed", response: "Swapped bench for landmine press." },
        { id: "n3", status: "answered", response: "Three sets fit your 60 minutes." },
      ],
    }));

    const result = await runGenerateProgram("f1");

    const call = mockExtractStructuredJson.mock.calls[0][0] as { system: string; userText: string; inputSchema: { required: string[] } };
    expect(call.system).toContain("ATHLETE FEEDBACK");
    expect(call.inputSchema.required).toContain("feedbackResponses");
    // Oldest first: the open note, then the resolved one, then the new question.
    expect(call.userText).toContain('[n1] ONGOING (reported worse) · Pain / discomfort · about "Old Bench"');
    expect(call.userText).toContain("[n2] RESOLVED");
    expect(call.userText).toContain('[n3] NEW · Question: "Why only 3 sets?"');
    expect(call.userText).not.toContain("Handled long ago");
    // The this-week swap was put back before the update saw the week.
    const weekLine = call.userText.split("\n").find((l) => l.startsWith("sessions: "));
    expect(weekLine).toContain("Old Squat");
    expect(weekLine).not.toContain("Box Step-Up");

    const program = (await db.doc(`users/f1/programs/${result.programId}`).get()).data()!;
    expect(program.swaps).toEqual([]);
    expect(program.sessions.find((s: { day: string }) => s.day === "Tuesday").exercises[0].name).toBe("Old Squat");
    expect(program.feedbackResponses.map((r: { noteId: string; status: string }) => [r.noteId, r.status]))
      .toEqual([["open", "changed"], ["res", "no_change"], ["pend", "answered"]]);
    // The check-in history keeps the update's summary and answers.
    const history = (await db.collection("users/f1/planHistory").get()).docs.map((d) => d.data());
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ source: "personal", programId: result.programId, mode: "incremental" });
    expect(history[0].feedbackResponses.map((r: { noteId: string }) => r.noteId)).toEqual(["open", "res", "pend"]);

    const note = async (id: string) => (await db.doc(`users/f1/feedbackNotes/${id}`).get()).data()!;
    expect(await note("open")).toMatchObject({ status: "open", worse: false, handledProgramId: result.programId });
    expect(await note("res")).toMatchObject({ status: "resolved", announced: true });
    expect(await note("pend")).toMatchObject({ status: "done", response: { status: "answered", text: "Three sets fit your 60 minutes." } });
    expect((await note("old")).handledProgramId).toBeUndefined();
  });

  it("keeps a rest-of-block swap, and leaves the prompt alone when there are no notes", async () => {
    await seedUser("f2");
    await seedSwappedProgram("f2", [swap("rest_of_block")]);

    const result = await runGenerateProgram("f2");

    const call = mockExtractStructuredJson.mock.calls[0][0] as { system: string; userText: string; inputSchema: { properties: object } };
    expect(call.system).not.toContain("ATHLETE FEEDBACK");
    expect(call.inputSchema.properties).not.toHaveProperty("feedbackResponses");
    expect(call.userText).toContain('- Tuesday: "Old Squat" → "Box Step-Up (Dumbbell)" (doesn\'t like it)');
    const program = (await db.doc(`users/f2/programs/${result.programId}`).get()).data()!;
    expect(program.swaps).toHaveLength(1);
    expect(program.sessions.find((s: { day: string }) => s.day === "Tuesday").exercises[0].name).toBe("Box Step-Up (Dumbbell)");
    expect(program.feedbackResponses).toBeUndefined();
  });

  it("doesn't replace a plan that was swapped on while the update ran", async () => {
    await seedUser("f4");
    await seedSwappedProgram("f4", []);
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) => {
      const active = await db.collection("users/f4/programs").where("status", "==", "active").get();
      await active.docs[0].ref.update({ swaps: [swap("this_week")] });
      return defaultFixtureResponse(params);
    });

    await expect(runGenerateProgram("f4")).rejects.toMatchObject({ code: "aborted" });
    const active = await db.collection("users/f4/programs").where("status", "==", "active").get();
    expect(active.docs[0].data().swaps).toHaveLength(1);
  });

  it("keeps a this-week swap made for pain while that pain note is still open", async () => {
    await seedUser("f3");
    await seedSwappedProgram("f3", [swap("this_week", "p1")]);
    await addNote("f3", "p1", { exercise: "Old Squat", day: "Tuesday", duration: "ongoing", status: "open" }, 1000);

    const result = await runGenerateProgram("f3");

    const program = (await db.doc(`users/f3/programs/${result.programId}`).get()).data()!;
    expect(program.swaps).toHaveLength(1);
    expect(program.feedbackResponses).toHaveLength(1);
  });
});

describe("whose date is today", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-09-15T11:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["the request's zone over the stored one", "Pacific/Kiritimati", "Etc/GMT+12", "2026-09-16"],
    ["the stored zone without one on the request", undefined, "Etc/GMT+12", "2026-09-14"],
    ["UTC when the stored zone is invalid", undefined, "Mars/Olympus", "2026-09-15"],
    ["UTC with no zone at all", undefined, undefined, "2026-09-15"],
  ])("uses %s", async (_, requestZone, storedZone, today) => {
    await seedUser("tz");
    if (storedZone) await db.doc("users/tz/state/summary").update({ timeZone: storedZone });

    await runGenerateProgram("tz", requestZone ? { timeZone: requestZone } : undefined);

    const prompt = mockExtractStructuredJson.mock.calls.find(([p]) => p.toolName === "record_program_overview")?.[0].userText;
    expect(prompt).toContain(`Today's date: ${today}`);
  });

  it("dates the last import and sync in the athlete's zone", async () => {
    await seedUser("tz");
    await db.doc("users/tz/strengthSessions/s1").set({ date: "2026-09-14", title: "Lower", start_time: "2026-09-14 07:00", source: "hevy", exercises: [] });
    const lateMorningUtc = Timestamp.fromDate(new Date("2026-09-15T10:30:00Z"));
    await db.doc("users/tz/state/summary").update({
      timeZone: "Pacific/Kiritimati",
      integrationsStatus: { hevy: { parsedAt: lateMorningUtc }, intervalsIcu: { connected: true, lastSyncedAt: lateMorningUtc } },
    });

    await runGenerateProgram("tz");

    const prompt = mockExtractStructuredJson.mock.calls.find(([p]) => p.toolName === "record_program_overview")?.[0].userText;
    expect(prompt).toContain("Data freshness (today is 2026-09-16)");
    expect(prompt).toContain("- Hevy: last export imported 2026-09-16;");
    expect(prompt).toContain("- intervals.icu: last synced 2026-09-16;");
  });
});

describe("easy days after a tune-up race", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T12:00:00Z") });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const legPress = { name: "Leg Press", sets: 4, reps: "8", rir: "2", rest_seconds: 120, load_note: null, substitution_note: null };
  const swap = {
    id: "s1", day: "Tuesday", sessionIndex: 1, exerciseIndex: 0,
    from: { ...legPress, name: "Back Squat" }, to: legPress,
    reason: "hurts", scope: "rest_of_block", noteId: null, createdAt: "2026-11-25T10:00:00Z",
  };
  const build = {
    phase: "Marathon Build", dates: "Nov – Jan", startDate: "2026-11-01", endDate: "2027-01-10",
    focus: "Build", lifting: "Maintain", running: null, nutrition: null,
  };
  const tuneUpEvents = [{ name: "Half Marathon", date: "2026-11-28" }, { name: "Marathon", date: "2027-01-10" }];

  async function seedTuneUp(uid: string, events: Array<{ name: string; date: string }>, roadmap: Array<Record<string, unknown>>) {
    await seedUser(uid, { events });
    await db.doc(`users/${uid}/state/summary`).set({ wellness: { ctl: 12, atl: 10, tsb: 2, asOf: "2026-11-30" } }, { merge: true });
    await db.doc(`users/${uid}/activities/a1`).set({ date: events[0].date, type: "Run", training_load: 82, duration_s: 5400 });
    await db.collection(`users/${uid}/programs`).add({
      status: "active", createdAt: FieldValue.serverTimestamp(),
      blockStartedAt: Timestamp.fromDate(new Date("2026-11-01T00:00:00Z")),
      title: "Existing plan", goalSummary: "x", split: "Upper/Lower", daysPerWeek: 4,
      events: [], progressionRules: "x", deloadGuidance: "x", warmupNotes: "x",
      coachNotes: null, sportNotes: null, nutritionNote: null, running: null, currentState: null,
      roadmap, currentPhaseIndex: 0,
      weeklyStructure: [{ day: "Monday", focus: "Upper", note: null }, { day: "Tuesday", focus: "Lower", note: null }],
      sessions: [
        { day: "Monday", label: "Upper", focus_note: null, exercises: [{ ...legPress, name: "Bench Press (Barbell)" }] },
        { day: "Tuesday", label: "Lower", focus_note: null, exercises: [legPress] },
      ],
      swaps: [swap],
      profileSnapshot: baseAthlete({ events }),
    });
  }

  const activeProgram = async (uid: string) =>
    (await db.collection(`users/${uid}/programs`).where("status", "==", "active").get()).docs[0].data();

  it("makes the days after an earlier race easy inside the current block, then puts them back in code", async () => {
    await seedTuneUp("e1", tuneUpEvents, [build]);
    const running = { pacesNote: "Easy runs at 6:00/km.", sessions: [] };
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) =>
      params.toolName === "record_program_update" ? { ...(await defaultFixtureResponse(params) as object), running } : defaultFixtureResponse(params));

    const result = await runGenerateProgram("e1");

    expect(toolNamesCalled()).toEqual(["record_program_update"]);
    expect(mockExtractStructuredJson.mock.calls[0][0].userText).toContain(
      "Easy days after Half Marathon: Tuesday 2026-12-01, Wednesday 2026-12-02, Thursday 2026-12-03, Friday 2026-12-04, Saturday 2026-12-05.");
    const p = await activeProgram("e1");
    expect(p.roadmap).toEqual([build]);
    expect(p.sessions.map((s: { day: string; label: string }) => [s.day, s.label])).toEqual([
      ["Monday", "Upper"],
      ["Tuesday", "Easy aerobic + mobility"],
      ["Thursday", "Mobility + light technique"],
      ["Friday", "Easy aerobic + mobility"],
    ]);
    expect(result.changeSummary?.[0]).toBe("Easy days after Half Marathon, until Sat 5 Dec.");
    expect(p.running.pacesNote).toBe(
      "Easy days after Half Marathon, until Sat 5 Dec. Zone 1–2, conversational effort. Keep it easy.\nEasy runs at 6:00/km.");
    expect(p.swaps).toEqual([swap]);

    vi.setSystemTime(new Date("2026-12-08T12:00:00Z"));
    const later = await runGenerateProgram("e1");

    const restored = await activeProgram("e1");
    expect(later.changeSummary).not.toContainEqual(expect.stringContaining("Easy days"));
    expect(restored).not.toHaveProperty("easyDays");
    expect(restored.sessions.find((s: { day: string }) => s.day === "Tuesday")).toMatchObject({ label: "Lower", exercises: [legPress] });
    expect(restored.swaps).toEqual([expect.objectContaining({ id: "s1", day: "Tuesday" })]);
    expect(restored.running.pacesNote).toBe("Easy runs at 6:00/km.");
  });

  it("keeps the window it set first when CTL falls", async () => {
    await seedTuneUp("e2", tuneUpEvents, [build]);
    await runGenerateProgram("e2");
    await db.doc("users/e2/state/summary").set({ wellness: { ctl: 7, atl: 10, tsb: -3, asOf: "2026-12-02" } }, { merge: true });

    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    const result = await runGenerateProgram("e2");

    expect(result.changeSummary?.[0]).toBe("Easy days after Half Marathon, until Sat 5 Dec.");
    expect((await activeProgram("e2")).easyDays.weekdays).toEqual(["Thursday", "Friday", "Saturday"]);
  });

  it("gives a target race only its Recover & Reset, not easy days on top", async () => {
    const events = [{ name: "Marathon", date: "2026-11-28" }, { name: "Spring Marathon", date: "2027-04-10" }];
    await seedTuneUp("e3", events, [{ ...build, endDate: "2026-11-28" }]);
    vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
    await runGenerateProgram("e3");
    expect((await activeProgram("e3")).roadmap[1]).toMatchObject({ phase: "Recover & Reset", startDate: "2026-11-29", endDate: "2026-12-05" });
    await db.doc("users/e3/state/summary").set({ wellness: { ctl: 7, atl: 10, tsb: -3, asOf: "2026-12-02" } }, { merge: true });

    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    const during = await runGenerateProgram("e3");
    expect(during.changeSummary ?? []).not.toContainEqual(expect.stringContaining("Easy days"));
    expect(await activeProgram("e3")).not.toHaveProperty("easyDays");

    vi.setSystemTime(new Date("2026-12-07T12:00:00Z"));
    const after = await runGenerateProgram("e3");
    expect(after.changeSummary ?? []).not.toContainEqual(expect.stringContaining("Easy days"));
    expect(await activeProgram("e3")).not.toHaveProperty("easyDays");
  });

  it.each([
    ["reaches the seventh day from today", "2026-12-01T12:00:00Z", 108,
      ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"],
      "Tuesday 2026-12-01, Wednesday 2026-12-02, Thursday 2026-12-03, Friday 2026-12-04, Saturday 2026-12-05, Sunday 2026-12-06, Monday 2026-12-07.",
      "until Mon 7 Dec."],
    ["wraps from Thursday to next Tuesday", "2026-12-03T12:00:00Z", 120,
      ["Monday", "Tuesday", "Thursday", "Friday", "Saturday", "Sunday"],
      "Thursday 2026-12-03, Friday 2026-12-04, Saturday 2026-12-05, Sunday 2026-12-06, Monday 2026-12-07, Tuesday 2026-12-08.",
      "until Tue 8 Dec."],
  ])("maps a window that %s onto this week's days", async (_, now, load, weekdays, promptDates, until) => {
    vi.setSystemTime(new Date(now));
    await seedTuneUp("e4", tuneUpEvents, [build]);
    await db.doc("users/e4/activities/a1").update({ training_load: load });

    const result = await runGenerateProgram("e4");

    expect(mockExtractStructuredJson.mock.calls[0][0].userText).toContain(`Easy days after Half Marathon: ${promptDates}`);
    const p = await activeProgram("e4");
    expect(p.easyDays.weekdays).toEqual(weekdays);
    expect(p.sessions.filter((s: { day: string }) => weekdays.includes(s.day)).map((s: { label: string }) => s.label))
      .not.toContain("Lower");
    expect(result.changeSummary?.[0]).toBe(`Easy days after Half Marathon, ${until}`);
  });

  it.each([
    ["listed in date order", [{ name: "Spring 10k", date: "2026-11-14" }, ...tuneUpEvents]],
    ["listed latest first", [{ name: "Half Marathon", date: "2026-11-28" }, { name: "Spring 10k", date: "2026-11-14" }, tuneUpEvents[1]]],
  ])("gives the window to the latest of two tune-ups within 21 days, %s", async (_, events) => {
    await seedTuneUp("e5", events, [build]);
    await db.doc("users/e5/activities/a1").set({ date: "2026-11-14", type: "Run", training_load: 204, duration_s: 3000 });
    await db.doc("users/e5/activities/a2").set({ date: "2026-11-28", type: "Run", training_load: 82, duration_s: 5400 });

    const result = await runGenerateProgram("e5");

    const p = await activeProgram("e5");
    expect(p.easyDays).toMatchObject({
      eventName: "Half Marathon", eventDate: "2026-11-28", window: { start: "2026-11-29", end: "2026-12-05" },
      weekdays: ["Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
    });
    expect(mockExtractStructuredJson.mock.calls[0][0].userText).not.toContain("Easy days after Spring 10k");
    expect(result.changeSummary?.[0]).toBe("Easy days after Half Marathon, until Sat 5 Dec.");
  });

  it.each([
    ["12 days after the race leaves no room for easy days", "2026-12-10", null, null],
    ["18 days after the race cuts the easy days to 3", "2026-12-16", ["Tuesday"], "Easy days after Half Marathon, until Tue 1 Dec."],
  ])("a next event %s", async (_, nextDate, weekdays, summary) => {
    await seedTuneUp("e6", [tuneUpEvents[0], { name: "Parkrun Champs", date: nextDate }, tuneUpEvents[1]], [build]);

    const result = await runGenerateProgram("e6");

    const p = await activeProgram("e6");
    expect(p.easyDays?.weekdays ?? null).toEqual(weekdays);
    const easyLines = (result.changeSummary ?? []).filter((l) => l.startsWith("Easy days"));
    expect(easyLines).toEqual(summary ? [summary] : []);
    expect(mockExtractStructuredJson.mock.calls[0][0].userText.includes("Easy days after Half Marathon:")).toBe(!!summary);
    expect(p.sessions.find((s: { day: string }) => s.day === "Monday")).toMatchObject({ label: "Upper" });
    if (!summary) expect(p.sessions.find((s: { day: string }) => s.day === "Tuesday")).toMatchObject({ label: "Lower", exercises: [legPress] });
  });

  it.each([
    ["a full redesign", async (uid: string) => {
      await db.doc(`users/${uid}`).update({ "athlete.goal": "Run a faster marathon" });
      return runGenerateProgram(uid);
    }],
    ["a move to the next phase", (uid: string) => runGenerateProgram(uid, { force: true })],
    ["a rebuilt week", async (uid: string) => {
      const ref = (await db.collection(`users/${uid}/programs`).where("status", "==", "active").get()).docs[0].ref;
      const sessions = (await ref.get()).get("sessions") as Array<{ day: string }>;
      await ref.update({ sessions: sessions.map((s, i) => (i === 0 ? { ...s, day: "Day 1" } : s)) });
      return runGenerateProgram(uid);
    }],
  ])("%s while the window is open lays easy days over the fresh week, not the stored originals", async (_, regenerate) => {
    const peak = { ...build, phase: "Marathon Peak", startDate: "2026-12-21", endDate: "2027-01-10" };
    await seedTuneUp("e7", tuneUpEvents, [{ ...build, endDate: "2026-12-20" }, peak]);
    const schedule = FIXTURES.record_program_schedule as { weeklyStructure: unknown[]; sessions: Array<{ day: string }> };
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) => {
      const response = await defaultFixtureResponse(params) as object;
      if (params.toolName === "record_program_update") return { ...response, running: { pacesNote: "Old paces.", sessions: [] } };
      if (params.toolName === "record_program_schedule") return { ...response, running: { pacesNote: "Fresh paces.", sessions: [] } };
      return response;
    });
    await runGenerateProgram("e7");
    expect((await activeProgram("e7")).easyDays.replaced.sessions).toEqual([
      expect.objectContaining({ day: "Tuesday", label: "Lower", exercises: [legPress] }),
    ]);

    vi.setSystemTime(new Date("2026-12-03T12:00:00Z"));
    mockExtractStructuredJson.mockClear();
    await regenerate("e7");

    expect(toolNamesCalled()).toContain("record_program_schedule");
    const p = await activeProgram("e7");
    expect(p.easyDays.weekdays).toEqual(["Thursday", "Friday", "Saturday"]);
    expect(p.sessions.map((s: { day: string; label: string }) => [s.day, s.label])).toEqual([
      ["Monday", "Upper"],
      ["Tuesday", "Lower"],
      ["Thursday", "Easy aerobic + mobility"],
      ["Friday", "Mobility + light technique"],
    ]);
    expect(p.sessions[1]).toEqual(schedule.sessions[1]);
    expect(p.easyDays.replaced.sessions).toEqual(schedule.sessions.filter((s) => s.day === "Thursday" || s.day === "Friday"));
    const coachWeek = weekWithoutEasyDays(p as unknown as EasyWeek, p.easyDays);
    expect(coachWeek.sessions).toEqual(schedule.sessions);
    expect(coachWeek.weeklyStructure).toEqual(schedule.weeklyStructure);
    expect(p.running.pacesNote).toBe(
      "Easy days after Half Marathon, until Sat 5 Dec. Zone 1–2, conversational effort. Keep it easy.\nFresh paces.");
  });

  it.each([
    ["a brand-new plan", null],
    ["an update whose block starts after the race", { ...build, startDate: "2026-11-29" }],
  ])("gives no easy days after a race with no later event, on %s", async (_, block) => {
    const events = [tuneUpEvents[0]];
    if (block) {
      await seedTuneUp("e8", events, [block]);
    } else {
      await seedUser("e8", { events });
      await db.doc("users/e8/state/summary").set({ wellness: { ctl: 12, atl: 10, tsb: 2, asOf: "2026-11-30" } }, { merge: true });
      await db.doc("users/e8/activities/a1").set({ date: "2026-11-28", type: "Run", training_load: 82, duration_s: 5400 });
    }

    const result = await runGenerateProgram("e8");

    expect(mockExtractStructuredJson.mock.calls[0][0].userText).not.toContain("Easy days after");
    expect(result.changeSummary ?? []).not.toContainEqual(expect.stringContaining("Easy days"));
    expect(await activeProgram("e8")).not.toHaveProperty("easyDays");
  });

  it.each([
    ["stops its easy days where the nearer race's lead-up starts", "2026-12-20", ["Wednesday", "Thursday", "Friday", "Saturday"], "Easy days after Half Marathon, until Sat 5 Dec."],
    ["drops its easy days when the nearer race leaves no room", "2026-12-10", null, null],
  ])("a window set for 12 Dec %s", async (_, nearerDate, weekdays, summary) => {
    await seedTuneUp("e9", tuneUpEvents, [build]);
    await db.doc("users/e9/activities/a1").update({ training_load: 168 });
    await runGenerateProgram("e9");
    expect((await activeProgram("e9")).easyDays.window).toEqual({ start: "2026-11-29", end: "2026-12-12" });
    await db.doc("users/e9").update({ "athlete.events": [tuneUpEvents[0], { name: "Parkrun Champs", date: nearerDate }, tuneUpEvents[1]] });

    vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
    mockExtractStructuredJson.mockClear();
    const result = await runGenerateProgram("e9");

    const p = await activeProgram("e9");
    expect(p.easyDays?.weekdays ?? null).toEqual(weekdays);
    expect((result.changeSummary ?? []).filter((l) => l.startsWith("Easy days"))).toEqual(summary ? [summary] : []);
    if (!summary) expect(p.sessions.map((s: { label: string }) => s.label)).not.toContain("Easy aerobic + mobility");
  });
});

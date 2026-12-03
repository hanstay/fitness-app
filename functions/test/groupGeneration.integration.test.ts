// Emulator-backed: exercises the real runGenerateProgram/runGenerateGroupProgram
// orchestration (Stage A/B branching, archive-and-write batches,
// reconcileEvents, the check-in precondition ordering) against a real
// Firestore emulator, with only the LLM boundary mocked. Run via
// `firebase emulators:exec --only firestore --project demo-ci "npx vitest run test/groupGeneration.integration.test.ts"`
// — see functions/test/README.md.
import { vi, describe, it, expect, beforeEach, afterEach, afterAll } from "vitest";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { getTestDb, clearFirestoreEmulator } from "./helpers/emulatorFirestore";
import { FIXTURES, defaultFixtureResponse } from "./fixtures/llmFixtures";
import { runGenerateProgram } from "../src/generate/generateProgram";
import { REBUILD_CHANGE_NOTE } from "../src/lib/programDecisions";
import { claimGroupGeneration, releaseGroupGeneration } from "../src/generate/groupGenerationClaim";
import { weekWithoutEasyDays } from "../src/lib/easyDays";

type EasyWeek = Parameters<typeof weekWithoutEasyDays>[0];

// vi.mock calls are hoisted above imports by Vitest, so this takes effect
// before generateProgram.ts (and its groupProgram.ts import) load claude.ts.
const mockExtractStructuredJson = vi.hoisted(() => vi.fn());
vi.mock("../src/lib/claude", () => ({
  extractStructuredJson: mockExtractStructuredJson,
  MODEL: "claude-sonnet-5-5",
}));
vi.mock("../src/generate/groupGenerationClaim", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/generate/groupGenerationClaim")>();
  return { ...actual, releaseGroupGeneration: vi.fn(actual.releaseGroupGeneration) };
});
const mockReleaseGroupGeneration = vi.mocked(releaseGroupGeneration);

const db = getTestDb();

function baseAthlete(overrides: Record<string, unknown> = {}) {
  return {
    goal: "Get stronger", training_days_per_week: 4, session_length_minutes: 60,
    preferred_split: null, equipment: ["barbell"], events: [], fixed_sessions: [],
    injuries_constraints: "", current_lifts: [],
    ...overrides,
  };
}

async function seedMember(uid: string, email: string, groupId: string, athleteOverrides: Record<string, unknown> = {}) {
  await db.doc(`users/${uid}`).set({ uid, email, athlete: baseAthlete(athleteOverrides) });
  await db.doc(`users/${uid}/state/summary`).set({ groupId, activeProgramSource: "group", currentProgramId: null });
}

async function seedGroup(groupId: string, memberUids: string[], overrides: Record<string, unknown> = {}) {
  await db.doc(`groups/${groupId}`).set({
    leaderUid: memberUids[0],
    memberUids,
    memberEmails: Object.fromEntries(memberUids.map((u) => [u, `${u}@example.com`])),
    name: "Test Group",
    goal: "Train together",
    events: [],
    daysPerWeek: 4,
    fixedSessions: [],
    createdAt: FieldValue.serverTimestamp(),
    ...overrides,
  });
}

// Pin the clock (Date only, so emulator I/O timers still run) inside the
// fixture roadmap's first phase (Base: 2026-08-11 to 2026-10-05). Unpinned,
// these tests start seeing that phase as ended once the real date passes it,
// and decideRegen correctly switches to "advance", which reruns Stage A.
const PINNED_NOW = new Date("2026-09-15T00:00:00Z");
vi.useFakeTimers({ toFake: ["Date"], now: PINNED_NOW });
afterAll(() => {
  vi.useRealTimers();
});

beforeEach(async () => {
  await clearFirestoreEmulator();
  mockExtractStructuredJson.mockReset();
  mockExtractStructuredJson.mockImplementation(defaultFixtureResponse);
  mockReleaseGroupGeneration.mockClear();
});

describe("group generation", () => {
  it("scenario 1: fresh group, no prior program — both stages run, docs written correctly", async () => {
    await seedGroup("g1", ["a", "b"]);
    await seedMember("a", "a", "g1");
    await seedMember("b", "b", "g1");

    const result = await runGenerateProgram("a");

    expect(mockExtractStructuredJson).toHaveBeenCalledWith(expect.objectContaining({ toolName: "record_group_program" }));
    expect(mockExtractStructuredJson).toHaveBeenCalledWith(expect.objectContaining({ toolName: "record_member_layer" }));

    const activeSnap = await db.collection("groups/g1/programs").where("status", "==", "active").get();
    expect(activeSnap.size).toBe(1);
    expect(activeSnap.docs[0].data().groupSnapshot).toEqual({ goal: "Train together", daysPerWeek: 4, events: [], fixedSessions: [] });
    expect(activeSnap.docs[0].data().profileSnapshots).toHaveProperty("a");
    expect(activeSnap.docs[0].data().profileSnapshots).toHaveProperty("b");

    const memberDoc = await db.doc("groups/g1/members/a").get();
    expect(memberDoc.exists).toBe(true);
    expect(memberDoc.data()?.inputsReadAt.toMillis()).toBeLessThanOrEqual(memberDoc.data()?.updatedAt.toMillis());
    expect(result.programId).toBe(activeSnap.docs[0].id);
  });

  it("scenario 2: group's stated events win over an extra event the model proposes", async () => {
    await seedGroup("g2", ["a", "b"], { events: [{ name: "City Doubles Race", date: "2026-11-29" }] });
    await seedMember("a", "a", "g2");
    await seedMember("b", "b", "g2");

    mockExtractStructuredJson.mockImplementationOnce(async () => ({
      ...(FIXTURES.record_group_program as Record<string, unknown>),
      events: [
        { name: "City Doubles Race", date: "2026-11-29", weeksOut: "~9999 weeks", goal: "Race well." },
        { name: "A Race The Group Never Stated", date: "2027-01-01", weeksOut: "~20 weeks", goal: "Also do this one." },
      ],
    }));

    await runGenerateProgram("a");

    const activeSnap = await db.collection("groups/g2/programs").where("status", "==", "active").get();
    const events = activeSnap.docs[0].data().events;
    expect(events).toHaveLength(1);
    expect(events[0].name).toBe("City Doubles Race");
    // weeksOut recomputed in code, not the model's "~9999 weeks".
    expect(events[0].weeksOut).not.toBe("~9999 weeks");
  });

  it("scenario 3: a member with no individual training_days_per_week/session_length_minutes can still check in", async () => {
    await seedGroup("g3", ["a", "b"]);
    await seedMember("a", "a", "g3", { training_days_per_week: null, session_length_minutes: null });
    await seedMember("b", "b", "g3");

    await expect(runGenerateProgram("a")).resolves.toBeTruthy();
  });

  it("scenario 4: existing fresh, structurally-unchanged program — only Stage B runs", async () => {
    await seedGroup("g4", ["a", "b"]);
    await seedMember("a", "a", "g4");
    await seedMember("b", "b", "g4");

    // Establish the group's first program for real (Stage A + B), then clear
    // the mock's call history before the scenario we're actually asserting.
    await runGenerateProgram("a");
    mockExtractStructuredJson.mockClear();

    await runGenerateProgram("a");

    const toolNames = mockExtractStructuredJson.mock.calls.map((call) => (call[0] as { toolName: string }).toolName);
    expect(toolNames).not.toContain("record_group_program");
    expect(toolNames).toContain("record_member_layer");
  });

  it("scenario 5: leader edits goal/daysPerWeek — next regen picks up the new values", async () => {
    await seedGroup("g5", ["a", "b"]);
    await seedMember("a", "a", "g5");
    await seedMember("b", "b", "g5");
    await runGenerateProgram("a");

    await db.doc("groups/g5").update({ goal: "New shared goal", daysPerWeek: 5 });
    mockExtractStructuredJson.mockClear();

    await runGenerateProgram("a");

    const toolNames = mockExtractStructuredJson.mock.calls.map((call) => (call[0] as { toolName: string }).toolName);
    expect(toolNames).toContain("record_group_program");

    const activeSnap = await db.collection("groups/g5/programs").where("status", "==", "active").get();
    expect(activeSnap.size).toBe(1);
    expect(activeSnap.docs[0].data().groupSnapshot.goal).toBe("New shared goal");
    expect(activeSnap.docs[0].data().groupSnapshot.daysPerWeek).toBe(5);
  });

  it("scenario 6: a new member (joined after Stage A last ran) triggers Stage A on their own check-in, without touching another member's layer", async () => {
    await seedGroup("g6", ["a", "b"]);
    await seedMember("a", "a", "g6");
    await seedMember("b", "b", "g6");
    await runGenerateProgram("a"); // establishes members/a

    await seedMember("c", "c", "g6");
    await db.doc("groups/g6").update({ memberUids: FieldValue.arrayUnion("c") });
    mockExtractStructuredJson.mockClear();

    await runGenerateProgram("c");

    const toolNames = mockExtractStructuredJson.mock.calls.map((call) => (call[0] as { toolName: string }).toolName);
    expect(toolNames).toContain("record_group_program");

    const cDoc = await db.doc("groups/g6/members/c").get();
    expect(cDoc.exists).toBe(true);
    // b never checked in, so still has no layer doc; a's is untouched by c's run.
    const aBefore = await db.doc("groups/g6/members/a").get();
    expect(aBefore.exists).toBe(true);
  });

  // An older shared program: rewrites its stored days with `rename`.
  async function seedOlderProgram(groupId: string, rename: (day: string, i: number) => string) {
    await seedGroup(groupId, ["a"]);
    await seedMember("a", "a", groupId);
    await runGenerateProgram("a");
    const active = (await db.collection(`groups/${groupId}/programs`).where("status", "==", "active").get()).docs[0];
    const renamed = (entries: Array<{ day: string }>) => entries.map((e, i) => ({ ...e, day: rename(e.day, i) }));
    await active.ref.update({ weeklyStructure: renamed(active.data().weeklyStructure), sessions: renamed(active.data().sessions) });
    mockExtractStructuredJson.mockClear();
    return active;
  }

  it("scenario 7: an older shared week with abbreviated days only reruns Stage B, read as weekdays", async () => {
    await seedOlderProgram("g7", (day) => day.slice(0, 3));

    const result = await runGenerateProgram("a");

    const toolNames = mockExtractStructuredJson.mock.calls.map((call) => (call[0] as { toolName: string }).toolName);
    expect(toolNames).toEqual(["record_member_layer"]);
    expect(mockExtractStructuredJson.mock.calls[0][0].userText).toContain(`"day":"Monday"`);
    expect(result.sessions[0]).toMatchObject({ day: "Monday", exercises: [{ load_note: "Work up to a top set of 6 around 80kg." }, { load_note: "Moderate load, focus on drive." }] });
  });

  it("scenario 8: a shared week with days that aren't weekdays is rebuilt in Stage A for the same phase, keeping its roadmap", async () => {
    const before = await seedOlderProgram("g8", (_day, i) => `Day ${i + 1}`);
    const keptRoadmap = before.data().roadmap.map((p: Record<string, unknown>) => ({ ...p, phase: "Base (kept)" }));
    await before.ref.update({ roadmap: keptRoadmap });

    const result = await runGenerateProgram("a");

    const groupCall = mockExtractStructuredJson.mock.calls.find((c) => c[0].toolName === "record_group_program")!;
    expect(groupCall[0].userText).toContain("REBUILDING THIS PHASE'S WEEK");
    const after = (await db.collection("groups/g8/programs").where("status", "==", "active").get()).docs[0];
    expect(after.id).not.toBe(before.id);
    expect(after.data().roadmap).toEqual(keptRoadmap);
    expect(after.data().currentPhaseIndex).toBe(0);
    expect(after.data().blockStartedAt.toMillis()).toBe(before.data().blockStartedAt.toMillis());
    expect(after.data().sessions[0].day).toBe("Monday");
    expect(result.changeSummary?.[0]).toBe(REBUILD_CHANGE_NOTE);
  });

  it("scenario 10: the member's own layer answers their check-in notes and keeps the answers for What changed", async () => {
    await seedGroup("g10", ["a", "b"]);
    await seedMember("a", "a", "g10");
    await seedMember("b", "b", "g10");
    await runGenerateProgram("a");
    const note = (id: string, fields: Record<string, unknown>, ageMs: number) => db.doc(`users/a/feedbackNotes/${id}`).set({
      tags: ["pain"], text: "", exercise: null, day: null, duration: "week", worse: false, source: "checkin",
      createdAt: Timestamp.fromMillis(Date.now() - ageMs), ...fields,
    });
    await note("knee", { text: "Knee on lunges", exercise: "Walking Lunge (Dumbbell)", day: "Tuesday", duration: "ongoing", status: "pending" }, 2000);
    await note("move", {
      tags: ["checkin"], day: "Thursday", status: "pending", source: "checkin_question",
      checkin: { question: "You've skipped Thursday 3 of the last 4 weeks. Change it?", answer: "Move it: Sat", guidance: "Move the Thursday session to Saturday." },
    }, 1000);
    mockExtractStructuredJson.mockClear();
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) => ({
      ...(await defaultFixtureResponse(params) as object),
      ...(params.toolName === "record_member_layer" ? {
        feedbackResponses: [
          { id: "n1", status: "changed", response: "Do Box Step-Up (Dumbbell) at 16 kg in place of the lunges on Tuesday." },
          { id: "n2", status: "no_change", response: "The group's days are set for everyone, so it's one to raise with the group." },
        ],
      } : {}),
    }));

    await runGenerateProgram("a");

    const layerCall = mockExtractStructuredJson.mock.calls
      .map((c) => c[0] as { toolName: string; system: string; userText: string; inputSchema: { required: string[] } })
      .find((c) => c.toolName === "record_member_layer")!;
    expect(layerCall.system).toContain("The group's exercises and\ndays are shared and fixed");
    expect(layerCall.inputSchema.required).toContain("feedbackResponses");
    expect(layerCall.userText).toContain('[n1] NEW · Pain / discomfort · about "Walking Lunge (Dumbbell)" on Tuesday');
    expect(layerCall.userText).toContain('[n2] NEW · Check-in answer · about Thursday');

    // The answers quote the notes, so they're kept in the member's own tree, not on the doc the group reads.
    const member = (await db.doc("groups/g10/members/a").get()).data()!;
    expect(member).not.toHaveProperty("feedbackResponses");
    const answers = (await db.doc("users/a/state/groupFeedback").get()).data()!;
    expect(answers.groupProgramId).toBe(member.groupProgramId);
    expect(answers.feedbackResponses.map((r: { noteId: string; status: string }) => [r.noteId, r.status]))
      .toEqual([["knee", "changed"], ["move", "no_change"]]);
    expect(answers.feedbackResponses[1]).toMatchObject({ question: expect.stringContaining("Thursday"), answer: "Move it: Sat" });
    const stored = async (id: string) => (await db.doc(`users/a/feedbackNotes/${id}`).get()).data()!;
    expect(await stored("knee")).toMatchObject({ status: "open", handledProgramId: member.groupProgramId });
    expect(await stored("move")).toMatchObject({ status: "done", response: { status: "no_change" } });

    // The next update with nothing new leaves the prompt alone and clears the answers.
    mockExtractStructuredJson.mockClear();
    mockExtractStructuredJson.mockImplementation(defaultFixtureResponse);
    await db.doc("users/a/feedbackNotes/knee").delete();
    await runGenerateProgram("a");
    const plain = mockExtractStructuredJson.mock.calls.map((c) => c[0] as { toolName: string; system: string }).find((c) => c.toolName === "record_member_layer")!;
    expect(plain.system).not.toContain("ATHLETE FEEDBACK");
    expect((await db.doc("users/a/state/groupFeedback").get()).exists).toBe(false);
  });

  it("scenario 9: moving to the next phase stores the change summary on the member's doc until their next update", async () => {
    await seedGroup("g9", ["a", "b"]);
    await seedMember("a", "a", "g9");
    await seedMember("b", "b", "g9");
    const fixture = FIXTURES.record_group_program as { roadmap: Array<Record<string, unknown>> };
    const twoPhases = {
      ...fixture,
      roadmap: [fixture.roadmap[0], { ...fixture.roadmap[0], phase: "Build", dates: "Weeks 9-14", startDate: "2026-10-06", endDate: "2026-11-28" }],
    };
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) =>
      params.toolName === "record_group_program" ? twoPhases : defaultFixtureResponse(params));
    await runGenerateProgram("a");

    await runGenerateProgram("a", { force: true });
    const advanced = await db.doc("groups/g9/members/a").get();
    expect(advanced.data()?.changeSummary?.[0]).toContain("Base → Build");
    const active = await db.collection("groups/g9/programs").where("status", "==", "active").get();
    expect(advanced.data()?.groupProgramId).toBe(active.docs[0].id);

    await runGenerateProgram("a");
    const updated = await db.doc("groups/g9/members/a").get();
    expect(updated.data()).not.toHaveProperty("changeSummary");
    // Each update is kept in the member's own check-in history, newest phase last.
    const history = (await db.collection("users/a/planHistory").orderBy("createdAt").get()).docs.map((d) => d.data());
    expect(history.map((h) => [h.source, h.mode, h.phase])).toEqual([["group", "full", "Base"], ["group", "advance", "Build"], ["group", "incremental", "Build"]]);
    expect(history[1].changeSummary[0]).toContain("Base → Build");
  });

  it("scenario 21: after the group's event, the shared plan recovers for a length read from the leader's data", async () => {
    await seedGroup("g21", ["a", "b"], { events: [{ name: "Race", date: "2026-09-12" }] });
    await seedMember("a", "a", "g21");
    await seedMember("b", "b", "g21");
    await db.doc("users/a/state/summary").update({ wellness: { ctl: 13, atl: 10, tsb: 2, asOf: "2026-09-14" } });
    await db.doc("users/a/activities/race").set({ date: "2026-09-12", type: "Run", training_load: 90, duration_s: 5400 });
    const fixture = FIXTURES.record_group_program as { roadmap: Array<Record<string, unknown>> };
    const peak = { ...fixture.roadmap[0], phase: "Peak", startDate: "2026-08-20", endDate: "2026-09-12" };
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) =>
      params.toolName === "record_group_program" ? { ...fixture, roadmap: [peak] } : defaultFixtureResponse(params));
    await runGenerateProgram("a");
    mockExtractStructuredJson.mockClear();

    await runGenerateProgram("b");

    expect(mockExtractStructuredJson.mock.calls.map(([p]) => p.toolName)).toEqual(["record_member_layer"]);
    const active = (await db.collection("groups/g21/programs").where("status", "==", "active").get()).docs[0].data();
    expect(active.currentPhaseIndex).toBe(1);
    expect(active.roadmap[1]).toMatchObject({ phase: "Recover & Reset", startDate: "2026-09-13", endDate: "2026-09-19" });
    expect(active.events).toEqual([]);
    expect((await db.doc("groups/g21/members/b").get()).data()?.changeSummary?.[0]).toContain("7 days of Recover & Reset");
  });

  it("scenario 22: a member's update sizes the group's recovery from the leader's load and CTL, not the member's own", async () => {
    await seedGroup("g22", ["a", "b"], { events: [{ name: "Race", date: "2026-09-12" }] });
    await seedMember("a", "a", "g22");
    await seedMember("b", "b", "g22");
    await db.doc("users/a/state/summary").update({ wellness: { ctl: 12, atl: 10, tsb: 2, asOf: "2026-09-14" } });
    await db.doc("users/a/activities/race").set({ date: "2026-09-12", type: "Run", training_load: 120, duration_s: 5400 });
    await db.doc("users/b/state/summary").update({ wellness: { ctl: 10, atl: 10, tsb: 0, asOf: "2026-09-14" } });
    await db.doc("users/b/activities/race").set({ date: "2026-09-12", type: "Run", training_load: 200, duration_s: 9000 });
    const fixture = FIXTURES.record_group_program as { roadmap: Array<Record<string, unknown>> };
    const peak = { ...fixture.roadmap[0], phase: "Peak", startDate: "2026-08-20", endDate: "2026-09-12" };
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) =>
      params.toolName === "record_group_program" ? { ...fixture, roadmap: [peak] } : defaultFixtureResponse(params));
    await runGenerateProgram("a");
    mockExtractStructuredJson.mockClear();

    await runGenerateProgram("b");

    const active = (await db.collection("groups/g22/programs").where("status", "==", "active").get()).docs[0].data();
    expect(active.roadmap[1]).toMatchObject({ phase: "Recover & Reset", startDate: "2026-09-13", endDate: "2026-09-22" });
    expect((await db.doc("groups/g22/members/b").get()).data()?.changeSummary?.[0]).toContain("10 days of Recover & Reset");
  });

  describe("scenario 23: after the leader sets a new goal past the group's event", () => {
    const memberLayerPrompt = () =>
      mockExtractStructuredJson.mock.calls.find(([p]) => p.toolName === "record_member_layer")?.[0].userText as string;
    const groupPrompt = () =>
      mockExtractStructuredJson.mock.calls.find(([p]) => p.toolName === "record_group_program")?.[0].userText as string;

    beforeEach(async () => {
      await seedGroup("g23", ["a", "b"], { goal: "Finish the Doubles Race", events: [{ name: "Doubles Race", date: "2026-09-12" }] });
      await seedMember("a", "a", "g23");
      await seedMember("b", "b", "g23", { goal: "Complete the Doubles Race comfortably" });
      await runGenerateProgram("a");
      await db.doc("groups/g23").update({
        goal: "Ramp up for a 30 km run at 7:15-7:45 per km",
        events: [{ name: "Doubles Race", date: "2026-09-12" }, { name: "Birthday 30k", date: "2026-10-20" }],
      });
      mockExtractStructuredJson.mockClear();
    });

    it("the member's own layer is written for the group's new goal and next event", async () => {
      await runGenerateProgram("b");

      const prompt = memberLayerPrompt();
      expect(prompt).toContain("Ramp up for a 30 km run at 7:15-7:45 per km");
      expect(prompt).toContain("Birthday 30k on 2026-10-20");
      expect(prompt).toContain("Group's date (decides which events are past): 2026-09-15");
    });

    it("the member's own layer sees the group's past event as history only", async () => {
      await runGenerateProgram("b");

      const prompt = memberLayerPrompt();
      const past = prompt.indexOf("Past events (already done: history only, NOT targets");
      expect(past).toBeGreaterThan(-1);
      expect(prompt.indexOf("Doubles Race on 2026-09-12")).toBeGreaterThan(past);
      expect(prompt.slice(0, past)).not.toContain("Doubles Race on");
      expect(prompt).toContain("The goal text mentions Doubles Race, which is already done.");
    });

    it("the member's own profile goal is context under the group's goal, not the plan's goal", async () => {
      await runGenerateProgram("b");

      const prompt = memberLayerPrompt();
      expect(prompt).not.toMatch(/^Goal: Complete the Doubles Race comfortably$/m);
      expect(prompt.indexOf("Complete the Doubles Race comfortably")).toBeGreaterThan(prompt.indexOf("Ramp up for a 30 km run"));
    });

    it("the shared design labels each member's profile goal as their own, under the group's", async () => {
      await runGenerateProgram("b", { force: true });

      const prompt = groupPrompt();
      expect(prompt).toContain("Ramp up for a 30 km run at 7:15-7:45 per km");
      expect(prompt).not.toMatch(/^ {2}Goal: Complete the Doubles Race comfortably$/m);
      expect(prompt).toContain("Complete the Doubles Race comfortably");
    });
  });

  it("scenario 11: two members starting the shared plan at once design it once", async () => {
    await seedGroup("g11", ["a", "b"]);
    await seedMember("a", "a", "g11");
    await seedMember("b", "b", "g11");

    const results = await Promise.allSettled([runGenerateProgram("a"), runGenerateProgram("b")]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "aborted" } });
    expect(mockExtractStructuredJson.mock.calls.filter(([p]) => p.toolName === "record_group_program")).toHaveLength(1);
    expect((await db.collection("groups/g11/programs").get()).size).toBe(1);
    expect((await db.doc("groups/g11").get()).data()).not.toHaveProperty("programGenerationStatus");
  }, 20_000);

  it("scenario 12: a stalled shared design doesn't block the next one", async () => {
    await seedGroup("g12", ["a", "b"], {
      programGenerationStatus: "generating",
      programGenerationStartedAt: Timestamp.fromMillis(Date.now() - 60 * 60 * 1000),
      programGenerationId: "stalled",
    });
    await seedMember("a", "a", "g12");
    await seedMember("b", "b", "g12");

    await expect(runGenerateProgram("a")).resolves.toBeTruthy();
    expect((await db.doc("groups/g12").get()).data()).not.toHaveProperty("programGenerationStatus");
  });

  it("scenario 14: a failed shared design releases the group's claim and reports the model's error", async () => {
    await seedGroup("g14", ["a", "b"]);
    await seedMember("a", "a", "g14");
    await seedMember("b", "b", "g14");
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) => {
      if (params.toolName === "record_group_program") throw new Error("model overloaded");
      return defaultFixtureResponse(params);
    });

    await expect(runGenerateProgram("a")).rejects.toThrow("model overloaded");

    const group = (await db.doc("groups/g14").get()).data();
    expect(group).not.toHaveProperty("programGenerationStatus");
    expect(group).not.toHaveProperty("programGenerationStartedAt");
    expect(group).not.toHaveProperty("programGenerationId");
    expect((await db.collection("groups/g14/programs").get()).size).toBe(0);
    mockExtractStructuredJson.mockImplementation(defaultFixtureResponse);
    await expect(runGenerateProgram("b")).resolves.toBeTruthy();
  });

  it("scenario 15: a member's layer isn't committed against a shared plan archived while it was written", async () => {
    await seedGroup("g15", ["a", "b"]);
    await seedMember("a", "a", "g15");
    await seedMember("b", "b", "g15");
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) => {
      if (params.toolName === "record_member_layer") {
        const active = await db.collection("groups/g15/programs").where("status", "==", "active").get();
        await Promise.all(active.docs.map((d) => d.ref.update({ status: "archived" })));
      }
      return defaultFixtureResponse(params);
    });

    await expect(runGenerateProgram("a")).rejects.toMatchObject({ code: "aborted" });

    expect((await db.doc("groups/g15/members/a").get()).exists).toBe(false);
    expect((await db.collection("users/a/planHistory").get()).size).toBe(0);
    expect((await db.doc("users/a/state/groupFeedback").get()).exists).toBe(false);
  });

  it("scenario 16: a weekly layer isn't committed against a shared plan archived while it was written", async () => {
    await seedGroup("g16", ["a", "b"]);
    await seedMember("a", "a", "g16");
    await seedMember("b", "b", "g16");
    await runGenerateProgram("a");
    mockExtractStructuredJson.mockClear();
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) => {
      if (params.toolName === "record_member_layer") {
        const active = await db.collection("groups/g16/programs").where("status", "==", "active").get();
        await Promise.all(active.docs.map((d) => d.ref.update({ status: "archived" })));
      }
      return defaultFixtureResponse(params);
    });

    await expect(runGenerateProgram("b")).rejects.toMatchObject({ code: "aborted" });

    expect(mockExtractStructuredJson.mock.calls.map(([p]) => p.toolName)).not.toContain("record_group_program");
    expect((await db.doc("groups/g16/members/b").get()).exists).toBe(false);
    expect((await db.collection("users/b/planHistory").get()).size).toBe(0);
  });

  it("scenario 18: a failed release of the group's claim doesn't fail a finished shared design", async () => {
    await seedGroup("g18", ["a", "b"]);
    await seedMember("a", "a", "g18");
    await seedMember("b", "b", "g18");
    mockReleaseGroupGeneration.mockRejectedValueOnce(new Error("release failed"));

    await expect(runGenerateProgram("a")).resolves.toBeTruthy();

    expect(mockReleaseGroupGeneration).toHaveBeenCalledTimes(1);
    expect((await db.collection("groups/g18/programs").where("status", "==", "active").get()).size).toBe(1);
    expect((await db.doc("groups/g18/members/a").get()).exists).toBe(true);
  });

  it("scenario 19: a failed release of the group's claim doesn't hide the model's error", async () => {
    await seedGroup("g19", ["a", "b"]);
    await seedMember("a", "a", "g19");
    await seedMember("b", "b", "g19");
    mockReleaseGroupGeneration.mockRejectedValueOnce(new Error("release failed"));
    mockExtractStructuredJson.mockRejectedValueOnce(new Error("model overloaded"));

    await expect(runGenerateProgram("a")).rejects.toThrow("model overloaded");
    expect(mockReleaseGroupGeneration).toHaveBeenCalledTimes(1);
  });

  it("scenario 20: releasing an older claim leaves a newer one in place", async () => {
    await seedGroup("g20", ["a", "b"]);
    const olderClaim = await claimGroupGeneration("g20", null);
    await db.doc("groups/g20").update({ programGenerationId: "newer", programGenerationStartedAt: Timestamp.now() });

    await releaseGroupGeneration("g20", olderClaim);

    expect((await db.doc("groups/g20").get()).data()).toMatchObject({ programGenerationStatus: "generating", programGenerationId: "newer" });
  });

  describe("scenario 17: whose date is today", () => {
    const LATE_MORNING_UTC = new Date("2026-09-15T11:00:00Z");
    beforeEach(() => {
      vi.setSystemTime(LATE_MORNING_UTC);
    });
    afterEach(() => {
      vi.setSystemTime(PINNED_NOW);
    });

    const promptOf = (toolName: string) =>
      mockExtractStructuredJson.mock.calls.find(([p]) => p.toolName === toolName)?.[0].userText as string | undefined;

    it.each([
      ["the leader's zone for the group and the request's for the member", "Pacific/Kiritimati", "Etc/GMT+12", "Etc/GMT+12", "2026-09-14", "2026-09-16"],
      ["the leader's zone for the group and the member's stored one for the member", undefined, "Pacific/Kiritimati", "Etc/GMT+12", "2026-09-14", "2026-09-16"],
      ["the leader's zone for both when the member's stored one is invalid", undefined, "Mars/Olympus", "Etc/GMT+12", "2026-09-14", "2026-09-14"],
      ["the leader's zone for both when the member has none", undefined, undefined, "Etc/GMT+12", "2026-09-14", "2026-09-14"],
      ["the member's stored zone for both when the leader has none", undefined, "Pacific/Kiritimati", undefined, "2026-09-16", "2026-09-16"],
      ["the request's zone for both when the leader's is invalid", "Pacific/Kiritimati", undefined, "Mars/Olympus", "2026-09-16", "2026-09-16"],
      ["UTC when no one has a valid zone", undefined, undefined, "Mars/Olympus", "2026-09-15", "2026-09-15"],
    ])("uses %s", async (_, requestZone, memberZone, leaderZone, groupToday, memberToday) => {
      await seedGroup("g17", ["a", "b"]);
      await seedMember("a", "a", "g17");
      await seedMember("b", "b", "g17");
      if (leaderZone) await db.doc("users/a/state/summary").update({ timeZone: leaderZone });
      if (memberZone) await db.doc("users/b/state/summary").update({ timeZone: memberZone });

      await runGenerateProgram("b", requestZone ? { timeZone: requestZone } : undefined);

      expect(promptOf("record_group_program")).toContain(`Today's date: ${groupToday}`);
      expect(promptOf("record_member_layer")).toContain(`Data freshness (today is ${memberToday})`);
      expect(promptOf("record_member_layer")).toContain(`Group's date (decides which events are past): ${groupToday}`);
    });

    it.each([
      ["stays in its phase", "Etc/GMT+12", "Pacific/Kiritimati", false],
      ["moves to its next phase", "Pacific/Kiritimati", "Etc/GMT+12", true],
    ])("the group %s by the leader's date, whatever the member's", async (_, leaderZone, memberZone, advances) => {
      await seedGroup("g17", ["a", "b"]);
      await seedMember("a", "a", "g17");
      await seedMember("b", "b", "g17");
      const fixture = FIXTURES.record_group_program as { roadmap: Array<Record<string, unknown>> };
      const base = { ...fixture.roadmap[0], endDate: "2026-09-15" };
      const build = { ...base, phase: "Build", startDate: "2026-09-16", endDate: "2026-11-28" };
      mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) =>
        params.toolName === "record_group_program" ? { ...fixture, roadmap: [base, build] } : defaultFixtureResponse(params));
      vi.setSystemTime(PINNED_NOW);
      await runGenerateProgram("a");
      vi.setSystemTime(LATE_MORNING_UTC);
      await db.doc("users/a/state/summary").update({ timeZone: leaderZone });
      await db.doc("users/b/state/summary").update({ timeZone: memberZone });
      mockExtractStructuredJson.mockClear();

      await runGenerateProgram("b");

      expect(promptOf("record_group_program") !== undefined).toBe(advances);
      const active = (await db.collection("groups/g17/programs").where("status", "==", "active").get()).docs[0];
      expect(active.data().currentPhaseIndex).toBe(advances ? 1 : 0);
    });

    it("starts a phase moved to early on the group's date", async () => {
      await seedGroup("g17", ["a", "b"]);
      await seedMember("a", "a", "g17");
      await seedMember("b", "b", "g17");
      const fixture = FIXTURES.record_group_program as { roadmap: Array<Record<string, unknown>> };
      const base = { ...fixture.roadmap[0], endDate: "2026-09-19" };
      const build = { ...base, phase: "Build", startDate: "2026-09-20", endDate: "2026-11-28" };
      mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) =>
        params.toolName === "record_group_program" ? { ...fixture, roadmap: [base, build] } : defaultFixtureResponse(params));
      vi.setSystemTime(PINNED_NOW);
      await runGenerateProgram("a");
      vi.setSystemTime(LATE_MORNING_UTC);
      await db.doc("users/a/state/summary").update({ timeZone: "Etc/GMT+12" });
      await db.doc("users/b/state/summary").update({ timeZone: "Pacific/Kiritimati" });

      await runGenerateProgram("b", { force: true });

      const active = (await db.collection("groups/g17/programs").where("status", "==", "active").get()).docs[0];
      expect(active.data().roadmap[0].endDate).toBe("2026-09-13");
      expect(active.data().roadmap[1].startDate).toBe("2026-09-14");
    });

    it("counts an event's weeks out from the group's date", async () => {
      await seedGroup("g17", ["a", "b"], { events: [{ name: "Race", date: "2026-09-26" }] });
      await seedMember("a", "a", "g17");
      await seedMember("b", "b", "g17");
      await db.doc("users/a/state/summary").update({ timeZone: "Pacific/Kiritimati" });

      await runGenerateProgram("b");

      const active = (await db.collection("groups/g17/programs").where("status", "==", "active").get()).docs[0];
      expect(active.data().events[0].weeksOut).toBe("~1 weeks");
    });
  });
});

describe("easy days after a group's tune-up race", () => {
  it("lays easy days over the shared week and puts them back in code, with no extra AI calls", async () => {
    const fixture = FIXTURES.record_group_program as { roadmap: Array<Record<string, unknown>> };
    const build = { ...fixture.roadmap[0], phase: "Marathon Build", startDate: "2026-08-11", endDate: "2026-11-29" };
    await seedGroup("ge", ["a", "b"], { events: [{ name: "Half", date: "2026-09-12" }, { name: "Marathon", date: "2026-11-29" }] });
    await seedMember("a", "a", "ge");
    await seedMember("b", "b", "ge");
    await db.doc("users/a/state/summary").update({ wellness: { ctl: 12, atl: 10, tsb: 2, asOf: "2026-09-14" } });
    await db.doc("users/a/activities/race").set({ date: "2026-09-12", type: "Run", training_load: 82, duration_s: 5400 });
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) =>
      params.toolName === "record_group_program" ? { ...fixture, roadmap: [build] } : defaultFixtureResponse(params));
    const activeShared = async () => (await db.collection("groups/ge/programs").where("status", "==", "active").get()).docs[0].data();
    const easyLabels = new Set(["Easy aerobic + mobility", "Mobility + light technique"]);
    const toolNames = () => mockExtractStructuredJson.mock.calls.map(([p]) => p.toolName);

    try {
      vi.setSystemTime(new Date("2026-09-10T00:00:00Z"));
      await runGenerateProgram("a");
      const before = await activeShared();
      vi.setSystemTime(PINNED_NOW);
      mockExtractStructuredJson.mockClear();

      await runGenerateProgram("b");

      expect(toolNames()).toEqual(["record_member_layer"]);
      const shared = await activeShared();
      expect(shared.easyDays.weekdays).toEqual(["Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);
      for (const s of shared.sessions.filter((s: { day: string }) => shared.easyDays.weekdays.includes(s.day))) {
        expect(easyLabels.has(s.label) || s.label.endsWith("(easy)")).toBe(true);
      }
      expect(shared.running.pacesNote).toContain("Easy days after Half, until Sat 19 Sep.");
      expect((await db.doc("groups/ge/members/b").get()).data()?.changeSummary?.[0]).toBe("Easy days after Half, until Sat 19 Sep.");
      const skeletonLine = mockExtractStructuredJson.mock.calls[0][0].userText.split("match days/exercise names exactly):\n")[1].split("\n")[0];
      const skeletonNames = JSON.parse(skeletonLine).map((s: { exercises: Array<{ name: string }> }) => s.exercises.map((e) => e.name));
      expect(skeletonNames).toEqual(before.sessions.map((s: { exercises: Array<{ name: string }> }) => s.exercises.map((e) => e.name)));

      vi.setSystemTime(new Date("2026-09-21T00:00:00Z"));
      mockExtractStructuredJson.mockClear();
      await runGenerateProgram("b");

      expect(toolNames()).toEqual(["record_member_layer"]);
      const restored = await activeShared();
      expect(restored).not.toHaveProperty("easyDays");
      expect(restored.sessions).toEqual(before.sessions);
      expect(restored.weeklyStructure).toEqual(before.weeklyStructure);
      expect(restored.running).toEqual(before.running);
    } finally {
      vi.setSystemTime(PINNED_NOW);
    }
  });

  it.each([
    ["a full redesign", async () => {
      await db.doc("groups/gr").update({ goal: "Race a faster marathon together" });
      return runGenerateProgram("b");
    }],
    ["a move to the next phase", () => runGenerateProgram("b", { force: true })],
    ["a rebuilt week", async () => {
      const ref = (await db.collection("groups/gr/programs").where("status", "==", "active").get()).docs[0].ref;
      const sessions = (await ref.get()).get("sessions") as Array<{ day: string }>;
      await ref.update({ sessions: sessions.map((s, i) => (i === 0 ? { ...s, day: "Day 1" } : s)) });
      return runGenerateProgram("b");
    }],
  ])("%s while the window is open lays easy days over the fresh shared week, not the stored originals", async (_, regenerate) => {
    const fixture = FIXTURES.record_group_program as {
      roadmap: Array<Record<string, unknown>>;
      sessions: Array<{ day: string; label: string; exercises: Array<{ name: string }> }>;
      running: { pacesNote: string };
    };
    const roadmap = [
      { ...fixture.roadmap[0], phase: "Marathon Build", startDate: "2026-08-11", endDate: "2026-10-20" },
      { ...fixture.roadmap[0], phase: "Marathon Peak", startDate: "2026-10-21", endDate: "2026-11-29" },
    ];
    const fresh = {
      ...fixture,
      roadmap,
      sessions: fixture.sessions.map((s) => (s.day === "Tuesday" ? { ...s, label: "Fresh conditioning", exercises: [{ ...s.exercises[0], name: "Ski Erg" }] } : s)),
      running: { ...fixture.running, pacesNote: "Fresh paces." },
    };
    let groupResponse: object = { ...fixture, roadmap };
    await seedGroup("gr", ["a", "b"], { events: [{ name: "Half", date: "2026-09-12" }, { name: "Marathon", date: "2026-11-29" }] });
    await seedMember("a", "a", "gr");
    await seedMember("b", "b", "gr");
    await db.doc("users/a/state/summary").update({ wellness: { ctl: 12, atl: 10, tsb: 2, asOf: "2026-09-14" } });
    await db.doc("users/a/activities/race").set({ date: "2026-09-12", type: "Run", training_load: 82, duration_s: 5400 });
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) =>
      params.toolName === "record_group_program" ? groupResponse : defaultFixtureResponse(params));
    const activeShared = async () => (await db.collection("groups/gr/programs").where("status", "==", "active").get()).docs[0].data();

    try {
      vi.setSystemTime(new Date("2026-09-10T00:00:00Z"));
      await runGenerateProgram("a");
      vi.setSystemTime(PINNED_NOW);
      await runGenerateProgram("b");
      expect((await activeShared()).easyDays.weekdays).toEqual(["Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);

      vi.setSystemTime(new Date("2026-09-17T00:00:00Z"));
      groupResponse = fresh;
      mockExtractStructuredJson.mockClear();
      await regenerate();

      expect(mockExtractStructuredJson.mock.calls.map(([p]) => p.toolName)).toEqual(["record_group_program", "record_member_layer"]);
      const shared = await activeShared();
      expect(shared.easyDays.weekdays).toEqual(["Thursday", "Friday", "Saturday"]);
      expect(shared.sessions.find((s: { day: string }) => s.day === "Tuesday")).toEqual(fresh.sessions[1]);
      expect(shared.easyDays.replaced.sessions).toEqual(fresh.sessions.filter((s) => ["Thursday", "Friday", "Saturday"].includes(s.day)));
      expect(weekWithoutEasyDays(shared as unknown as EasyWeek, shared.easyDays).sessions).toEqual(fresh.sessions);
      expect(shared.running.pacesNote).toBe(
        "Easy days after Half, until Sat 19 Sep. Zone 1–2, conversational effort. Keep it easy.\nFresh paces.");
      const skeletonLine = mockExtractStructuredJson.mock.calls[1][0].userText.split("match days/exercise names exactly):\n")[1].split("\n")[0];
      expect(JSON.parse(skeletonLine).map((s: { day: string; exercises: Array<{ name: string }> }) => [s.day, s.exercises.map((e) => e.name)]))
        .toEqual(fresh.sessions.map((s) => [s.day, s.exercises.map((e) => e.name)]));
    } finally {
      vi.setSystemTime(PINNED_NOW);
    }
  });

  it("keeps a member's hard load notes off a fixed session's easy day, and keeps them for when the day is back", async () => {
    const fixture = FIXTURES.record_group_program as { roadmap: Array<Record<string, unknown>>; sessions: Array<{ day: string; exercises: Array<Record<string, unknown>> }> };
    const build = { ...fixture.roadmap[0], phase: "Marathon Build", startDate: "2026-08-11", endDate: "2026-11-29" };
    const clubRun = (s: { day: string; exercises: Array<Record<string, unknown>> }) =>
      s.day === "Tuesday" ? { ...s, label: "Club run", exercises: [{ ...s.exercises[0], name: "Club run", reps: "60 min" }] } : s;
    const hardNote = "6x800m at 3:50/km";
    const layer = FIXTURES.record_member_layer as { sessionLoads: Array<{ day: string }> };
    await seedGroup("gf", ["a", "b"], {
      events: [{ name: "Half", date: "2026-09-12" }, { name: "Marathon", date: "2026-11-29" }],
      fixedSessions: [{ day: "Tuesday", activity: "Club run" }],
    });
    await seedMember("a", "a", "gf");
    await seedMember("b", "b", "gf");
    await db.doc("users/a/state/summary").update({ wellness: { ctl: 12, atl: 10, tsb: 2, asOf: "2026-09-14" } });
    await db.doc("users/a/activities/race").set({ date: "2026-09-12", type: "Run", training_load: 82, duration_s: 5400 });
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) => {
      if (params.toolName === "record_group_program") return { ...fixture, roadmap: [build], sessions: fixture.sessions.map(clubRun) };
      if (params.toolName === "record_member_layer") {
        return {
          ...(await defaultFixtureResponse(params) as object),
          sessionLoads: layer.sessionLoads.map((l) => (l.day === "Tuesday" ? { day: "Tuesday", exercises: [{ name: "Club run", load_note: hardNote }] } : l)),
        };
      }
      return defaultFixtureResponse(params);
    });
    const tuesday = (sessions: Array<{ day: string }>) => sessions.find((s) => s.day === "Tuesday") as unknown as { label: string; exercises: Array<{ load_note: string | null }> };

    try {
      vi.setSystemTime(new Date("2026-09-10T00:00:00Z"));
      await runGenerateProgram("a");
      vi.setSystemTime(PINNED_NOW);

      const during = await runGenerateProgram("b");

      expect(tuesday(during.sessions)).toMatchObject({ label: "Club run (easy)", exercises: [{ load_note: null }] });
      expect((await db.doc("groups/gf/members/b").get()).data()?.sessionLoads).toContainEqual(
        { day: "Tuesday", exercises: [{ name: "Club run", load_note: hardNote }] });

      vi.setSystemTime(new Date("2026-09-21T00:00:00Z"));
      const after = await runGenerateProgram("b");

      expect(tuesday(after.sessions)).toMatchObject({ label: "Club run", exercises: [{ load_note: hardNote }] });
    } finally {
      vi.setSystemTime(PINNED_NOW);
    }
  });

  it("doesn't roll the shared week back when another run changed its easy days while this one ran", async () => {
    const fixture = FIXTURES.record_group_program as { roadmap: Array<Record<string, unknown>> };
    const build = { ...fixture.roadmap[0], phase: "Marathon Build", startDate: "2026-08-11", endDate: "2026-11-29" };
    await seedGroup("gc", ["a", "b"], { events: [{ name: "Half", date: "2026-09-12" }, { name: "Marathon", date: "2026-11-29" }] });
    await seedMember("a", "a", "gc");
    await seedMember("b", "b", "gc");
    await db.doc("users/a/state/summary").update({ wellness: { ctl: 12, atl: 10, tsb: 2, asOf: "2026-09-14" } });
    await db.doc("users/a/activities/race").set({ date: "2026-09-12", type: "Run", training_load: 82, duration_s: 5400 });
    const activeShared = async () => (await db.collection("groups/gc/programs").where("status", "==", "active").get()).docs[0];
    let concurrentRun = false;
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) => {
      if (params.toolName === "record_member_layer" && concurrentRun) {
        await (await activeShared()).ref.update({ "easyDays.weekdays": ["Wednesday", "Thursday"] });
      }
      return params.toolName === "record_group_program" ? { ...fixture, roadmap: [build] } : defaultFixtureResponse(params);
    });

    try {
      vi.setSystemTime(new Date("2026-09-10T00:00:00Z"));
      await runGenerateProgram("a");
      vi.setSystemTime(PINNED_NOW);
      await runGenerateProgram("b");
      expect((await activeShared()).data().easyDays.weekdays).toEqual(["Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]);

      vi.setSystemTime(new Date("2026-09-17T00:00:00Z"));
      concurrentRun = true;
      await runGenerateProgram("b");

      expect((await activeShared()).data().easyDays.weekdays).toEqual(["Wednesday", "Thursday"]);
    } finally {
      vi.setSystemTime(PINNED_NOW);
    }
  });

  it.each([
    ["null", null],
    ["a string", "Tuesday"],
    ["an object", { Tuesday: true }],
  ])("keeps generating for a member when the stored easy-day weekdays are %s", async (_label, damagedWeekdays) => {
    const fixture = FIXTURES.record_group_program as { roadmap: Array<Record<string, unknown>> };
    const build = { ...fixture.roadmap[0], phase: "Marathon Build", startDate: "2026-08-11", endDate: "2026-11-29" };
    await seedGroup("gd", ["a", "b"], { events: [{ name: "Half", date: "2026-09-12" }, { name: "Marathon", date: "2026-11-29" }] });
    await seedMember("a", "a", "gd");
    await seedMember("b", "b", "gd");
    await db.doc("users/a/state/summary").update({ wellness: { ctl: 12, atl: 10, tsb: 2, asOf: "2026-09-14" } });
    await db.doc("users/a/activities/race").set({ date: "2026-09-12", type: "Run", training_load: 82, duration_s: 5400 });
    mockExtractStructuredJson.mockImplementation(async (params: { toolName: string }) =>
      params.toolName === "record_group_program" ? { ...fixture, roadmap: [build] } : defaultFixtureResponse(params));

    try {
      vi.setSystemTime(new Date("2026-09-10T00:00:00Z"));
      await runGenerateProgram("a");
      vi.setSystemTime(PINNED_NOW);
      await runGenerateProgram("b");
      const active = (await db.collection("groups/gd/programs").where("status", "==", "active").get()).docs[0];
      await active.ref.update({ "easyDays.weekdays": damagedWeekdays });

      const again = await runGenerateProgram("b");

      expect(again.sessions.length).toBeGreaterThan(0);
    } finally {
      vi.setSystemTime(PINNED_NOW);
    }
  });
});

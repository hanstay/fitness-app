// Emulator-backed: the background program-generation hand-off — what
// queueProgramGeneration writes on its placeholder, what
// onProgramGenerationRequested passes on to runGenerateProgram, and how the
// summary's generation status ends, including when generations overlap.
// Only the LLM boundary is mocked; runGenerateProgram is wrapped in a spy
// that calls through. Run via
// `firebase emulators:exec --only firestore --project demo-ci "npx vitest run test/programGenerationQueue.integration.test.ts"`
// — see functions/test/README.md.
import { vi, describe, it, expect, beforeEach } from "vitest";
import { Timestamp } from "firebase-admin/firestore";
import { getTestDb, clearFirestoreEmulator } from "./helpers/emulatorFirestore";
import { defaultFixtureResponse } from "./fixtures/llmFixtures";
import { runGenerateProgram } from "../src/generate/generateProgram";
import { queueProgramGeneration } from "../src/generate/queueProgramGeneration";
import { onProgramGenerationRequested } from "../src/generate/onProgramGenerationRequested";
import { sweepStaleGenerations } from "../src/generate/sweepStaleGenerations";
import { MAX_ACTIVE_NOTES } from "../src/lib/planFeedback";

vi.mock("../src/lib/claude", () => ({
  extractStructuredJson: vi.fn(defaultFixtureResponse),
  MODEL: "claude-sonnet-5-5",
}));
vi.mock("../src/generate/generateProgram", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/generate/generateProgram")>();
  return { ...actual, runGenerateProgram: vi.fn(actual.runGenerateProgram) };
});
const mockRunGenerateProgram = vi.mocked(runGenerateProgram);

const db = getTestDb();

type QueueRequest = Parameters<typeof queueProgramGeneration.run>[0];
type TriggerEvent = Parameters<typeof onProgramGenerationRequested.run>[0];

const athlete = {
  goal: "Get stronger", training_days_per_week: 4, session_length_minutes: 60,
  preferred_split: null, equipment: ["barbell"], events: [], fixed_sessions: [],
  injuries_constraints: "", current_lifts: [],
};

async function seedUser(uid: string, athleteFields: Record<string, unknown> = athlete, summary: Record<string, unknown> = {}) {
  await db.doc(`users/${uid}`).set({ uid, athlete: athleteFields });
  await db.doc(`users/${uid}/state/summary`).set({ activeProgramSource: "personal", ...summary });
}

const queue = (uid: string, data?: unknown) =>
  queueProgramGeneration.run({ auth: { uid }, data } as unknown as QueueRequest) as Promise<{ programId: string }>;

// Delivers the placeholder's write to the trigger the way Eventarc would.
async function eventFor(uid: string, programId: string) {
  const after = await db.doc(`users/${uid}/programs/${programId}`).get();
  return { params: { uid, programId }, data: { after } } as unknown as TriggerEvent;
}
const deliver = async (uid: string, programId: string) => onProgramGenerationRequested.run(await eventFor(uid, programId));
const programDocs = async (uid: string, status: string) =>
  (await db.collection(`users/${uid}/programs`).where("status", "==", status).get()).size;

const summaryOf = async (uid: string) => (await db.doc(`users/${uid}/state/summary`).get()).data();
const placeholderExists = async (uid: string, programId: string) =>
  (await db.doc(`users/${uid}/programs/${programId}`).get()).exists;
const forceOfLastRun = () => mockRunGenerateProgram.mock.lastCall?.[1]?.force;
const sweep = () => sweepStaleGenerations.run({} as Parameters<typeof sweepStaleGenerations.run>[0]);
const stallSummary = (uid: string) =>
  db.doc(`users/${uid}/state/summary`).update({ programGenerationStartedAt: Timestamp.fromMillis(Date.now() - 60 * 60 * 1000) });

beforeEach(async () => {
  await clearFirestoreEmulator();
  mockRunGenerateProgram.mockClear();
});

describe("queued program generation", () => {
  it("carries the check-in's force flag into runGenerateProgram, and commits the program with the end of the generation", async () => {
    await seedUser("u1");

    const { programId } = await queue("u1", { force: true });
    expect((await db.doc(`users/u1/programs/${programId}`).get()).data()?.request).toEqual({ force: true });

    await deliver("u1", programId);

    expect(mockRunGenerateProgram).toHaveBeenCalledWith("u1", expect.objectContaining({ force: true }));
    expect(await placeholderExists("u1", programId)).toBe(false);
    const active = await db.collection("users/u1/programs").where("status", "==", "active").get();
    const summary = await summaryOf("u1");
    expect(summary?.currentProgramId).toBe(active.docs[0].id);
    expect(summary).not.toHaveProperty("programGenerationStatus");
    expect(summary).not.toHaveProperty("programGenerationStartedAt");
  });

  it("runs without force when queued with no inputs (onboarding, dashboard)", async () => {
    await seedUser("u2");

    const { programId } = await queue("u2");
    await deliver("u2", programId);

    expect(forceOfLastRun()).toBe(false);
  });

  it("runs without force, and still settles, for a placeholder queued before inputs and ids were stored", async () => {
    await seedUser("u3", athlete, { programGenerationStatus: "generating" });
    await db.doc("users/u3/programs/old").set({ status: "generating" });

    await deliver("u3", "old");

    expect(forceOfLastRun()).toBe(false);
    expect(await summaryOf("u3")).not.toHaveProperty("programGenerationStatus");
  });

  it("records the check-in's follow-up answers before the update, passing over notes no longer waiting for one", async () => {
    await seedUser("u9");
    await db.doc("users/u9/feedbackNotes/a").set({ status: "open", worse: false });
    await db.doc("users/u9/feedbackNotes/b").set({ status: "resolved", announced: false });
    await db.doc("users/u9/feedbackNotes/c").set({ status: "done" });
    const { programId } = await queue("u9", { followUps: [
      { noteId: "a", outcome: "better" }, { noteId: "b", outcome: "worse" }, { noteId: "c", outcome: "still" },
    ] });
    expect((await db.doc(`users/u9/programs/${programId}`).get()).data()?.request).toEqual({ force: false });
    expect((await db.doc("users/u9/feedbackNotes/a").get()).data()).toMatchObject({ status: "resolved", announced: false, lastFollowUp: "better" });
    expect((await db.doc("users/u9/feedbackNotes/b").get()).data()).toMatchObject({ status: "open", worse: true, lastFollowUp: "worse" });
    expect((await db.doc("users/u9/feedbackNotes/c").get()).data()).toEqual({ status: "done" });
    // A malformed answer queues nothing.
    await expect(queue("u9", { followUps: [{ noteId: "a", outcome: "maybe" }] })).rejects.toMatchObject({ code: "invalid-argument" });
    expect(await programDocs("u9", "generating")).toBe(1);
  });

  it("lets follow-ups bring back a note when the same answers mark another better", async () => {
    await seedUser("u10");
    await db.doc("users/u10/feedbackNotes/a").set({ status: "resolved", announced: false });
    for (let i = 0; i < MAX_ACTIVE_NOTES; i++) await db.doc(`users/u10/feedbackNotes/o${i}`).set({ status: "open", worse: false });
    await expect(queue("u10", { followUps: [{ noteId: "a", outcome: "still" }] })).rejects.toMatchObject({ code: "resource-exhausted" });
    await queue("u10", { followUps: [{ noteId: "a", outcome: "still" }, { noteId: "o0", outcome: "better" }] });
    expect((await db.doc("users/u10/feedbackNotes/a").get()).get("status")).toBe("open");
    expect((await db.doc("users/u10/feedbackNotes/o0").get()).get("status")).toBe("resolved");
  });

  it("lets a group member without their own days/week queue an update", async () => {
    await seedUser("g1", {}, { activeProgramSource: "group", groupId: "grp" });

    await expect(queue("g1", { force: false })).resolves.toHaveProperty("programId");
  });

  it("still requires a personal training profile otherwise", async () => {
    await seedUser("u4", {});

    await expect(queue("u4")).rejects.toMatchObject({ code: "failed-precondition" });
  });

  it("records a failed generation on the summary", async () => {
    await seedUser("u5");
    mockRunGenerateProgram.mockRejectedValueOnce(new Error("model overloaded"));

    const { programId } = await queue("u5", { force: true });
    await deliver("u5", programId);

    const summary = await summaryOf("u5");
    expect(summary?.programGenerationStatus).toBe("error");
    expect(summary?.programGenerationError).toBe("model overloaded");
    expect(await placeholderExists("u5", programId)).toBe(false);
  });
});

describe("one generation at a time", () => {
  it("hands back the generation already in flight instead of queuing another", async () => {
    await seedUser("s1");
    const first = await queue("s1");

    await expect(queue("s1", { force: true })).resolves.toEqual(first);
    expect(await programDocs("s1", "generating")).toBe(1);
  });

  it("queues one generation for near-simultaneous requests", async () => {
    await seedUser("s2");

    const [a, b] = await Promise.all([queue("s2"), queue("s2")]);

    expect(a).toEqual(b);
    expect(await programDocs("s2", "generating")).toBe(1);
  }, 20_000);

  it("lets a new request replace a stalled generation", async () => {
    await seedUser("s3");
    const stalled = await queue("s3");
    await stallSummary("s3");

    const next = await queue("s3");

    expect(next.programId).not.toBe(stalled.programId);
    expect((await summaryOf("s3"))?.programGenerationId).toBe(next.programId);
  });

  it("carries the athlete's time zone to the run and remembers it", async () => {
    await seedUser("s4");

    const { programId } = await queue("s4", { timeZone: "Asia/Singapore" });
    expect((await db.doc(`users/s4/programs/${programId}`).get()).data()?.request).toEqual({ force: false, timeZone: "Asia/Singapore" });
    expect((await summaryOf("s4"))?.timeZone).toBe("Asia/Singapore");

    await deliver("s4", programId);
    expect(mockRunGenerateProgram).toHaveBeenCalledWith("s4", expect.objectContaining({ timeZone: "Asia/Singapore" }));
  });
});

describe("the athlete's time zone", () => {
  it.each([
    ["an unknown zone", "Mars/Olympus"],
    ["a non-string", 8],
    ["an overlong string", "x".repeat(65)],
    ["null", null],
  ])("ignores %s on the request, keeping the stored zone", async (_, timeZone) => {
    await seedUser("z1", athlete, { timeZone: "Asia/Singapore" });

    const { programId } = await queue("z1", { timeZone });

    expect((await db.doc(`users/z1/programs/${programId}`).get()).data()?.request).toEqual({ force: false });
    expect((await summaryOf("z1"))?.timeZone).toBe("Asia/Singapore");
    await deliver("z1", programId);
    expect(mockRunGenerateProgram.mock.lastCall?.[1]).not.toHaveProperty("timeZone");
  });

  it("stores no zone when the request's isn't valid and none was stored", async () => {
    await seedUser("z2");

    await queue("z2", { timeZone: "Mars/Olympus" });

    expect(await summaryOf("z2")).not.toHaveProperty("timeZone");
  });

  it("replaces the stored zone with a valid one from the request", async () => {
    await seedUser("z3", athlete, { timeZone: "Asia/Singapore" });

    await queue("z3", { timeZone: "europe/london" });

    expect((await summaryOf("z3"))?.timeZone).toBe("Europe/London");
  });
});

describe("a group member who loses the shared design", () => {
  it("ends their queued run with an error instead of leaving it generating", async () => {
    await db.doc("groups/grp").set({
      leaderUid: "lead", memberUids: ["lead", "m1"], name: "Test Group", goal: "Train together",
      events: [], daysPerWeek: 4, fixedSessions: [],
      programGenerationStatus: "generating", programGenerationStartedAt: Timestamp.now(), programGenerationId: "lead-run",
    });
    await seedUser("lead", athlete, { activeProgramSource: "group", groupId: "grp" });
    await seedUser("m1", athlete, { activeProgramSource: "group", groupId: "grp" });

    const { programId } = await queue("m1");
    await deliver("m1", programId);

    const summary = await summaryOf("m1");
    expect(summary?.programGenerationStatus).toBe("error");
    expect(summary?.programGenerationError).toBe("Another member is already updating your group's plan. Please update yours once it's ready.");
    expect(summary).not.toHaveProperty("programGenerationStartedAt");
    expect(await placeholderExists("m1", programId)).toBe(false);
    expect(await programDocs("m1", "generating")).toBe(0);
    expect((await db.doc("groups/grp").get()).get("programGenerationId")).toBe("lead-run");
    expect((await db.doc("groups/grp/members/m1").get()).exists).toBe(false);
  });
});

describe("overlapping generations", () => {
  it("an older generation finishing writes its program but leaves a newer one in flight", async () => {
    await seedUser("o1");
    const older = await queue("o1");
    await stallSummary("o1");
    const newer = await queue("o1");

    await deliver("o1", older.programId);
    expect(await placeholderExists("o1", older.programId)).toBe(false);
    const summary = await summaryOf("o1");
    expect(summary?.currentProgramId).toBeTruthy();
    expect(summary).toMatchObject({ programGenerationStatus: "generating", programGenerationId: newer.programId });

    await deliver("o1", newer.programId);
    expect(await summaryOf("o1")).not.toHaveProperty("programGenerationStatus");
  });

  it("an older generation failing doesn't mark a newer one as failed", async () => {
    await seedUser("o2");
    const older = await queue("o2");
    await stallSummary("o2");
    await queue("o2");
    mockRunGenerateProgram.mockRejectedValueOnce(new Error("model overloaded"));

    await deliver("o2", older.programId);

    const summary = await summaryOf("o2");
    expect(summary?.programGenerationStatus).toBe("generating");
    expect(summary).not.toHaveProperty("programGenerationError");
  });

  it("the stale sweep only fails the generation the summary is tracking", async () => {
    await seedUser("o3");
    const stalled = await queue("o3");
    const longAgo = Timestamp.fromMillis(Date.now() - 60 * 60 * 1000);
    await db.doc(`users/o3/programs/${stalled.programId}`).update({ createdAt: longAgo });
    await stallSummary("o3");
    await queue("o3");

    await sweep();

    expect(await placeholderExists("o3", stalled.programId)).toBe(false);
    expect((await summaryOf("o3"))?.programGenerationStatus).toBe("generating");

    // ...and does fail it once it's the latest one that stalled.
    const latest = await queue("o3");
    await db.doc(`users/o3/programs/${latest.programId}`).update({ createdAt: longAgo });
    await sweep();
    expect((await summaryOf("o3"))?.programGenerationStatus).toBe("error");
  });
});

// The generateProgram onCall (groups.html, older cached check-in pages).
describe("direct generation", () => {
  it("clears a status left over from an earlier queued run", async () => {
    await seedUser("d1", athlete, { programGenerationStatus: "error", programGenerationId: "old" });

    await runGenerateProgram("d1");

    expect(await summaryOf("d1")).not.toHaveProperty("programGenerationStatus");
  });

  it("clears a stalled generation's status", async () => {
    const longAgo = Timestamp.fromMillis(Date.now() - 60 * 60 * 1000);
    await seedUser("d2", athlete, { programGenerationStatus: "generating", programGenerationStartedAt: longAgo, programGenerationId: "old" });

    await runGenerateProgram("d2");

    expect(await summaryOf("d2")).not.toHaveProperty("programGenerationStatus");
  });

  it("leaves a queued generation that's still in flight alone", async () => {
    await seedUser("d3");
    const { programId } = await queue("d3");

    await runGenerateProgram("d3");

    expect(await summaryOf("d3")).toMatchObject({ programGenerationStatus: "generating", programGenerationId: programId });
  });

  it("ends a stalled queued run for good, so the sweep doesn't then fail it", async () => {
    await seedUser("d4");
    const { programId } = await queue("d4");
    const longAgo = Timestamp.fromMillis(Date.now() - 60 * 60 * 1000);
    await db.doc(`users/d4/programs/${programId}`).update({ createdAt: longAgo });
    await db.doc("users/d4/state/summary").update({ programGenerationStartedAt: longAgo });

    await runGenerateProgram("d4");
    await sweep();

    expect(await placeholderExists("d4", programId)).toBe(false);
    expect(await summaryOf("d4")).not.toHaveProperty("programGenerationStatus");
  });
});

describe("duplicate and concurrent runs", () => {
  it("a repeated delivery of the same event generates once", async () => {
    await seedUser("r1");
    const { programId } = await queue("r1");
    const event = await eventFor("r1", programId);

    await onProgramGenerationRequested.run(event);
    await onProgramGenerationRequested.run(event);

    expect(mockRunGenerateProgram).toHaveBeenCalledTimes(1);
    expect(await programDocs("r1", "active")).toBe(1);
  });

  it("two deliveries racing each other commit one program", async () => {
    await seedUser("r2");
    const { programId } = await queue("r2");
    const event = await eventFor("r2", programId);

    await Promise.all([onProgramGenerationRequested.run(event), onProgramGenerationRequested.run(event)]);

    expect((await db.collection("users/r2/programs").get()).size).toBe(1);
    expect(await programDocs("r2", "active")).toBe(1);
    // Contending transactions, as below: the emulator's lock waits can pass 5s.
  }, 20_000);

  it("two overlapping generations leave exactly one active program", async () => {
    await seedUser("r3");
    await runGenerateProgram("r3"); // an existing active program both runs archive
    const first = await queue("r3");
    await stallSummary("r3");
    const second = await queue("r3");

    await Promise.all([deliver("r3", first.programId), deliver("r3", second.programId)]);

    expect(await programDocs("r3", "active")).toBe(1);
    expect(await programDocs("r3", "archived")).toBe(2);
    // Both runs' transactions contend on the same docs, and the emulator's
    // lock waits and retries can take over vitest's 5s default.
  }, 20_000);
});

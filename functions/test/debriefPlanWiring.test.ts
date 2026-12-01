import { describe, it, expect } from "vitest";
import { decideRegen, phaseDates } from "../src/lib/programDecisions";
import * as afterRace from "../src/lib/afterRace";
import { plannedRecovery } from "../src/lib/afterRace";

const phase = (name: string, start: string, end: string) => ({ phase: name, ...phaseDates(start, end) });
const at = (day: string) => new Date(`${day}T04:00:00Z`);

describe("a structural change while inside Recover & Reset", () => {
  const recovering = [phase("Build", "2026-10-01", "2026-11-14"), phase("Taper", "2026-11-15", "2026-11-29"), phase("Recover & Reset", "2026-11-30", "2026-12-06")];
  const decide = (day: string, extra: Partial<Parameters<typeof decideRegen>[0]> = {}) => decideRegen({
    hasActiveProgram: true, structuralChange: true, force: false, weekReadable: true, now: at(day),
    state: { roadmap: recovering, currentPhaseIndex: 2, blockStartedAtMs: Date.parse("2026-11-30T00:00:00Z") },
    ...extra,
  });

  it.each(["2026-11-30", "2026-12-03", "2026-12-06"])("keeps the recovery on %s instead of redesigning", (day) => {
    const d = decide(day);
    expect(d.mode).toBe("incremental");
    expect(d.targetPhaseIndex).toBe(2);
  });

  it("rebuilds the recovery week, not a redesign, when the stored week isn't readable", () => {
    expect(decide("2026-12-03", { weekReadable: false }).mode).toBe("rebuild");
  });

  it("does the full build the day after recovery ends", () => {
    expect(decide("2026-12-07").mode).toBe("full");
  });

  it("does the full build the day after a recovery shortened by a new event", () => {
    const shortened = [...recovering.slice(0, 2), phase("Recover & Reset", "2026-11-30", "2026-12-02")];
    const state = { roadmap: shortened, currentPhaseIndex: 2, blockStartedAtMs: Date.parse("2026-11-30T00:00:00Z") };
    expect(decide("2026-12-02", { state }).mode).toBe("incremental");
    expect(decide("2026-12-03", { state }).mode).toBe("full");
  });

  it("still redesigns on a structural change in any other phase", () => {
    const building = [phase("Build", "2026-10-01", "2026-12-20")];
    const d = decide("2026-11-10", { state: { roadmap: building, currentPhaseIndex: 0, blockStartedAtMs: Date.parse("2026-10-01T00:00:00Z") } });
    expect(d.mode).toBe("full");
  });

  it("is unchanged without a structural change", () => {
    expect(decide("2026-12-03", { structuralChange: false }).mode).toBe("incremental");
  });
});

describe("plannedRecovery, the length the first Recover & Reset build uses", () => {
  const lastDay = "2026-11-29";
  const answer = (outcome: string, body: string) => ({ outcome, body }) as never;
  const plan = (answers: unknown[], over: Record<string, unknown> = {}) => plannedRecovery({
    lastDay, phaseEnd: "2026-12-06", stored: null, answers: answers as never, today: "2026-12-01", events: [], programId: "p1", ...over,
  });

  it("is the base length with no answers, and with an answer that changes nothing", () => {
    expect(plan([])).toMatchObject({ baseDays: 7, baseEnd: "2026-12-06", adjustDays: 0, appliedEnd: "2026-12-06", programId: "p1" });
    expect(plan([answer("asHoped", "sore")]).appliedEnd).toBe("2026-12-06");
  });

  it.each([
    ["fresh takes 2 days off", [answer("better", "fresh")], "2026-12-04"],
    ["hurts adds 3", [answer("asHoped", "hurts")], "2026-12-09"],
    ["didNotFinish adds 3", [answer("didNotFinish", "sore")], "2026-12-09"],
    ["the most careful answer wins in a group", [answer("better", "fresh"), answer("asHoped", "hurts")], "2026-12-09"],
    ["fresh counts only when everyone who answered said fresh", [answer("better", "fresh"), answer("asHoped", "sore")], "2026-12-06"],
    ["everyone fresh takes 2 days off", [answer("better", "fresh"), answer("better", "fresh")], "2026-12-04"],
  ])("%s", (_, answers, end) => {
    expect(plan(answers).appliedEnd).toBe(end);
  });

  it("keeps the length between 3 and 21 days", () => {
    expect(plan([answer("better", "fresh")], { phaseEnd: "2026-12-02" }).appliedEnd).toBe("2026-12-02");
    expect(plan([answer("asHoped", "hurts")], { phaseEnd: "2026-12-19" }).appliedEnd).toBe("2026-12-20");
  });

  it("stops before the next event's lead-up", () => {
    const events = [{ name: "Spring 10k", date: "2026-12-17" }];
    expect(plan([answer("asHoped", "hurts")], { events }).appliedEnd).toBe("2026-12-02");
  });

  it("ends a didNotRace recovery today in the athlete's own day, 3 easy days with hurts", () => {
    expect(plan([answer("didNotRace", "fresh")]).appliedEnd).toBe("2026-12-01");
    expect(plan([answer("didNotRace", "hurts")]).appliedEnd).toBe("2026-12-03");
    expect(plan([answer("didNotRace", "fresh")], { today: "2026-11-29" }).appliedEnd).toBe("2026-11-30");
  });

  it("keeps the first base length when recomputed, so edits don't stack", () => {
    const stored = { baseDays: 7, baseEnd: "2026-12-06" };
    expect(plan([answer("asHoped", "hurts")], { stored, phaseEnd: "2026-12-09" }).appliedEnd).toBe("2026-12-09");
  });
});

describe("the injury note label", () => {
  it("is exported so the prompt and its tests share one wording", () => {
    const label = (afterRace as unknown as { INJURY_NOTE_LABEL?: unknown }).INJURY_NOTE_LABEL;
    expect(typeof label).toBe("string");
    expect(label).not.toBe("");
  });
});

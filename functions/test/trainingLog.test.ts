import { describe, it, expect } from "vitest";
import {
  exercisesMatch, formatRecentLog, weeklySessionCounts, formatBestSetsByMonth,
  buildExerciseVocabulary, formatPrescription, hrZoneLabel, formatHrZoneLegend,
} from "../src/lib/trainingLog";
import type { StrengthSession, HevySet } from "../src/lib/hevyDerivedData";

const set = (weight_kg: number | null, reps: number | null, extra: Partial<HevySet> = {}): HevySet => ({
  index: 0, type: "normal", weight_kg, reps, distance_km: null, duration_seconds: null, rpe: null, ...extra,
});

const session = (date: string, title: string, exercises: Array<[string, HevySet[]]>): StrengthSession => ({
  id: `${date}-${title}`, date, title, start_time: `${date} 07:00`, end_time: `${date} 08:00`, source: "hevy",
  exercises: exercises.map(([name, sets]) => ({ name, sets })),
});

describe("exercisesMatch", () => {
  it.each([
    ["Barbell Squat", "Squat (Barbell)"],
    ["Back Squat", "Squat (Barbell)"],
    ["Bench Press", "Bench Press (Barbell)"],
    ["RDL (Dumbbell)", "Romanian Deadlift (Dumbbell)"],
    ["DB Row", "Dumbbell Row"],
    ["Pull-ups", "Pull Up"],
    ["Wall Balls", "Wall Ball"],
    ["squat (barbell)", "Squat (Barbell)"],
  ])("matches %s ↔ %s", (a, b) => {
    expect(exercisesMatch(a, b)).toBe(true);
    expect(exercisesMatch(b, a)).toBe(true);
  });

  it.each([
    ["Squat (Barbell)", "Split Squat (Dumbbell)"],
    ["Front Squat (Barbell)", "Squat (Barbell)"],
    ["Deadlift (Barbell)", "Romanian Deadlift (Barbell)"],
    ["Bench Press (Barbell)", "Incline Bench Press (Barbell)"],
    ["Barbell", "Squat (Barbell)"],
  ])("does not match %s ↔ %s", (a, b) => {
    expect(exercisesMatch(a, b)).toBe(false);
  });
});

describe("formatRecentLog", () => {
  const sessions = [
    session("2026-09-24", "Legs", [
      ["Squat (Barbell)", [set(60, 5, { type: "warmup" }), set(100, 5, { rpe: 8 }), set(100, 5, { rpe: 8 }), set(100, 4, { rpe: 9.5 })]],
      ["Pull Up", [set(null, 8), set(null, 7)]],
    ]),
    session("2026-09-20", "Upper", [["Bench Press (Barbell)", [set(80, 6), set(80, 6)]]]),
    session("2026-08-01", "Old", [["Bench Press (Barbell)", [set(70, 6)]]]),
  ];

  it("lists working sets oldest first, omits warm-ups and sessions outside the window, collapses repeats", () => {
    expect(formatRecentLog(sessions, "2026-09-27", 28)).toBe([
      `- 2026-09-20 "Upper": Bench Press (Barbell): 80kg×6 ×2`,
      `- 2026-09-24 "Legs": Squat (Barbell): 100kg×5 (RPE 8) ×2, 100kg×4 (RPE 9.5); Pull Up: 8 reps, 7 reps`,
    ].join("\n"));
  });

  it("says so when nothing was logged in the window", () => {
    expect(formatRecentLog(sessions, "2026-12-01", 28)).toBe("No Hevy sessions logged in the last 28 days.");
  });

  const logOf = (sets: HevySet[]) =>
    formatRecentLog([session("2026-09-24", "Conditioning", [["Run", sets]])], "2026-09-27", 28);

  it.each<[string, HevySet, string]>([
    ["distance and time", set(null, null, { distance_km: 1, duration_seconds: 270 }), "1000m in 4:30"],
    ["weight, distance and time", set(153, null, { distance_km: 0.04, duration_seconds: 70 }), "153kg 40m in 1:10"],
    ["time under a minute", set(null, null, { duration_seconds: 45 }), "45s"],
    ["weighted time under a minute", set(20, null, { duration_seconds: 45 }), "20kg 45s"],
    ["time of a minute or more", set(null, null, { duration_seconds: 90 }), "1:30"],
    ["time rounding up to a whole minute", set(null, null, { distance_km: 0.2, duration_seconds: 59.6 }), "200m in 1:00"],
    ["time-only rounding up to a whole minute", set(null, null, { duration_seconds: 59.6 }), "1:00"],
    ["time of exactly a minute", set(null, null, { duration_seconds: 60 }), "1:00"],
    ["time of an hour or more", set(null, null, { duration_seconds: 3725 }), "1:02:05"],
    ["time of exactly an hour", set(null, null, { duration_seconds: 3600 }), "1:00:00"],
    ["distance with zero time", set(null, null, { distance_km: 1, duration_seconds: 0 }), "1000m"],
    ["short distance only", set(null, null, { distance_km: 0.4 }), "400m"],
    ["weight, distance and time under a minute", set(153, null, { distance_km: 0.04, duration_seconds: 45 }), "153kg 40m in 45s"],
    ["distance only", set(null, null, { distance_km: 5 }), "5000m"],
    ["weight and distance", set(153, null, { distance_km: 0.04 }), "153kg 40m"],
    ["weight and reps", set(100, 5), "100kg×5"],
    ["reps only", set(null, 8), "8 reps"],
  ])("formats %s", (_label, s, expected) => {
    expect(logOf([s])).toBe(`- 2026-09-24 "Conditioning": Run: ${expected}`);
  });

  it("collapses identical timed sets and keeps different times apart", () => {
    const run = (seconds: number) => set(null, null, { distance_km: 1, duration_seconds: seconds });
    expect(logOf([run(270), run(270), run(271)])).toBe(`- 2026-09-24 "Conditioning": Run: 1000m in 4:30 ×2, 1000m in 4:31`);
  });
});

describe("weeklySessionCounts", () => {
  it("counts sessions per trailing 7-day window, most recent first", () => {
    const s = ["2026-09-26", "2026-09-24", "2026-09-19", "2026-09-06"].map((d) => session(d, "x", []));
    expect(weeklySessionCounts(s, "2026-09-27", 4)).toEqual([2, 1, 0, 1]);
  });
});

describe("formatBestSetsByMonth", () => {
  it("shows the actual best set per month, ranked by estimated 1RM rather than raw weight", () => {
    const s = [
      session("2026-08-05", "a", [["Squat (Barbell)", [set(100, 1), set(90, 8)]]]),
      session("2026-09-10", "b", [["Squat (Barbell)", [set(95, 8, { rpe: 8 })]]]),
    ];
    expect(formatBestSetsByMonth(s, "2026-09-27")).toBe("- Squat (Barbell): 2026-08 90kg×8, 2026-09 95kg×8 @RPE 8");
  });

  it("skips lifts logged only once and unloaded exercises", () => {
    const s = [session("2026-09-10", "b", [["Squat (Barbell)", [set(95, 8)]], ["Pull Up", [set(null, 8)]]])];
    expect(formatBestSetsByMonth(s, "2026-09-27")).toBe("");
  });
});

describe("buildExerciseVocabulary", () => {
  it("lists recently logged names, most used first", () => {
    const s = [
      session("2026-09-24", "a", [["Squat (Barbell)", [set(100, 5)]], ["Wall Ball", [set(9, 20)]]]),
      session("2026-09-20", "b", [["Squat (Barbell)", [set(100, 5)]]]),
      session("2026-03-01", "c", [["Leg Press (Machine)", [set(200, 10)]]]),
    ];
    expect(buildExerciseVocabulary(s, "2026-09-27")).toEqual([
      { name: "Squat (Barbell)", sessions: 2, last: "2026-09-24" },
      { name: "Wall Ball", sessions: 1, last: "2026-09-24" },
    ]);
  });
});

describe("formatPrescription", () => {
  it("renders the prescribed week compactly", () => {
    expect(formatPrescription({
      title: "Hybrid Build",
      createdAtDate: "2026-09-20",
      weeklyStructure: [{ day: "Monday", focus: "Lower" }, { day: "Tuesday", focus: "Rest" }],
      sessions: [{
        day: "Monday", label: "Lower A",
        exercises: [
          { name: "Squat (Barbell)", sets: 4, reps: "5", rir: "2", load_note: "~100kg" },
          { name: "Zone-2 run", sets: 1, reps: "30 min", rir: "n/a", load_note: null },
        ],
      }],
    })).toBe([
      `Plan: "Hybrid Build", active since 2026-09-20`,
      `Week: Monday Lower · Tuesday Rest`,
      `- Monday "Lower A": Squat (Barbell) 4×5 RIR 2 [~100kg]; Zone-2 run 1×30 min`,
    ].join("\n"));
  });

  it("handles no plan", () => {
    expect(formatPrescription(null)).toBe("No current plan to compare against.");
  });
});

describe("hrZoneLabel", () => {
  const zones = [157, 167, 176, 186, 191, 197, 206];

  it.each([
    [150, "Z1"],
    [157, "Z1"],
    [158, "Z2"],
    [167, "Z2"],
    [172, "Z3"],
    [206, "Z7"],
    [220, "Z7"],
  ])("labels avg HR %d as %s", (hr, label) => {
    expect(hrZoneLabel(hr, zones)).toBe(label);
  });

  it("returns null when hrZones is missing or empty", () => {
    expect(hrZoneLabel(160, null)).toBeNull();
    expect(hrZoneLabel(160, undefined)).toBeNull();
    expect(hrZoneLabel(160, [])).toBeNull();
  });

  it("returns null when avgHr is missing", () => {
    expect(hrZoneLabel(null, zones)).toBeNull();
    expect(hrZoneLabel(undefined, zones)).toBeNull();
  });
});

describe("formatHrZoneLegend", () => {
  it("formats a 7-zone boundary array with an open bottom and top zone", () => {
    expect(formatHrZoneLegend([157, 167, 176, 186, 191, 197, 206])).toBe(
      "HR zones (bpm, per most recent activity): Z1 ≤157, Z2 158-167, Z3 168-176, Z4 177-186, Z5 187-191, Z6 192-197, Z7 198+"
    );
  });

  it("works with fewer than 7 zones", () => {
    expect(formatHrZoneLegend([157, 167, 176])).toBe(
      "HR zones (bpm, per most recent activity): Z1 ≤157, Z2 158-167, Z3 168+"
    );
  });
});

import { describe, it, expect } from "vitest";
import {
  recoveryLengthDays, recoveryLengthInput, eventActivity, recoveryWeek, recoveryProgram, RECOVERY_PHASE_NAME,
} from "../src/lib/recovery";
import { programSchema } from "../src/lib/schemas";

describe("recoveryLengthDays", () => {
  it("uses the event's load over CTL: load 82, CTL 12 is 7 days", () => {
    expect(recoveryLengthDays({ eventLoad: 82, ctl: 12 })).toBe(7);
  });

  it("falls back to duration when load or CTL is missing", () => {
    expect(recoveryLengthDays({ eventLoad: 82, ctl: 0, durationMinutes: 20 })).toBe(3);
    expect(recoveryLengthDays({ durationMinutes: 60 })).toBe(7);
    expect(recoveryLengthDays({ durationMinutes: 120 })).toBe(10);
    expect(recoveryLengthDays({ durationMinutes: 240 })).toBe(14);
    expect(recoveryLengthDays({ multiDay: true })).toBe(21);
  });

  it("defaults to 7 days with no load and no duration", () => {
    expect(recoveryLengthDays({})).toBe(7);
  });

  it("clamps to 3-21 days", () => {
    expect(recoveryLengthDays({ eventLoad: 400, ctl: 10 })).toBe(21);
    expect(recoveryLengthDays({ eventLoad: 10, ctl: 50 })).toBe(3);
  });

  it("ends before the lead-up to a next event", () => {
    expect(recoveryLengthDays({ eventLoad: 82, ctl: 12, daysToNextEvent: 60 })).toBe(7);
    expect(recoveryLengthDays({ eventLoad: 82, ctl: 12, daysToNextEvent: 20 })).toBe(5);
    expect(recoveryLengthDays({ eventLoad: 82, ctl: 12, daysToNextEvent: 10 })).toBe(0);
  });
});

describe("recoveryLengthInput", () => {
  it("prefers an entered finish time over the activity's moving time", () => {
    const input = recoveryLengthInput({
      event: { name: "Race", date: "2026-11-22", finishTimeMinutes: 100 },
      activity: { date: "2026-11-22", duration_s: 3600, training_load: null },
    });
    expect(input.durationMinutes).toBe(100);
  });

  it("reads a multi-day event from its end date, counting to the next event from its last day", () => {
    const input = recoveryLengthInput({
      event: { name: "Stage race", date: "2026-11-20", endDate: "2026-11-22" },
      activity: null,
      nextEventDate: "2027-01-01",
    });
    expect(input.multiDay).toBe(true);
    expect(input.daysToNextEvent).toBe(40);
  });
});

describe("eventActivity", () => {
  const race = { name: "Race", date: "2026-11-22" };
  const activities = [
    { date: "2026-11-22", training_load: 20, duration_s: 900 },
    { date: "2026-11-22", training_load: 82, duration_s: 4000 },
    { date: "2026-11-21", training_load: 200, duration_s: 9000 },
  ];

  it("picks the highest-load activity on the event's date", () => {
    expect(eventActivity(activities, race)?.training_load).toBe(82);
  });

  it("picks the longest when loads are missing", () => {
    const noLoads = [{ date: "2026-11-22", duration_s: 900 }, { date: "2026-11-22", duration_s: 4000 }];
    expect(eventActivity(noLoads, race)?.duration_s).toBe(4000);
  });

  it("is null with no activity that day", () => {
    expect(eventActivity(activities, { name: "Race", date: "2026-11-23" })).toBeNull();
  });
});

describe("recoveryWeek", () => {
  it("keeps fixed sessions on their day, marked easy, and fills the rest of the training days", () => {
    const week = recoveryWeek({ daysPerWeek: 4, sessionLengthMinutes: 60, fixedSessions: [{ day: "Tue", activity: "Hyrox class" }] });
    expect(week.weeklyStructure).toHaveLength(7);
    expect(week.sessions).toHaveLength(4);
    expect(week.sessions.find((s) => s.day === "Tuesday")?.label).toBe("Hyrox class (easy)");
    expect(week.weeklyStructure.filter((d) => d.focus === "Rest")).toHaveLength(3);
  });
});

describe("recoveryProgram", () => {
  it("adds Recover & Reset the day after the event, trims a last phase that ran past it, and is a valid program", () => {
    const program = recoveryProgram({
      event: { name: "Hyrox", date: "2026-11-22" },
      days: 7,
      previousRoadmap: [
        { phase: "Build", dates: "", startDate: "2026-10-01", endDate: "2026-11-10", focus: "f", lifting: "l", running: null, nutrition: null },
        { phase: "Taper & Peak", dates: "", startDate: "2026-11-11", endDate: "2026-11-24", focus: "f", lifting: "l", running: null, nutrition: null },
      ],
      events: [],
      schedule: { daysPerWeek: 3, sessionLengthMinutes: 45 },
    });
    expect(programSchema.safeParse(program).success).toBe(true);
    expect(program.roadmap[1].endDate).toBe("2026-11-22");
    expect(program.roadmap[2]).toMatchObject({ phase: RECOVERY_PHASE_NAME, startDate: "2026-11-23", endDate: "2026-11-29" });
  });

  it("starts recovery the day after a multi-day event's last day", () => {
    const program = recoveryProgram({
      event: { name: "Stage race", date: "2026-11-20", endDate: "2026-11-22" },
      days: 21,
      previousRoadmap: [{ phase: "Build", dates: "", startDate: "2026-10-01", endDate: "2026-11-22", focus: "f", lifting: "l", running: null, nutrition: null }],
      events: [],
      schedule: { daysPerWeek: 3 },
    });
    expect(program.roadmap[1]).toMatchObject({ startDate: "2026-11-23", endDate: "2026-12-13" });
  });
});

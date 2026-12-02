import { describe, it, expect } from "vitest";
import {
  recoveryLengthDays, recoveryLengthInput, eventActivity, recoveryWeek, recoveryProgram, RECOVERY_PHASE_NAME,
  withEasyDays, type Week,
} from "../src/lib/recovery";
import { easyWindow, easyDaysPlan, easyDaysChangeSummary, easyDaysWeek, sameEasyDays, sameEasyEvent, usableEasyDays, weekWithoutEasyDays } from "../src/lib/easyDays";
import { legacyEventKey } from "../src/lib/eventId";
import { programSchema } from "../src/lib/schemas";

describe("recoveryLengthDays", () => {
  it("uses the event's load over CTL: load 90, CTL 13 is 7 days", () => {
    expect(recoveryLengthDays({ eventLoad: 90, ctl: 13 })).toBe(7);
  });

  it("clamps to 3-21 days", () => {
    expect(recoveryLengthDays({ eventLoad: 400, ctl: 10 })).toBe(21);
    expect(recoveryLengthDays({ eventLoad: 10, ctl: 50 })).toBe(3);
  });

  it("ends before the lead-up to a next event", () => {
    expect(recoveryLengthDays({ eventLoad: 90, ctl: 13, daysToNextEvent: 60 })).toBe(7);
    expect(recoveryLengthDays({ eventLoad: 90, ctl: 13, daysToNextEvent: 20 })).toBe(5);
    expect(recoveryLengthDays({ eventLoad: 90, ctl: 13, daysToNextEvent: 10 })).toBe(0);
  });
});

describe("recoveryLengthDays duration fallback", () => {
  it.each([
    [29, 3],
    [30, 7],
    [90, 7],
    [91, 10],
    [180, 10],
    [181, 14],
  ])("%i minutes is %i days", (durationMinutes, days) => {
    expect(recoveryLengthDays({ durationMinutes })).toBe(days);
  });

  it.each([
    ["a multi-day event", { multiDay: true }, 21],
    ["a multi-day event with a short duration", { multiDay: true, durationMinutes: 20 }, 21],
    ["no load, CTL or duration", {}, 7],
    ["load with CTL 0 and no duration", { eventLoad: 90, ctl: 0 }, 7],
    ["load with CTL 0 and a 120-minute duration", { eventLoad: 90, ctl: 0, durationMinutes: 120 }, 10],
    ["CTL with no load and no duration", { ctl: 12 }, 7],
    ["CTL with no load and a 240-minute duration", { ctl: 12, eventLoad: null, durationMinutes: 240 }, 14],
    ["load 0 with CTL and a 20-minute duration", { eventLoad: 0, ctl: 12, durationMinutes: 20 }, 3],
  ])("%s is %i days", (_, input, days) => {
    expect(recoveryLengthDays(input)).toBe(days);
  });
});

describe("recoveryLengthDays clamp", () => {
  it.each([
    ["rounds load 24, CTL 10 to 2 and raises it to 3", 24, 10, 3],
    ["keeps load 36, CTL 12 at 3", 36, 12, 3],
    ["keeps load 252, CTL 12 at 21", 252, 12, 21],
    ["rounds load 215, CTL 10 to 22 and lowers it to 21", 215, 10, 21],
    ["rounds load 120, CTL 12 to 10", 120, 12, 10],
  ])("%s", (_, eventLoad, ctl, days) => {
    expect(recoveryLengthDays({ eventLoad, ctl })).toBe(days);
  });

  it.each([
    [16, 1],
    [15, 0],
    [18, 3],
  ])("caps recovery to end 15 days before a next event %i days out: %i days", (daysToNextEvent, days) => {
    expect(recoveryLengthDays({ eventLoad: 90, ctl: 13, daysToNextEvent })).toBe(days);
  });
});

describe("recoveryLengthInput", () => {
  it("prefers an entered finish time over the activity's time", () => {
    const input = recoveryLengthInput({
      event: { name: "Race", date: "2026-11-22", finishTimeMinutes: 100 },
      activity: { date: "2026-11-22", duration_s: 3600, elapsed_s: 4200, training_load: null },
    });
    expect(input.durationMinutes).toBe(100);
  });

  it("uses elapsed time over moving time, so standing time at stations counts", () => {
    const input = recoveryLengthInput({
      event: { name: "Hyrox", date: "2026-11-22" },
      activity: { date: "2026-11-22", duration_s: 4500, elapsed_s: 6000, training_load: null },
    });
    expect(input.durationMinutes).toBeCloseTo(100, 2);
    expect(recoveryLengthDays(input)).toBe(10);
    expect(recoveryLengthDays({ durationMinutes: 4500 / 60 })).toBe(7);
  });

  it("falls back to moving time for activities stored without elapsed time", () => {
    const input = recoveryLengthInput({
      event: { name: "Race", date: "2026-11-22" },
      activity: { date: "2026-11-22", duration_s: 4500, training_load: null },
    });
    expect(input.durationMinutes).toBeCloseTo(75, 2);
    expect(recoveryLengthDays(input)).toBe(7);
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
    { date: "2026-11-22", training_load: 90, duration_s: 4000 },
    { date: "2026-11-21", training_load: 200, duration_s: 9000 },
  ];

  it("picks the highest-load activity on the event's date", () => {
    expect(eventActivity(activities, race)?.training_load).toBe(90);
  });

  it("picks the longest when loads are missing", () => {
    const noLoads = [{ date: "2026-11-22", duration_s: 900 }, { date: "2026-11-22", duration_s: 4000 }];
    expect(eventActivity(noLoads, race)?.duration_s).toBe(4000);
  });

  it("measures the longest by elapsed time when it is stored", () => {
    const noLoads = [
      { date: "2026-11-22", duration_s: 4500, elapsed_s: 4600 },
      { date: "2026-11-22", duration_s: 4500, elapsed_s: 6000 },
    ];
    expect(eventActivity(noLoads, race)?.elapsed_s).toBe(6000);
  });

  it("is null with no activity that day", () => {
    expect(eventActivity(activities, { name: "Race", date: "2026-11-23" })).toBeNull();
  });
});

describe("eventActivity across an event's dates", () => {
  const stageRace = { name: "Stage race", date: "2026-11-20", endDate: "2026-11-22" };

  it("picks the highest load across a multi-day event's days, even over a longer activity", () => {
    const activities = [
      { date: "2026-11-20", training_load: 60, duration_s: 20000 },
      { date: "2026-11-22", training_load: 140, duration_s: 9000 },
      { date: "2026-11-21", training_load: 90, duration_s: 12000 },
    ];
    expect(eventActivity(activities, stageRace)).toEqual(activities[1]);
  });

  it("picks the longest moving time across the event's days when no activity has a load", () => {
    const activities = [
      { date: "2026-11-20", training_load: null, duration_s: 7000 },
      { date: "2026-11-21", training_load: 0, duration_s: 11000 },
      { date: "2026-11-22", duration_s: 9000 },
    ];
    expect(eventActivity(activities, stageRace)).toEqual(activities[1]);
  });

  it("prefers an activity with a load over a longer one without", () => {
    const activities = [
      { date: "2026-11-21", training_load: null, duration_s: 20000 },
      { date: "2026-11-21", training_load: 30, duration_s: 3000 },
    ];
    expect(eventActivity(activities, stageRace)).toEqual(activities[1]);
  });

  it.each([
    ["the day before the event", "2026-11-19"],
    ["the day after its last day", "2026-11-23"],
  ])("ignores an activity on %s", (_, date) => {
    const inRange = { date: "2026-11-21", training_load: 50, duration_s: 3600 };
    const outside = { date, training_load: 500, duration_s: 36000 };
    expect(eventActivity([outside, inRange], stageRace)).toEqual(inRange);
  });

  it("ignores an activity with no date and is null with nothing in range", () => {
    expect(eventActivity([{ date: null, training_load: 500, duration_s: 36000 }, { date: "2026-11-23", training_load: 10 }], stageRace)).toBeNull();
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

describe("easy days after a tune-up", () => {
  const exercise = { name: "Squat", sets: 5, reps: "5", rir: "2", rest_seconds: 180, load_note: "100kg", substitution_note: null };
  const coachWeek: Week = {
    weeklyStructure: [
      { day: "Monday", focus: "Intervals", note: null },
      { day: "Tuesday", focus: "Lower", note: null },
      { day: "Wednesday", focus: "Rest", note: null },
      { day: "Thursday", focus: "Upper", note: null },
      { day: "Friday", focus: "Rest", note: null },
      { day: "Saturday", focus: "Long run", note: null },
      { day: "Sunday", focus: "Rest", note: null },
    ],
    sessions: (["Monday", "Tuesday", "Thursday", "Saturday"] as const).map((day) => ({ day, label: `${day} hard`, focus_note: null, exercises: [exercise] })),
  };

  it("spans the days after the event's last day for its recovery length, and none with no room", () => {
    expect(easyWindow("2026-10-25", 9)).toEqual({ start: "2026-10-26", end: "2026-11-03" });
    expect(easyWindow("2026-10-25", 0)).toBeNull();
  });

  it("takes only the window's dates within the seven days from the week's start", () => {
    const window = { start: "2026-10-26", end: "2026-11-03" };
    const half = { name: "Half", date: "2026-10-25" };
    expect(easyDaysPlan(half, window, "2026-10-30")?.dates).toEqual(["2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"]);
    expect(easyDaysPlan(half, window, "2026-10-30")?.weekdays).toEqual(["Monday", "Tuesday", "Friday", "Saturday", "Sunday"]);
    expect(easyDaysPlan(half, window, "2026-11-04")).toBeNull();
  });

  it("replaces training on the easy days, keeps fixed sessions easy, and leaves the other days as the coach wrote them", () => {
    const week = withEasyDays(coachWeek, ["Monday", "Tuesday", "Wednesday"], {
      daysPerWeek: 4, sessionLengthMinutes: 60, fixedSessions: [{ day: "Tue", activity: "Hyrox class" }],
    });
    expect(week.sessions.map((s) => [s.day, s.label])).toEqual([
      ["Monday", "Easy aerobic + mobility"],
      ["Tuesday", "Hyrox class (easy)"],
      ["Thursday", "Thursday hard"],
      ["Saturday", "Saturday hard"],
    ]);
    expect(week.weeklyStructure.map((d) => d.focus)).toEqual([
      "Easy aerobic + mobility", "Hyrox class (easy)", "Rest", "Upper", "Rest", "Long run", "Rest",
    ]);
    expect(programSchema.shape.sessions.safeParse(week.sessions).success).toBe(true);
  });

  it.each([
    ["no replaced week", { replaced: undefined }],
    ["no replaced sessions", { replaced: { weeklyStructure: [] } }],
    ["replaced sessions that are not a list", { replaced: { weeklyStructure: [], sessions: "Monday hard" } }],
    ["no replaced structure", { replaced: { sessions: [] } }],
    ["weekdays that are not a list", { weekdays: "Monday" }],
    ["no window", { window: undefined }],
  ])("treats a stored record with %s as absent instead of throwing", (_, damage) => {
    const schedule = { daysPerWeek: 4, sessionLengthMinutes: 60 };
    const half = { name: "Half", date: "2026-10-25" };
    const entered = easyDaysWeek(coachWeek, null, easyDaysPlan(half, { start: "2026-10-26", end: "2026-10-28" }, "2026-10-26"), schedule);
    const damaged = { ...entered.easyDays, ...damage } as never;

    expect(usableEasyDays(damaged)).toBeNull();
    expect(weekWithoutEasyDays(entered.week, damaged)).toEqual(entered.week);
    expect(sameEasyDays(damaged, null)).toBe(true);
    expect(easyDaysWeek(entered.week, damaged, null, schedule)).toEqual({ week: entered.week, easyDays: null });
    const again = easyDaysWeek(coachWeek, damaged, easyDaysPlan(half, { start: "2026-10-26", end: "2026-10-28" }, "2026-10-26"), schedule);
    expect(again).toEqual(entered);
  });

  it("summarises the window in neutral words", () => {
    expect(easyDaysChangeSummary({ eventName: "Half Marathon", window: { start: "2026-12-01", end: "2026-12-10" } }))
      .toBe("Easy days after Half Marathon, until Thu 10 Dec.");
  });

  it("keeps the coach's days to put back, and puts each back in code as it leaves the window", () => {
    const schedule = { daysPerWeek: 4, sessionLengthMinutes: 60 };
    const half = { name: "Half", date: "2026-10-25" };
    const window = { start: "2026-10-26", end: "2026-10-28" };
    const running = { pacesNote: "Easy 6:00/km.", sessions: [] };
    const first = easyDaysWeek({ ...coachWeek, running }, null, easyDaysPlan(half, window, "2026-10-26"), schedule);
    expect(first.easyDays?.weekdays).toEqual(["Monday", "Tuesday", "Wednesday"]);
    expect(first.week.running?.pacesNote).toBe("Easy days after Half, until Wed 28 Oct. Zone 1–2, conversational effort. Keep it easy.\nEasy 6:00/km.");
    expect(weekWithoutEasyDays(first.week, first.easyDays).sessions).toEqual(coachWeek.sessions);

    const second = easyDaysWeek(first.week, first.easyDays, easyDaysPlan(half, window, "2026-10-28"), schedule);
    expect(second.easyDays?.weekdays).toEqual(["Wednesday"]);
    expect(second.week.sessions.map((s) => s.label)).toEqual(["Monday hard", "Tuesday hard", "Thursday hard", "Saturday hard"]);

    const after = easyDaysWeek(second.week, second.easyDays, null, schedule);
    expect(after.easyDays).toBeNull();
    expect(after.week).toEqual({ ...coachWeek, running });
  });

  it.each([
    ["a window over the whole week maps all seven days", { start: "2026-10-20", end: "2026-11-10" }, "2026-10-26",
      ["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01"],
      ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]],
    ["a window starting on the seventh day takes that day", { start: "2026-11-01", end: "2026-11-12" }, "2026-10-26",
      ["2026-11-01"], ["Sunday"]],
    ["a window ending on the seventh day takes every day up to it", { start: "2026-10-28", end: "2026-11-01" }, "2026-10-26",
      ["2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01"], ["Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]],
    ["a window from Thursday to next Tuesday wraps across the week end", { start: "2026-10-27", end: "2026-11-03" }, "2026-10-29",
      ["2026-10-29", "2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03"],
      ["Monday", "Tuesday", "Thursday", "Friday", "Saturday", "Sunday"]],
  ])("%s", (_, window, weekStart, dates, weekdays) => {
    const plan = easyDaysPlan({ name: "Half", date: "2026-10-25" }, window, weekStart);
    expect(plan?.dates).toEqual(dates);
    expect(plan?.weekdays).toEqual(weekdays);
  });

  it.each([
    ["ends the day before the week starts", { start: "2026-10-20", end: "2026-10-25" }],
    ["starts the day after the seventh day", { start: "2026-11-02", end: "2026-11-05" }],
  ])("has no easy days for a window that %s", (_, window) => {
    expect(easyDaysPlan({ name: "Half", date: "2026-10-25" }, window, "2026-10-26")).toBeNull();
  });

  it("makes a fixed session easy on a day the coach left as rest, and puts the rest day back after", () => {
    const schedule = { daysPerWeek: 4, sessionLengthMinutes: 60, fixedSessions: [{ day: "Wed", activity: "Hyrox class" }] };
    const window = { start: "2026-10-28", end: "2026-10-30" };
    const entered = easyDaysWeek(coachWeek, null, easyDaysPlan({ name: "Half", date: "2026-10-27" }, window, "2026-10-26"), schedule);
    expect(entered.week.sessions.map((s) => [s.day, s.label])).toEqual([
      ["Monday", "Monday hard"],
      ["Tuesday", "Tuesday hard"],
      ["Wednesday", "Hyrox class (easy)"],
      ["Thursday", "Easy aerobic + mobility"],
      ["Saturday", "Saturday hard"],
    ]);
    expect(entered.week.sessions[2].exercises).toEqual([expect.objectContaining({ name: "Hyrox class", reps: "60 min" })]);
    expect(entered.week.weeklyStructure.slice(2, 5)).toEqual([
      { day: "Wednesday", focus: "Hyrox class (easy)", note: "Your regular session, kept easy." },
      { day: "Thursday", focus: "Easy aerobic + mobility", note: "Zone 1–2, conversational effort. Keep it easy." },
      { day: "Friday", focus: "Rest", note: null },
    ]);
    expect(easyDaysWeek(entered.week, entered.easyDays, null, schedule).week).toEqual(coachWeek);
  });

  describe("easy days follow the event by id, not by its name", () => {
    const schedule = { daysPerWeek: 4, sessionLengthMinutes: 60 };
    const window = { start: "2026-10-26", end: "2026-10-29" };
    const ID = "0b6f7c1e-2a4d-4c8e-9f10-3a5b7c9d1e2f";
    const half = { id: ID, name: "Half", date: "2026-10-25" };
    const renamed = { ...half, name: "City Half Marathon" };
    const entered = easyDaysWeek(coachWeek, null, easyDaysPlan(half, window, "2026-10-26"), schedule);
    const legacy = (() => {
      const { eventId: _dropped, ...rest } = entered.easyDays as unknown as Record<string, unknown>;
      return rest as never;
    })();

    it("records the event's id, or its date-and-name key when it has none", () => {
      expect(easyDaysPlan(half, window, "2026-10-26")?.eventId).toBe(ID);
      expect(easyDaysPlan({ name: "Half", date: "2026-10-25" }, window, "2026-10-26")?.eventId)
        .toBe(legacyEventKey({ name: "Half", date: "2026-10-25" }));
      expect(entered.easyDays?.eventId).toBe(ID);
    });

    it("treats a renamed event as the same event", () => {
      expect(sameEasyEvent(entered.easyDays, renamed)).toBe(true);
    });

    it("treats another event with the same name and date as a different event", () => {
      expect(sameEasyEvent(entered.easyDays, { ...half, id: "1c7a8d2f-3b5e-4d9f-8a21-4b6c8dae2f30" })).toBe(false);
    });

    it("matches a record saved before ids by the event's date-and-name key, even after a rename", () => {
      const stamped = { id: legacyEventKey(half), name: "Half", date: half.date };
      expect(sameEasyEvent(legacy, stamped)).toBe(true);
      expect(sameEasyEvent(legacy, { ...stamped, name: "City Half Marathon" })).toBe(true);
      expect(sameEasyEvent(legacy, half)).toBe(false);
    });

    it("ignores a stored id that isn't a valid event id", () => {
      const bad = { ...(legacy as object), eventId: "../../x" } as never;
      expect(usableEasyDays(bad)).not.toBeNull();
      expect(sameEasyEvent(bad, { id: legacyEventKey(half), name: "Half", date: half.date })).toBe(true);
    });

    it("keeps the days through a rename and shows the new name", () => {
      const next = easyDaysWeek(entered.week, entered.easyDays, easyDaysPlan(renamed, window, "2026-10-28"), schedule);
      expect(next.easyDays?.eventName).toBe("City Half Marathon");
      expect(next.easyDays?.eventId).toBe(ID);
      expect(sameEasyDays(entered.easyDays, { ...entered.easyDays!, eventName: "Half" })).toBe(true);
      expect(sameEasyDays(entered.easyDays, { ...next.easyDays!, weekdays: entered.easyDays!.weekdays })).toBe(false);
      expect(weekWithoutEasyDays(next.week, next.easyDays)).toEqual(coachWeek);
    });
  });

  describe("easyDaysWeek as the window moves through the week", () => {
    const schedule = { daysPerWeek: 4, sessionLengthMinutes: 60 };
    const half = { name: "Half", date: "2026-10-25" };
    const halfWindow = { start: "2026-10-26", end: "2026-10-29" };
    const entered = easyDaysWeek(coachWeek, null, easyDaysPlan(half, halfWindow, "2026-10-26"), schedule);
    const noWednesday = { ...coachWeek, weeklyStructure: coachWeek.weeklyStructure.filter((d) => d.day !== "Wednesday") };

    it.each([
      ["entering the window lays easy sessions on its training days and keeps the coach's to put back", {
        week: coachWeek, stored: null, plan: easyDaysPlan(half, halfWindow, "2026-10-26"),
        event: "Half", weekdays: ["Monday", "Tuesday", "Wednesday", "Thursday"],
        sessions: ["Easy aerobic + mobility", "Mobility + light technique", "Easy aerobic + mobility", "Saturday hard"],
        replaced: ["Monday hard", "Tuesday hard", "Thursday hard"],
      }],
      ["partly leaving the window puts back the days that left and keeps the rest easy", {
        week: entered.week, stored: entered.easyDays, plan: easyDaysPlan(half, halfWindow, "2026-10-28"),
        event: "Half", weekdays: ["Wednesday", "Thursday"],
        sessions: ["Monday hard", "Tuesday hard", "Easy aerobic + mobility", "Saturday hard"],
        replaced: ["Thursday hard"],
      }],
      ["fully leaving the window puts every day back and stores nothing", {
        week: entered.week, stored: entered.easyDays, plan: easyDaysPlan(half, halfWindow, "2026-10-30"),
        event: null, weekdays: null,
        sessions: ["Monday hard", "Tuesday hard", "Thursday hard", "Saturday hard"],
        replaced: null,
      }],
      ["a record for another event puts its days back and keeps only the coach's sessions for the new event", {
        week: entered.week, stored: entered.easyDays,
        plan: easyDaysPlan({ name: "10k", date: "2026-10-27" }, { start: "2026-10-28", end: "2026-10-31" }, "2026-10-28"),
        event: "10k", weekdays: ["Wednesday", "Thursday", "Friday", "Saturday"],
        sessions: ["Monday hard", "Tuesday hard", "Easy aerobic + mobility", "Mobility + light technique"],
        replaced: ["Thursday hard", "Saturday hard"],
      }],
    ])("%s", (_, { week, stored, plan, event, weekdays, sessions, replaced }) => {
      const result = easyDaysWeek(week, stored, plan, schedule);
      expect(result.easyDays?.eventName ?? null).toBe(event);
      expect(result.easyDays?.weekdays ?? null).toEqual(weekdays);
      expect(result.week.sessions.map((s) => s.label)).toEqual(sessions);
      expect(result.easyDays?.replaced.sessions.map((s) => s.label) ?? null).toEqual(replaced);
      expect(weekWithoutEasyDays(result.week, result.easyDays)).toEqual(coachWeek);
    });

    it("leaves a day missing from the coach's week missing, in the window and after it", () => {
      const inside = easyDaysWeek(noWednesday, null, easyDaysPlan(half, halfWindow, "2026-10-26"), schedule);
      expect(inside.easyDays?.weekdays).toContain("Wednesday");
      expect(inside.easyDays?.replaced.weeklyStructure.map((d) => d.day)).toEqual(["Monday", "Tuesday", "Thursday"]);
      expect(inside.week.weeklyStructure.map((d) => d.day)).not.toContain("Wednesday");
      expect(inside.week.sessions.map((s) => s.day)).not.toContain("Wednesday");

      const after = easyDaysWeek(inside.week, inside.easyDays, null, schedule);
      expect(after.week).toEqual(noWednesday);
    });
  });
});

import { describe, it, expect, vi, afterEach } from "vitest";
import {
  shortDate, eventDates, formatFinishTime, parseFinishTime, debriefFields, debriefAnswers,
  afterRaceCards, basedOnLine, goalSaveFailure, debriefSaveFailure, failureMessage, debriefSections, debriefPageState, debriefWriteFailure, pastResultFor, pastEventLine, WRITE_DAYS,
  // @ts-expect-error: a browser module with no types
} from "../../public/js/after-race-view.js";
// @ts-expect-error: a browser module with no types
import * as afterRaceViewModule from "../../public/js/after-race-view.js";
import { AFTER_RACE_WINDOW_DAYS } from "../src/lib/afterRace";

const RACE = { key: "2026-11-29_abcdef1234", name: "City Doubles Race", date: "2026-11-29", endDate: null };

const view = (over: Record<string, unknown> = {}) => ({
  today: "2026-11-30",
  role: "solo",
  event: RACE,
  banner: null,
  debrief: null,
  recoveryEnd: "2026-12-06",
  nextGoal: { show: false, waiting: false },
  pastDebriefs: [],
  ...over,
});

describe("dates", () => {
  it("shows a date as day and month, the same in every time zone", () => {
    expect(shortDate("2026-11-29")).toBe("29 Nov");
    expect(shortDate("2026-01-01")).toBe("1 Jan");
    expect(shortDate("2026-11-29", { weekday: true })).toBe("Sun 29 Nov");
  });

  it("shows a multi-day event as a range", () => {
    expect(eventDates({ date: "2026-11-29", endDate: null })).toBe("29 Nov");
    expect(eventDates({ date: "2026-12-05", endDate: "2026-12-07" })).toBe("5 – 7 Dec");
    expect(eventDates({ date: "2026-11-30", endDate: "2026-12-02" })).toBe("30 Nov – 2 Dec");
    expect(eventDates({ date: "2026-12-05", endDate: "2026-12-05" })).toBe("5 Dec");
  });
});

describe("finish time", () => {
  it.each([
    [105, "1:45"],
    [48, "0:48"],
    [605, "10:05"],
    [null, null],
  ])("formats %s minutes as %s", (minutes, text) => {
    expect(formatFinishTime(minutes)).toBe(text);
  });

  it.each([
    ["1:45", 105],
    [" 1:45 ", 105],
    ["1:45:20", 105],
    ["1:45:40", 106],
    ["0:48", 48],
    ["95", 95],
    ["", null],
    ["   ", null],
  ])("reads %j as %s minutes", (text, minutes) => {
    expect(parseFinishTime(text)).toBe(minutes);
  });

  it.each(["abc", "1:75", "1:30:61", "0", "0:00", "-5", "1.5", "168:01"])("can't read %j", (text) => {
    expect(parseFinishTime(text)).toBeNaN();
  });

  it("reads back what it formats", () => {
    for (const minutes of [1, 48, 105, 605, 7 * 24 * 60]) expect(parseFinishTime(formatFinishTime(minutes))).toBe(minutes);
  });
});

describe("debriefFields", () => {
  it("asks for a finish time and what held you back when there was a finish", () => {
    for (const outcome of ["better", "asHoped", "tougher", undefined]) {
      expect(debriefFields(outcome)).toEqual({ finishTime: true, heldBack: true });
    }
  });

  it("asks what held you back, without a finish time, when you didn't finish", () => {
    expect(debriefFields("didNotFinish")).toEqual({ finishTime: false, heldBack: true });
  });

  it("asks neither when you didn't race", () => {
    expect(debriefFields("didNotRace")).toEqual({ finishTime: false, heldBack: false });
  });
});

describe("debriefAnswers", () => {
  const form = { outcome: "asHoped", finishTime: "1:58", heldBack: "", body: "sore", next: "keepFit" };

  it("is not ready until how it went, your body and what's next are picked", () => {
    expect(debriefAnswers({ ...form, outcome: "" })).toEqual({ ready: false });
    expect(debriefAnswers({ ...form, body: undefined })).toEqual({ ready: false });
    expect(debriefAnswers({ ...form, next: null })).toEqual({ ready: false });
  });

  it("sends every answer, with blanks as null", () => {
    expect(debriefAnswers(form)).toEqual({
      ready: true,
      answers: { outcome: "asHoped", finishTimeMinutes: 118, heldBack: null, body: "sore", next: "keepFit" },
    });
    expect(debriefAnswers({ ...form, finishTime: "" }).answers.finishTimeMinutes).toBeNull();
  });

  it("keeps the held-back text trimmed and at most 500 characters", () => {
    expect(debriefAnswers({ ...form, heldBack: "  Legs were heavy  " }).answers.heldBack).toBe("Legs were heavy");
    expect(debriefAnswers({ ...form, heldBack: "x".repeat(600) }).answers.heldBack).toHaveLength(500);
  });

  it("drops a finish time for didn't finish, and both fields for didn't race", () => {
    expect(debriefAnswers({ ...form, outcome: "didNotFinish", heldBack: "Calf cramp" }).answers)
      .toMatchObject({ finishTimeMinutes: null, heldBack: "Calf cramp" });
    expect(debriefAnswers({ ...form, outcome: "didNotRace", finishTime: "garbage", heldBack: "Calf cramp" }))
      .toEqual({ ready: true, answers: { outcome: "didNotRace", finishTimeMinutes: null, heldBack: null, body: "sore", next: "keepFit" } });
  });

  it("says how to write a finish time it can't read", () => {
    const out = debriefAnswers({ ...form, finishTime: "about 2 hours" });
    expect(out.ready).toBe(false);
    expect(out.error).toMatch(/1:45/);
  });
});

describe("afterRaceCards: the banner", () => {
  it("shows nothing with no event", () => {
    expect(afterRaceCards(view({ event: null, banner: null }))).toEqual({ banner: null, nextGoal: null });
  });

  it("shows nothing when the server sends no banner", () => {
    expect(afterRaceCards(view()).banner).toBeNull();
  });

  it("marks the race done when something was logged, naming what was logged", () => {
    const { banner } = afterRaceCards(view({ banner: { kind: "done", sources: ["Activities", "Workouts"] } }));
    expect(banner).toEqual({
      kind: "done",
      title: "City Doubles Race done",
      meta: "Sun 29 Nov · activities and workouts logged",
      actions: [{ label: "Do your race debrief", href: "debrief.html", primary: true }],
    });
  });

  it("names any number of logged kinds", () => {
    const meta = (sources: string[]) => afterRaceCards(view({ banner: { kind: "done", sources } })).banner.meta;
    expect(meta([])).toBe("Sun 29 Nov");
    expect(meta(["Workouts"])).toBe("Sun 29 Nov · workouts logged");
    expect(meta(["Activities"])).toBe("Sun 29 Nov · activities logged");
  });

  it("asks how it went when nothing was logged, with a way to say you didn't race", () => {
    const { banner } = afterRaceCards(view({ banner: { kind: "howDidItGo", sources: [] } }));
    expect(banner).toEqual({
      kind: "howDidItGo",
      title: "How did City Doubles Race go?",
      meta: "Sun 29 Nov",
      actions: [
        { label: "Do your debrief", href: "debrief.html", primary: true },
        { label: "Didn't race", href: "debrief.html?outcome=didNotRace", primary: false },
      ],
    });
  });

  it("shows a multi-day event's dates", () => {
    const event = { ...RACE, date: "2026-12-05", endDate: "2026-12-07" };
    expect(afterRaceCards(view({ event, banner: { kind: "howDidItGo", sources: [] } })).banner.meta).toBe("5 – 7 Dec");
  });
});

describe("afterRaceCards: the next goal", () => {
  it("asks a solo athlete for their next goal, with the recovery end", () => {
    const { nextGoal } = afterRaceCards(view({ nextGoal: { show: true, waiting: false } }));
    expect(nextGoal).toEqual({
      kind: "set",
      title: "Set your next goal",
      text: "City Doubles Race is done. You're on a recovery week until 6 Dec. Choose what the next block trains for.",
      picks: null,
      eventKey: RACE.key,
      minDate: "2026-12-01",
    });
  });

  it("asks the leader for the group's next goal, with everyone's picks", () => {
    const { nextGoal } = afterRaceCards(view({
      role: "leader",
      nextGoal: { show: true, waiting: false, picks: { anotherEvent: 2, keepFit: 0, takeBreak: 1, noAnswer: 0 } },
    }));
    expect(nextGoal).toMatchObject({
      kind: "set",
      title: "Set the group's next goal",
      text: "City Doubles Race is done. Your group is on a recovery week until 6 Dec. Choose what the next block trains for.",
      picks: "Group picks: Another event (2), Keep fit (0), Take a break (1)",
    });
  });

  it("counts members who haven't answered yet", () => {
    const { nextGoal } = afterRaceCards(view({
      role: "leader",
      nextGoal: { show: true, waiting: false, picks: { anotherEvent: 1, keepFit: 1, takeBreak: 0, noAnswer: 1 } },
    }));
    expect(nextGoal.picks).toBe("Group picks: Another event (1), Keep fit (1), Take a break (0), no answer yet (1)");
  });

  it("names no date before the recovery week is built", () => {
    const { nextGoal } = afterRaceCards(view({ recoveryEnd: null, nextGoal: { show: true, waiting: false } }));
    expect(nextGoal.text).toBe("City Doubles Race is done. Choose what the next block trains for.");
  });

  it("still asks after the debrief was skipped", () => {
    const { banner, nextGoal } = afterRaceCards(view({ debrief: { status: "skipped" }, nextGoal: { show: true, waiting: false } }));
    expect(banner).toBeNull();
    expect(nextGoal.kind).toBe("set");
  });

  it("tells a member who they're waiting on, with their own pick", () => {
    const { nextGoal } = afterRaceCards(view({
      role: "member", leaderName: "Alex", nextGoal: { show: false, waiting: true, myPick: "anotherEvent" },
    }));
    expect(nextGoal).toEqual({
      kind: "waiting",
      title: "Waiting on Alex for the next goal",
      text: "You told us \"Another event\". Until Alex picks one, keep to your recovery week.",
    });
  });

  it("leaves out the pick for a member who hasn't answered", () => {
    const { nextGoal } = afterRaceCards(view({
      role: "member", leaderName: "your group leader", nextGoal: { show: false, waiting: true },
    }));
    expect(nextGoal).toEqual({
      kind: "waiting",
      title: "Waiting on your group leader for the next goal",
      text: "Until your group leader picks one, keep to your recovery week.",
    });
  });

  it("shows nothing once a goal is set", () => {
    expect(afterRaceCards(view({ nextGoal: { show: false, waiting: false } })).nextGoal).toBeNull();
    expect(afterRaceCards(view({ role: "member", leaderName: "Alex", nextGoal: { show: false, waiting: false } })).nextGoal).toBeNull();
  });
});

describe("basedOnLine", () => {
  it("lists what the debrief rests on", () => {
    expect(basedOnLine(["Your answers", "Event-day activities", "Training load"]))
      .toBe("Based on: your answers, event-day activities, training load");
  });

  it("is empty with nothing to list", () => {
    expect(basedOnLine([])).toBeNull();
    expect(basedOnLine(undefined)).toBeNull();
  });
});

describe("goalSaveFailure", () => {
  const goalSaved = "Your plan is being updated right now. Your goal is saved. Try again once it's done to fit your easy days around it.";

  it("keeps the server's words, and reloads when the goal is already saved", () => {
    expect(goalSaveFailure({ code: "functions/failed-precondition", message: goalSaved })).toEqual({ message: goalSaved, saved: true });
  });

  it("shows validation and permission messages as they are", () => {
    expect(goalSaveFailure({ code: "functions/invalid-argument", message: "Pick a date that's still ahead." }))
      .toEqual({ message: "Pick a date that's still ahead.", saved: false });
    expect(goalSaveFailure({ code: "functions/permission-denied", message: "Only your group's leader can set the group's next goal." }))
      .toEqual({ message: "Only your group's leader can set the group's next goal.", saved: false });
  });

  it("does not call a missing race a saved goal", () => {
    expect(goalSaveFailure({ code: "functions/failed-precondition", message: "This race isn't in your plan any more. Reload the page." }).saved)
      .toBe(false);
  });

  it("falls back to plain words with no message", () => {
    expect(goalSaveFailure(new Error("")).message).toBe("Couldn't save your next goal. Try again in a minute.");
  });
});

describe("debriefSaveFailure", () => {
  const updating = "Your plan is being updated right now. Your answers are saved. Try again once it's done to change your easy days.";

  it("counts the answers as saved only when the server says they are", () => {
    expect(debriefSaveFailure({ code: "functions/failed-precondition", message: updating })).toEqual({ message: updating, saved: true });
    expect(debriefSaveFailure({ code: "functions/failed-precondition", message: "This race isn't in your plan any more. Reload the page." }))
      .toEqual({ message: "This race isn't in your plan any more. Reload the page.", saved: false });
    expect(debriefSaveFailure({ code: "functions/failed-precondition", message: "Your plan is being updated right now. Try again once it's done." }).saved).toBe(false);
  });

  it("does not count other errors as saved", () => {
    expect(debriefSaveFailure({ code: "functions/permission-denied", message: updating }).saved).toBe(false);
  });
});

describe("failureMessage", () => {
  const plain = "Something went wrong. Try again in a moment.";

  it("keeps a message the server wrote for the user", () => {
    expect(failureMessage({ code: "functions/invalid-argument", message: "Pick a finish time under 24 hours." })).toBe("Pick a finish time under 24 hours.");
  });

  it("replaces raw server errors with plain words", () => {
    for (const code of ["internal", "unavailable", "unknown", "deadline-exceeded"]) {
      expect(failureMessage({ code: `functions/${code}`, message: code })).toBe(plain);
    }
  });

  it("falls back when there is no message", () => {
    expect(failureMessage(new Error(""))).toBe(plain);
    expect(failureMessage(undefined)).toBe(plain);
  });
});

describe("debriefSections", () => {
  const sections = { result: "1:45, about right.", wentWell: "Pacing.", limitedYou: "Hills.", leadUp: "Rested." };

  it("lists the five sections in order", () => {
    expect(debriefSections({ sections, nextLine: "Recovery week until 6 Dec." })).toEqual([
      { title: "Result", text: "1:45, about right." },
      { title: "What went well", text: "Pacing." },
      { title: "What limited you", text: "Hills." },
      { title: "Lead-up", text: "Rested." },
      { title: "Next", text: "Recovery week until 6 Dec." },
    ]);
  });

  it("leaves out a lead-up with no data, and a missing next line", () => {
    expect(debriefSections({ sections: { ...sections, leadUp: null }, nextLine: null }).map((s: { title: string }) => s.title))
      .toEqual(["Result", "What went well", "What limited you"]);
  });
});

describe("debriefPageState", () => {
  const answers = { outcome: "asHoped", finishTimeMinutes: 105, heldBack: null, body: "sore", next: "keepFit" };

  it("shows the form before any answers, and after a skip", () => {
    expect(debriefPageState(view(), null)).toEqual({ mode: "form", event: RACE, answers: null });
    expect(debriefPageState(view({ debrief: { status: "skipped" } }), null)).toEqual({ mode: "form", event: RACE, answers: null });
  });

  it("shows the debrief once answered, and the form with the answers to change them", () => {
    const v = view({ debrief: { status: "answered", answers, pending: true } });
    expect(debriefPageState(v, null)).toEqual({ mode: "read", event: RACE });
    expect(debriefPageState(v, null, { edit: true })).toEqual({ mode: "form", event: RACE, answers });
  });

  it("says the race wasn't run, with no debrief to write", () => {
    const v = view({ debrief: { status: "didNotRace", answers: { ...answers, outcome: "didNotRace", finishTimeMinutes: null } } });
    expect(debriefPageState(v, null)).toEqual({ mode: "didNotRace", event: RACE });
  });

  it("shows nothing with no event", () => {
    expect(debriefPageState(view({ event: null }), null)).toEqual({ mode: "none" });
  });

  it("opens the current event's page by its key", () => {
    expect(debriefPageState(view(), RACE.key)).toEqual({ mode: "form", event: RACE, answers: null });
  });

  it("opens an earlier answered debrief by its key, read-only", () => {
    const past = { eventKey: "2026-06-01_0123456789", name: "City 10K", date: "2026-06-01", status: "answered", finishTimeMinutes: 48 };
    const v = view({ event: null, pastDebriefs: [past] });
    expect(debriefPageState(v, past.eventKey)).toEqual({
      mode: "read", event: { key: past.eventKey, name: "City 10K", date: "2026-06-01", endDate: null }, past: true,
    });
    expect(debriefPageState(view({ pastDebriefs: [{ ...past, status: "skipped" }] }), past.eventKey)).toEqual({ mode: "none" });
    expect(debriefPageState(v, "2026-01-01_ffffffffff")).toEqual({ mode: "none" });
  });
});

describe("past events", () => {
  const debriefs = [
    { eventKey: "k1", name: "City Doubles Race", date: "2026-11-29", status: "answered", finishTimeMinutes: 105 },
    { eventKey: "k2", name: "City 10K", date: "2026-06-01", status: "answered", finishTimeMinutes: null },
    { eventKey: "k3", name: "Trail 50", date: "2026-05-01", status: "skipped", finishTimeMinutes: null },
    { eventKey: "k4", name: "Club Relay", date: "2026-04-01", status: "didNotRace", finishTimeMinutes: null },
  ];

  it("finds an event's answered debrief by name and date, ignoring case and spaces", () => {
    expect(pastResultFor({ name: " city doubles race ", date: "2026-11-29" }, debriefs))
      .toEqual({ finish: "1:45", href: "debrief.html?event=k1" });
    expect(pastResultFor({ name: "City 10K", date: "2026-06-01" }, debriefs)).toEqual({ finish: null, href: "debrief.html?event=k2" });
  });

  it("finds nothing for another date, a skipped debrief or a race not run", () => {
    expect(pastResultFor({ name: "City Doubles Race", date: "2025-11-29" }, debriefs)).toBeNull();
    expect(pastResultFor({ name: "Trail 50", date: "2026-05-01" }, debriefs)).toBeNull();
    expect(pastResultFor({ name: "Club Relay", date: "2026-04-01" }, debriefs)).toBeNull();
    expect(pastResultFor({ name: "Anything", date: "2026-04-01" }, undefined)).toBeNull();
  });

  it("writes a past event as name, date and finish time", () => {
    expect(pastEventLine(debriefs[0])).toBe("City Doubles Race · 29 Nov · 1:45");
    expect(pastEventLine(debriefs[1])).toBe("City 10K · 1 Jun");
  });
});

describe("debriefWriteFailure", () => {
  it("offers an immediate retry after the first failure", () => {
    expect(debriefWriteFailure(1)).toEqual({
      message: "Your answers are saved. The debrief couldn't be written just now.",
      canRetry: true,
    });
  });

  it("stops offering a retry after the second consecutive failure, with a calm message", () => {
    for (const failures of [2, 3, 10]) {
      expect(debriefWriteFailure(failures)).toEqual({
        message: "The debrief couldn't be written. Your answers are saved; try again later.",
        canRetry: false,
      });
    }
  });
});

type DebriefCard = { kind: "write" | "read"; text: string; href: string } | null;
const debriefCard = (afterRace: unknown, options?: { read?: boolean }): DebriefCard =>
  (afterRaceViewModule as unknown as { debriefCard: (a: unknown, o?: { read?: boolean }) => DebriefCard }).debriefCard(afterRace, options);

const SECTIONS = { result: "Alex finished City Doubles Race in 1:45.", wentWell: "Steady pacing.", limitedYou: null, leadUp: "Consistent weeks." };
const answered = (over: Record<string, unknown> = {}) => ({
  status: "answered",
  answers: { outcome: "asHoped", finishTimeMinutes: 105, heldBack: null, body: "sore", next: "keepFit" },
  sections: null,
  nextLine: null,
  pending: true,
  ...over,
});
const written = (over: Record<string, unknown> = {}) => answered({ sections: SECTIONS, pending: false, ...over });

const readCard = (v: unknown) => debriefCard(v, { read: true });

describe("debriefCard", () => {
  it("offers to write a debrief whose answers are saved but not written", () => {
    expect(readCard(view({ debrief: answered() }))).toEqual({
      kind: "write",
      text: "Your race debrief is ready to write",
      href: "debrief.html",
    });
  });

  it("offers to read a written debrief during recovery", () => {
    expect(readCard(view({ debrief: written() }))).toEqual({
      kind: "read",
      text: "Read your race debrief",
      href: "debrief.html",
    });
  });

  it("links without an event key, as debrief.html shows the current event", () => {
    expect(readCard(view({ debrief: written() }))?.href).not.toContain("?");
    expect(readCard(view({ debrief: answered() }))?.href).not.toContain("?");
  });

  describe("read window with a recovery end", () => {
    it.each([
      ["the day before recovery ends", "2026-12-02", "read"],
      ["the last day of recovery", "2026-12-03", "read"],
      ["the day after recovery ends", "2026-12-04", null],
      ["inside the 7-day fallback but past recovery", "2026-12-06", null],
      ["long after recovery", "2027-01-15", null],
    ])("recovery ending 3 Dec, %s", (_label, today, kind) => {
      const card = readCard(view({ today, debrief: written(), recoveryEnd: "2026-12-03" }));
      expect(card?.kind ?? null).toBe(kind);
    });

    it("shows through a long recovery, past the 7-day fallback", () => {
      const at = (today: string) => readCard(view({ today, debrief: written(), recoveryEnd: "2026-12-20" }))?.kind ?? null;
      expect(at("2026-12-15")).toBe("read");
      expect(at("2026-12-20")).toBe("read");
      expect(at("2026-12-21")).toBeNull();
    });

    it("stops 21 days after the event's last day even if recovery runs on", () => {
      const at = (today: string) => readCard(view({ today, debrief: written(), recoveryEnd: "2027-02-01" }))?.kind ?? null;
      expect(at("2026-12-20")).toBe("read");
      expect(at("2026-12-21")).toBeNull();
      expect(at("2027-01-10")).toBeNull();
    });

    it("caps from the last day of a multi-day event", () => {
      const event = { ...RACE, date: "2026-11-28", endDate: "2026-11-30" };
      const at = (today: string) => readCard(view({ event, today, debrief: written(), recoveryEnd: "2027-02-01" }))?.kind ?? null;
      expect(at("2026-12-21")).toBe("read");
      expect(at("2026-12-22")).toBeNull();
    });

    it("keeps offering to write after recovery ends when sections are missing", () => {
      expect(readCard(view({ today: "2026-12-10", debrief: answered(), recoveryEnd: "2026-12-03" }))?.kind).toBe("write");
    });

    it("offers to write for as long as the server still finds the event", () => {
      expect(WRITE_DAYS).toBe(AFTER_RACE_WINDOW_DAYS);
    });

    it("does not offer to write more than 60 days after the event", () => {
      const at = (today: string) => readCard(view({ today, debrief: answered(), recoveryEnd: null }))?.kind ?? null;
      expect(at("2027-01-28")).toBe("write");
      expect(at("2027-01-29")).toBeNull();
    });
  });

  describe("read window without a recovery end", () => {
    it.each([
      ["the day after the event", "2026-11-30", "read"],
      ["7 days after the event", "2026-12-06", "read"],
      ["8 days after the event", "2026-12-07", null],
    ])("single-day event, %s", (_label, today, kind) => {
      expect((readCard(view({ today, debrief: written(), recoveryEnd: null }))?.kind) ?? null).toBe(kind);
    });

    it("counts from the last day of a multi-day event", () => {
      const event = { ...RACE, date: "2026-11-28", endDate: "2026-11-30" };
      const at = (today: string) => readCard(view({ event, today, debrief: written(), recoveryEnd: null }))?.kind ?? null;
      expect(at("2026-12-07")).toBe("read");
      expect(at("2026-12-08")).toBeNull();
    });

    it("counts across a month and year boundary", () => {
      const event = { ...RACE, date: "2026-12-28", endDate: null };
      const at = (today: string) => readCard(view({ event, today, debrief: written(), recoveryEnd: null }))?.kind ?? null;
      expect(at("2027-01-04")).toBe("read");
      expect(at("2027-01-05")).toBeNull();
    });

    it("reappears when recovery leaves the roadmap, until 7 days after the event", () => {
      const at = (today: string, recoveryEnd: string | null) => readCard(view({ today, debrief: written(), recoveryEnd }))?.kind ?? null;
      expect(at("2026-12-05", "2026-12-03")).toBeNull();
      expect(at("2026-12-05", null)).toBe("read");
    });
  });

  it("goes by the user's local today, far from the machine clock", () => {
    const event = { ...RACE, key: "2030-03-10_abcdef1234", date: "2030-03-10" };
    const at = (today: string) => readCard(view({ event, today, debrief: written(), recoveryEnd: "2030-03-16" }))?.kind ?? null;
    expect(at("2030-03-16")).toBe("read");
    expect(at("2030-03-17")).toBeNull();
  });

  it("goes from write to read for a didn't-finish answer", () => {
    const answers = { outcome: "didNotFinish", finishTimeMinutes: null, heldBack: null, body: "hurts", next: "takeBreak" };
    expect(readCard(view({ debrief: answered({ answers }) }))?.kind).toBe("write");
    expect(readCard(view({ debrief: written({ answers }) }))?.kind).toBe("read");
  });

  it("shows a member their card while the group's next goal is waiting", () => {
    const nextGoal = { show: false, waiting: true, myPick: "keepFit" };
    expect(readCard(view({ role: "member", leaderName: "Sam", nextGoal, debrief: written() }))?.kind).toBe("read");
    expect(readCard(view({ role: "member", leaderName: "Sam", nextGoal, debrief: answered() }))?.kind).toBe("write");
  });

  it.each([
    ["skipped", null],
    ["didNotRace", { outcome: "didNotRace", finishTimeMinutes: null, heldBack: null, body: "fresh", next: "keepFit" }],
  ])("shows nothing for a %s debrief", (status, answers) => {
    expect(readCard(view({ debrief: { status, answers, sections: null, nextLine: null, pending: false } }))).toBeNull();
  });

  it("shows nothing while the how-did-it-go banner shows", () => {
    expect(readCard(view({ banner: { kind: "howDidItGo", sources: [] }, debrief: null }))).toBeNull();
  });

  it("shows nothing while the done banner shows", () => {
    expect(readCard(view({ banner: { kind: "done", sources: ["Strava"] }, debrief: null }))).toBeNull();
  });

  it("shows nothing when a banner shows even alongside a debrief", () => {
    expect(readCard(view({ banner: { kind: "done", sources: [] }, debrief: written() }))).toBeNull();
  });

  it("shows nothing when there is no event", () => {
    expect(readCard(view({ event: null, debrief: null }))).toBeNull();
    expect(readCard(view({ event: null, debrief: written() }))).toBeNull();
  });

  it("shows nothing when there is no debrief", () => {
    expect(readCard(view({ debrief: null }))).toBeNull();
  });

  it("shows nothing for no result at all", () => {
    expect(debriefCard(null)).toBeNull();
    expect(debriefCard(undefined)).toBeNull();
  });

  describe("group members", () => {
    it("shows nothing when the member has no debrief of their own", () => {
      expect(readCard(view({ role: "member", debrief: null, leaderName: "Sam" }))).toBeNull();
    });

    it("shows the write card for a member whose own answers are saved", () => {
      expect(readCard(view({ role: "member", leaderName: "Sam", debrief: answered() }))?.kind).toBe("write");
    });

    it("shows the read card for a member whose own debrief is written", () => {
      expect(readCard(view({ role: "member", leaderName: "Sam", debrief: written() }))?.kind).toBe("read");
    });

    it("shows nothing for a member who skipped", () => {
      expect(readCard(view({ role: "member", leaderName: "Sam", debrief: { status: "skipped", answers: null, sections: null, nextLine: null, pending: false } }))).toBeNull();
    });
  });

  it("works the same for leaders and solo athletes", () => {
    for (const role of ["leader", "solo"]) {
      expect(readCard(view({ role, debrief: written() }))?.kind).toBe("read");
    }
  });

  it("never blames the user in its copy", () => {
    const texts = [readCard(view({ debrief: answered() })), readCard(view({ debrief: written() }))].map((c) => c?.text ?? "");
    for (const text of texts) {
      expect(text).not.toMatch(/\b(you (forgot|missed|didn't|haven't|failed)|still|overdue|late|yet)\b/i);
    }
  });
});

describe("debriefCard read option", () => {
  it("hides the read card by default, even inside the read window", () => {
    expect(debriefCard(view({ debrief: written() }))).toBeNull();
    expect(debriefCard(view({ debrief: written() }), {})).toBeNull();
    expect(debriefCard(view({ debrief: written() }), { read: false })).toBeNull();
  });

  it("shows the read card when read is true", () => {
    expect(debriefCard(view({ debrief: written() }), { read: true })).toEqual({
      kind: "read",
      text: "Read your race debrief",
      href: "debrief.html",
    });
  });

  it("still ends the read card with the read window when read is true", () => {
    expect(debriefCard(view({ today: "2026-12-04", debrief: written(), recoveryEnd: "2026-12-03" }), { read: true })).toBeNull();
  });

  it.each([{}, { read: false }, { read: true }])("leaves the write card alone with %j", (options) => {
    expect(debriefCard(view({ debrief: answered() }), options)).toEqual({
      kind: "write",
      text: "Your race debrief is ready to write",
      href: "debrief.html",
    });
    expect(debriefCard(view({ today: "2027-01-28", debrief: answered(), recoveryEnd: null }), options)?.kind).toBe("write");
    expect(debriefCard(view({ today: "2027-01-29", debrief: answered(), recoveryEnd: null }), options)).toBeNull();
  });

  it.each([{}, { read: false }, { read: true }])("shows no card while a banner shows, with %j", (options) => {
    expect(debriefCard(view({ banner: { kind: "howDidItGo", sources: [] }, debrief: null }), options)).toBeNull();
    expect(debriefCard(view({ banner: { kind: "done", sources: [] }, debrief: written() }), options)).toBeNull();
    expect(debriefCard(view({ banner: { kind: "done", sources: [] }, debrief: answered() }), options)).toBeNull();
  });

  it("hides a member's read card by default and shows it when read is true", () => {
    const member = view({ role: "member", leaderName: "Sam", nextGoal: { show: false, waiting: true, myPick: "keepFit" }, debrief: written() });
    expect(debriefCard(member)).toBeNull();
    expect(debriefCard(member, { read: true })?.kind).toBe("read");
  });

  it("does not change the view it is given", () => {
    const v = view({ debrief: written() });
    const copy = structuredClone(v);
    debriefCard(v, { read: true });
    expect(v).toEqual(copy);
  });
});

describe("afterRaceCards banner is unchanged by debrief cards", () => {
  it("still shows the how-did-it-go banner before any answers", () => {
    const { banner } = afterRaceCards(view({ banner: { kind: "howDidItGo", sources: [] } }));
    expect(banner).toMatchObject({ kind: "howDidItGo", title: "How did City Doubles Race go?" });
    expect(banner.actions.map((a: { href: string }) => a.href)).toEqual(["debrief.html", "debrief.html?outcome=didNotRace"]);
  });

  it("still shows the done banner with the sources logged", () => {
    const { banner } = afterRaceCards(view({ banner: { kind: "done", sources: ["Strava"] } }));
    expect(banner).toMatchObject({ kind: "done", title: "City Doubles Race done" });
  });

  it("still shows no banner once answers are saved", () => {
    expect(afterRaceCards(view({ debrief: answered() })).banner).toBeNull();
  });
});

describe("a past debrief's page", () => {
  const sections = { result: "1:58, about right.", wentWell: "Pacing.", limitedYou: "Hills.", leadUp: "Rested." };
  const titles = (list: Array<{ title: string }>) => list.map((s) => s.title);

  it("leaves out the Next line, which comes from today's plan, for a past debrief", () => {
    const list = debriefSections({ sections, nextLine: "Recovery week until 6 Dec." }, { past: true });
    expect(titles(list)).toEqual(["Result", "What went well", "What limited you", "Lead-up"]);
  });

  it("keeps the Next line for the current event, whether or not the option is given", () => {
    expect(titles(debriefSections({ sections, nextLine: "Recovery week." }, { past: false }))).toContain("Next");
    expect(titles(debriefSections({ sections, nextLine: "Recovery week." }))).toContain("Next");
  });

  it("opens a past answered debrief by its key whether or not it is written yet, and keeps its end date", () => {
    const saved = { eventKey: "2026-10-30_bbbbbbbbbb", name: "City Doubles Race", date: "2026-10-30", endDate: "2026-11-01", status: "answered", finishTimeMinutes: 118 };
    const v = view({ event: null, pastDebriefs: [saved] });
    expect(debriefPageState(v, saved.eventKey)).toEqual({
      mode: "read", event: { key: saved.eventKey, name: "City Doubles Race", date: "2026-10-30", endDate: "2026-11-01" }, past: true,
    });
  });

  it("opens a past key while a different event is current, and still opens the current one by its key", () => {
    const earlier = { eventKey: "2026-06-01_cccccccccc", name: "City 10K", date: "2026-06-01", endDate: null, status: "answered", finishTimeMinutes: 48 };
    const v = view({ pastDebriefs: [earlier] });
    expect(debriefPageState(v, earlier.eventKey)).toMatchObject({ mode: "read", past: true, event: { key: earlier.eventKey } });
    expect(debriefPageState(v, RACE.key)).toEqual({ mode: "form", event: RACE, answers: null });
  });

  it("opens the current event by its key as the current page, even though the server also lists it in pastDebriefs", () => {
    const listed = { eventKey: RACE.key, name: RACE.name, date: RACE.date, endDate: null, status: "answered", finishTimeMinutes: 105 };
    const v = view({ debrief: { status: "answered", answers: { outcome: "asHoped" }, sections: null, pending: true }, pastDebriefs: [listed] });
    const state = debriefPageState(v, RACE.key);
    expect(state).toEqual({ mode: "read", event: RACE });
    expect(state).not.toHaveProperty("past");
  });

  it("offers no past page for a race not run, a skipped or an unanswered debrief", () => {
    const row = { eventKey: "2026-06-01_cccccccccc", name: "City 10K", date: "2026-06-01", endDate: null, finishTimeMinutes: null };
    for (const status of ["didNotRace", "skipped", null]) {
      expect(debriefPageState(view({ event: null, pastDebriefs: [{ ...row, status }] }), row.eventKey)).toEqual({ mode: "none" });
    }
  });
});

describe("nextGoalPastEvents", () => {
  const pastEvents = (p: unknown) => (afterRaceViewModule as unknown as { nextGoalPastEvents: (p: unknown) => Array<{ eventKey: string }> }).nextGoalPastEvents(p);
  const row = (i: number, status: string | null = "answered") => ({ eventKey: `k${i}`, name: `Race ${i}`, date: "2026-01-01", status, finishTimeMinutes: 60 });

  it("lists at most five answered events, in the order given", () => {
    const list = Array.from({ length: 50 }, (_, i) => row(i));
    expect(pastEvents(list).map((d) => d.eventKey)).toEqual(["k0", "k1", "k2", "k3", "k4"]);
  });

  it("leaves out skipped, race-not-run and unanswered debriefs before counting five", () => {
    const list = [row(0, "skipped"), row(1, "didNotRace"), row(2, null), row(3), row(4), row(5), row(6), row(7), row(8)];
    expect(pastEvents(list).map((d) => d.eventKey)).toEqual(["k3", "k4", "k5", "k6", "k7"]);
  });

  it("is empty with no list", () => {
    expect(pastEvents(undefined)).toEqual([]);
    expect(pastEvents(null)).toEqual([]);
  });
});

describe("datesWithYear for a past debrief's subtitle", () => {
  const withYear = (e: unknown) => (afterRaceViewModule as unknown as { datesWithYear: (e: unknown) => string }).datesWithYear(e);

  it("shows the year for one day, a range within a month, across months and across years", () => {
    expect(withYear({ date: "2026-05-10", endDate: null })).toBe("10 May 2026");
    expect(withYear({ date: "2026-12-05", endDate: "2026-12-07" })).toBe("5 – 7 Dec 2026");
    expect(withYear({ date: "2025-10-30", endDate: "2025-11-01" })).toBe("30 Oct – 1 Nov 2025");
    expect(withYear({ date: "2025-12-30", endDate: "2026-01-02" })).toBe("30 Dec 2025 – 2 Jan 2026");
  });
});

describe("pastEventRows", () => {
  type Row = { name: string; dates: string; finish: string | null; label: string | null; href: string | null; eventIndex: number | null };
  type Rows = { rows: Row[]; note: string | null } | null;
  type ProfileEvent = { name: string; date: string | null; endDate?: string; finishTimeMinutes?: number };
  const pastEventRows = (v: unknown, events: unknown): Rows =>
    (afterRaceViewModule as unknown as { pastEventRows: (view: unknown, events: unknown) => Rows }).pastEventRows(v, events);
  const debriefOf = (over: Record<string, unknown> = {}) => ({
    eventKey: "2026-10-12_aaaaaaaaaa", name: "City Doubles Race", date: "2026-10-12", endDate: null,
    status: "answered", finishTimeMinutes: 118, ...over,
  });
  const eventOf = (over: Partial<ProfileEvent> = {}): ProfileEvent => ({ name: "City Doubles Race", date: "2026-10-12", ...over });
  const names = (r: Rows) => r!.rows.map((x) => x.name);

  afterEach(() => {
    vi.useRealTimers();
  });

  it("is a function of the view module", () => {
    expect(typeof (afterRaceViewModule as Record<string, unknown>).pastEventRows).toBe("function");
  });

  it("is null with no debriefs and no past events", () => {
    expect(pastEventRows(view({ pastDebriefs: [] }), [])).toBeNull();
    expect(pastEventRows(view({ pastDebriefs: undefined }), undefined)).toBeNull();
    expect(pastEventRows(null, null)).toBeNull();
    expect(pastEventRows(undefined, undefined)).toBeNull();
  });

  it("is null with only skipped or status-less debriefs and no past events", () => {
    expect(pastEventRows(view({ pastDebriefs: [debriefOf({ status: "skipped" }), debriefOf({ eventKey: "k", status: null })], moreDebriefs: true }), [])).toBeNull();
  });

  it("builds an answered debrief row with a link, finish time and no remove control", () => {
    expect(pastEventRows(view({ pastDebriefs: [debriefOf()] }), [])).toEqual({
      rows: [{ name: "City Doubles Race", dates: "12 Oct 2026", finish: "1:58", label: null, href: "debrief.html?event=2026-10-12_aaaaaaaaaa", eventIndex: null }],
      note: null,
    });
  });

  it("leaves the finish out when an answered debrief has none, keeping the link", () => {
    const [row] = pastEventRows(view({ pastDebriefs: [debriefOf({ finishTimeMinutes: null })] }), [])!.rows;
    expect(row.finish).toBeNull();
    expect(row.href).not.toBeNull();
  });

  it("shows a race not run as Didn't race, with no link and no finish", () => {
    const [row] = pastEventRows(view({ pastDebriefs: [debriefOf({ status: "didNotRace", finishTimeMinutes: null })] }), [])!.rows;
    expect(row).toEqual({ name: "City Doubles Race", dates: "12 Oct 2026", finish: null, label: "Didn't race", href: null, eventIndex: null });
  });

  it("skips skipped debriefs but still lists past events from the profile", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: "k1", name: "Skipped Run", status: "skipped" }), debriefOf({ eventKey: "k2", name: "Trail 50" })] });
    const out = pastEventRows(v, [eventOf({ name: "Skipped Run", date: "2026-10-12" })]);
    expect(names(out)).toEqual(["Trail 50", "Skipped Run"]);
    expect(out!.rows[1]).toMatchObject({ href: null, label: null, eventIndex: 0 });
  });

  it("gives one row, with the debrief link and a remove control, to a race in both lists", () => {
    const { rows } = pastEventRows(view({ pastDebriefs: [debriefOf()] }), [eventOf()])!;
    expect(rows).toEqual([
      { name: "City Doubles Race", dates: "12 Oct 2026", finish: "1:58", label: null, href: "debrief.html?event=2026-10-12_aaaaaaaaaa", eventIndex: 0 },
    ]);
  });

  it("matches a race in both lists whatever the name's case and spacing", () => {
    const { rows } = pastEventRows(view({ pastDebriefs: [debriefOf()] }), [eventOf({ name: "  city DOUBLES race " })])!;
    expect(rows).toHaveLength(1);
    expect(rows[0].href).not.toBeNull();
    expect(rows[0].eventIndex).toBe(0);
  });

  it("gives a Didn't race debrief matching a profile event one row, still with no link, with a remove control", () => {
    const { rows } = pastEventRows(view({ pastDebriefs: [debriefOf({ status: "didNotRace", finishTimeMinutes: null })] }), [eventOf()])!;
    expect(rows).toEqual([
      { name: "City Doubles Race", dates: "12 Oct 2026", finish: null, label: "Didn't race", href: null, eventIndex: 0 },
    ]);
  });

  it("keeps a debrief whose race was removed from the events list, with no remove control", () => {
    const { rows } = pastEventRows(view({ pastDebriefs: [debriefOf()] }), [eventOf({ name: "Other Run", date: "2026-09-01" })])!;
    expect(rows.map((r) => [r.name, r.eventIndex, r.href === null])).toEqual([
      ["City Doubles Race", null, false],
      ["Other Run", 0, true],
    ]);
  });

  it("lists a past event with no debrief without a link or label, with a remove control", () => {
    expect(pastEventRows(view({ pastDebriefs: [] }), [eventOf()])).toEqual({
      rows: [{ name: "City Doubles Race", dates: "12 Oct 2026", finish: null, label: null, href: null, eventIndex: 0 }],
      note: null,
    });
  });

  it("keeps a past event's finish time and multi-day dates", () => {
    const { rows } = pastEventRows(view({ pastDebriefs: [] }), [eventOf({ date: "2026-10-10", endDate: "2026-10-12", finishTimeMinutes: 605 })])!;
    expect(rows[0]).toMatchObject({ dates: "10 – 12 Oct 2026", finish: "10:05" });
  });

  it("gives two rows to a race renamed or re-dated after its debrief", () => {
    const debriefs = view({ pastDebriefs: [debriefOf()] });
    const renamed = pastEventRows(debriefs, [eventOf({ name: "City Doubles Classic" })])!.rows;
    expect(renamed.map((r) => [r.name, r.eventIndex, r.href === null])).toEqual([
      ["City Doubles Race", null, false],
      ["City Doubles Classic", 0, true],
    ]);
    const redated = pastEventRows(debriefs, [eventOf({ date: "2026-10-19" })])!.rows;
    expect(redated).toHaveLength(2);
    expect(redated.map((r) => r.dates)).toEqual(["19 Oct 2026", "12 Oct 2026"]);
  });

  it("matches by start date for a multi-day event", () => {
    const d = debriefOf({ date: "2026-10-10", endDate: "2026-10-12" });
    const { rows } = pastEventRows(view({ pastDebriefs: [d] }), [eventOf({ date: "2026-10-10", endDate: "2026-10-12" })])!;
    expect(rows).toEqual([
      { name: "City Doubles Race", dates: "10 – 12 Oct 2026", finish: "1:58", label: null, href: "debrief.html?event=2026-10-12_aaaaaaaaaa", eventIndex: 0 },
    ]);
  });

  it("points eventIndex at the event's place in the list it was given", () => {
    const events = [
      eventOf({ name: "First Run", date: "2026-01-10" }),
      eventOf({ name: "Second Run", date: "2026-05-10" }),
      eventOf({ name: "Third Run", date: "2026-08-10" }),
    ];
    const { rows } = pastEventRows(view({ pastDebriefs: [debriefOf({ eventKey: "m", name: "Second Run", date: "2026-05-10" })] }), events)!;
    const byName = Object.fromEntries(rows.map((r) => [r.name, r.eventIndex]));
    expect(byName).toEqual({ "First Run": 0, "Second Run": 1, "Third Run": 2 });
  });

  it("lists newest first across debriefs and profile events, keeping arrival order for the same date", () => {
    const v = view({ pastDebriefs: [
      debriefOf({ eventKey: "a", name: "Oldest", date: "2025-03-01" }),
      debriefOf({ eventKey: "b", name: "Newest", date: "2026-10-12" }),
      debriefOf({ eventKey: "c", name: "Same day, first", date: "2026-01-04" }),
    ] });
    const events = [eventOf({ name: "Profile Mid", date: "2026-06-01" }), eventOf({ name: "Same day, second", date: "2026-01-04" })];
    expect(names(pastEventRows(v, events))).toEqual(["Newest", "Profile Mid", "Same day, first", "Same day, second", "Oldest"]);
  });

  it("always shows the year, including across a year boundary and in ranges", () => {
    const v = view({ pastDebriefs: [
      debriefOf({ eventKey: "a", name: "New Year Run", date: "2026-01-01" }),
      debriefOf({ eventKey: "b", name: "Last Day Run", date: "2025-12-31" }),
      debriefOf({ eventKey: "c", name: "Two years", date: "2025-12-30", endDate: "2026-01-02" }),
    ] });
    expect(pastEventRows(v, [])!.rows.map((r) => r.dates)).toEqual(["1 Jan 2026", "31 Dec 2025", "30 Dec 2025 – 2 Jan 2026"]);
  });

  it("shows a multi-day debrief as a range with the year", () => {
    const rows = pastEventRows(view({ pastDebriefs: [
      debriefOf({ eventKey: "a", name: "Same month", date: "2026-12-05", endDate: "2026-12-07" }),
      debriefOf({ eventKey: "b", name: "Two months", date: "2026-10-30", endDate: "2026-11-01" }),
      debriefOf({ eventKey: "d", name: "One day", date: "2025-12-05", endDate: "2025-12-05" }),
    ] }), [])!.rows;
    expect(rows.map((r) => r.dates)).toEqual(["5 – 7 Dec 2026", "30 Oct – 1 Nov 2026", "5 Dec 2025"]);
  });

  it("gives one matched row to a profile event with no start date, only an end date, as the server keys it by the end date", () => {
    const { rows } = pastEventRows(view({ pastDebriefs: [debriefOf()] }), [{ name: "City Doubles Race", date: null, endDate: "2026-10-12" }])!;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ href: "debrief.html?event=2026-10-12_aaaaaaaaaa", eventIndex: 0 });
  });

  it("takes the finish time from the debrief over the profile event's when both exist", () => {
    const { rows } = pastEventRows(view({ pastDebriefs: [debriefOf({ finishTimeMinutes: 118 })] }), [eventOf({ finishTimeMinutes: 125 })])!;
    expect(rows).toHaveLength(1);
    expect(rows[0].finish).toBe("1:58");
  });

  it("lists debrief rows before profile-only rows when they share a date", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: "d", name: "Debriefed Run", date: "2026-05-05" })] });
    const events = [eventOf({ name: "Profile Run", date: "2026-05-05" })];
    expect(names(pastEventRows(v, events))).toEqual(["Debriefed Run", "Profile Run"]);
  });

  it("encodes the event key in the link", () => {
    const [row] = pastEventRows(view({ pastDebriefs: [debriefOf({ eventKey: "2026-10-12_a b&c=d?" })] }), [])!.rows;
    expect(row.href).toBe("debrief.html?event=2026-10-12_a%20b%26c%3Dd%3F");
  });

  it("returns names raw, leaving escaping to the renderer", () => {
    const name = `<img src=x onerror="alert(1)"> & "Co"`;
    const rows = pastEventRows(view({ pastDebriefs: [debriefOf({ name })] }), [eventOf({ name: "<b>Run</b>", date: "2026-01-01" })])!.rows;
    expect(rows.map((r) => r.name)).toEqual([name, "<b>Run</b>"]);
  });

  describe("with 50 or more debriefs", () => {
    const fifty = Array.from({ length: 50 }, (_, i) =>
      debriefOf({ eventKey: `k${i}`, name: `Race ${i}`, date: `2026-${String(1 + Math.floor(i / 28)).padStart(2, "0")}-${String(1 + (i % 28)).padStart(2, "0")}` }));

    it("lists all 50 and says only the most recent are shown", () => {
      const out = pastEventRows(view({ pastDebriefs: fifty, moreDebriefs: true }), [])!;
      expect(out.rows).toHaveLength(50);
      expect(out.note).toBe("Showing debriefs for your 50 most recent races.");
    });

    it("shows no note unless there are more", () => {
      expect(pastEventRows(view({ pastDebriefs: fifty, moreDebriefs: false }), [])!.note).toBeNull();
      expect(pastEventRows(view({ pastDebriefs: fifty }), [])!.note).toBeNull();
    });

    it("shows the note even when the only rows come from the profile", () => {
      const out = pastEventRows(view({ pastDebriefs: [], moreDebriefs: true }), [eventOf()])!;
      expect(out.note).toBe("Showing debriefs for your 50 most recent races.");
    });

    it("shows a profile event older than the 50th debrief without a link, with a remove control", () => {
      const out = pastEventRows(view({ pastDebriefs: fifty, moreDebriefs: true }), [eventOf({ name: "Ancient Run", date: "2019-05-05" })])!;
      expect(out.rows).toHaveLength(51);
      expect(out.rows.at(-1)).toMatchObject({ name: "Ancient Run", href: null, eventIndex: 0 });
    });
  });

  it("gives the same rows whatever today is, and does not read the clock", () => {
    const v = view({ pastDebriefs: [debriefOf({ date: "2026-12-31", endDate: "2027-01-01" }), debriefOf({ eventKey: "z", name: "Z", date: "2026-01-01" })] });
    const events = [eventOf({ name: "Old Run", date: "2020-02-29" })];
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:30:00Z") });
    const early = pastEventRows(v, events);
    vi.setSystemTime(new Date("2031-12-31T23:30:00Z"));
    expect(pastEventRows(v, events)).toEqual(early);
    expect(early!.rows.map((r) => r.dates)).toEqual(["31 Dec 2026 – 1 Jan 2027", "1 Jan 2026", "29 Feb 2020"]);
  });

  it("does not change the view or the events it is given", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: "a", date: "2025-01-01" }), debriefOf({ eventKey: "b", date: "2026-01-01" })] });
    const events = [eventOf({ name: "Old Run", date: "2019-01-01" }), eventOf()];
    const copies = structuredClone({ v, events });
    pastEventRows(v, events);
    expect({ v, events }).toEqual(copies);
  });
});

describe("pastEventRows by event id", () => {
  type Row = { name: string; dates: string; finish: string | null; label: string | null; href: string | null; eventIndex: number | null };
  type Rows = { rows: Row[]; note: string | null } | null;
  const pastEventRows = (v: unknown, events: unknown): Rows =>
    (afterRaceViewModule as unknown as { pastEventRows: (view: unknown, events: unknown) => Rows }).pastEventRows(v, events);
  const debriefOf = (over: Record<string, unknown> = {}) => ({
    eventKey: "2026-10-12_aaaaaaaaaa", name: "City Doubles Race", date: "2026-10-12", endDate: null,
    status: "answered", finishTimeMinutes: 118, ...over,
  });
  const eventOf = (over: Record<string, unknown> = {}) => ({ name: "City Doubles Race", date: "2026-10-12", ...over });
  const ID_A = "3f1c2a9e-7b4d-4e0a-9c55-0d2f6a1b8e11";
  const ID_B = "9a7e5d30-1c2b-4f68-8a14-6b3d0e2c7f22";
  const HREF_A = `debrief.html?event=${ID_A}`;

  it("keeps one row, showing the new name, for an event renamed after its debrief", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: ID_A })] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_A, name: "City Doubles Classic" })])!;
    expect(rows).toEqual([
      { name: "City Doubles Classic", dates: "12 Oct 2026", finish: "1:58", label: null, href: HREF_A, eventIndex: 0 },
    ]);
  });

  it("keeps one row, showing the new dates, for an event re-dated after its debrief", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: ID_A })] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_A, date: "2026-10-19" })])!;
    expect(rows).toEqual([
      { name: "City Doubles Race", dates: "19 Oct 2026", finish: "1:58", label: null, href: HREF_A, eventIndex: 0 },
    ]);
  });

  it("keeps one row for an event both renamed and re-dated, and for a Didn't race debrief", () => {
    const answeredOut = pastEventRows(view({ pastDebriefs: [debriefOf({ eventKey: ID_A })] }),
      [eventOf({ id: ID_A, name: "Renamed", date: "2026-10-19" })])!.rows;
    expect(answeredOut).toHaveLength(1);
    expect(answeredOut[0]).toMatchObject({ name: "Renamed", dates: "19 Oct 2026", eventIndex: 0 });
    const dnr = pastEventRows(view({ pastDebriefs: [debriefOf({ eventKey: ID_A, status: "didNotRace", finishTimeMinutes: null })] }),
      [eventOf({ id: ID_A, name: "Renamed" })])!.rows;
    expect(dnr).toEqual([
      { name: "Renamed", dates: "12 Oct 2026", finish: null, label: "Didn't race", href: null, eventIndex: 0 },
    ]);
  });

  it("matches an event that has only an endDate", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: ID_A, date: "2026-10-12" })] });
    const byId = pastEventRows(v, [eventOf({ id: ID_A, name: "Renamed", date: null, endDate: "2026-10-12" })])!.rows;
    expect(byId).toHaveLength(1);
    expect(byId[0]).toMatchObject({ href: HREF_A, eventIndex: 0 });
    const legacy = pastEventRows(view({ pastDebriefs: [debriefOf()] }), [eventOf({ date: null, endDate: "2026-10-12" })])!.rows;
    expect(legacy).toHaveLength(1);
    expect(legacy[0]).toMatchObject({ href: "debrief.html?event=2026-10-12_aaaaaaaaaa", eventIndex: 0 });
  });

  it("gives one debrief row and one bare row to two events with the same name and date", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: ID_A })] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_B }), eventOf({ id: ID_A })])!;
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.href !== null)).toMatchObject({ href: HREF_A, eventIndex: 1 });
    expect(rows.find((r) => r.href === null)).toMatchObject({ eventIndex: 0 });
  });

  it("gives one debrief row and one bare row to two same-name events when neither has an id", () => {
    const v = view({ pastDebriefs: [debriefOf()] });
    const { rows } = pastEventRows(v, [eventOf(), eventOf()])!;
    expect(rows.map((r) => [r.href !== null, r.eventIndex])).toEqual([[true, 0], [false, 1]]);
  });

  it("gives one row, by name and date, to a member's own event whose id differs from the group event's debrief key", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: ID_A })] });
    const personal = pastEventRows(v, [eventOf({ id: ID_B })])!.rows;
    expect(personal).toEqual([
      { name: "City Doubles Race", dates: "12 Oct 2026", finish: "1:58", label: null, href: HREF_A, eventIndex: 0 },
    ]);
  });

  it("falls back to name and date for a debrief under a legacy key when the event now has an id", () => {
    const v = view({ pastDebriefs: [debriefOf()] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_B })])!;
    expect(rows).toEqual([
      { name: "City Doubles Race", dates: "12 Oct 2026", finish: "1:58", label: null, href: "debrief.html?event=2026-10-12_aaaaaaaaaa", eventIndex: 0 },
    ]);
  });

  it("matches by id before a name match to a different event", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: ID_A })] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_B }), eventOf({ id: ID_A, name: "City Doubles Classic", date: "2026-10-19" })])!;
    const withLink = rows.filter((r) => r.href !== null);
    expect(withLink).toHaveLength(1);
    expect(withLink[0]).toMatchObject({ name: "City Doubles Classic", eventIndex: 1 });
    expect(rows.find((r) => r.eventIndex === 0)!.href).toBeNull();
  });

  it("never matches one debrief to two events", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: ID_A })] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_A }), eventOf({ id: ID_A }), eventOf({ id: ID_B })])!;
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.href !== null)).toHaveLength(1);
  });

  it("matches each of two debriefs to its own event by id", () => {
    const v = view({ pastDebriefs: [
      debriefOf({ eventKey: ID_A, name: "Old A", date: "2026-03-01" }),
      debriefOf({ eventKey: ID_B, name: "Old B", date: "2026-04-01" }),
    ] });
    const { rows } = pastEventRows(v, [
      eventOf({ id: ID_B, name: "New B", date: "2026-04-02" }),
      eventOf({ id: ID_A, name: "New A", date: "2026-03-02" }),
    ])!;
    expect(rows.map((r) => [r.name, r.href, r.eventIndex])).toEqual([
      ["New B", `debrief.html?event=${ID_B}`, 0],
      ["New A", HREF_A, 1],
    ]);
  });

  it("leaves debriefs without a matching event, and events without a debrief, as they are today", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: ID_A, name: "Gone Run", date: "2026-02-01" })] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_B, name: "Other Run", date: "2026-09-01" })])!;
    expect(rows.map((r) => [r.name, r.eventIndex, r.href === null])).toEqual([
      ["Other Run", 0, true],
      ["Gone Run", null, false],
    ]);
  });

  it("lets the debrief keyed by the event's id claim it over an earlier legacy debrief with the same name and date", () => {
    const v = view({ pastDebriefs: [debriefOf({ name: "City Doubles Classic" }), debriefOf({ eventKey: ID_A })] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_A, name: "City Doubles Classic" })])!;
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.eventIndex === 0)).toMatchObject({ href: HREF_A });
    expect(rows.find((r) => r.eventIndex === null)).toMatchObject({ href: "debrief.html?event=2026-10-12_aaaaaaaaaa" });
  });

  it("matches a renamed event whose id is the legacy key its debrief is stored under", () => {
    const legacyKey = "2026-10-12_aaaaaaaaaa";
    const { rows } = pastEventRows(view({ pastDebriefs: [debriefOf()] }), [eventOf({ id: legacyKey, name: "City Doubles Classic" })])!;
    expect(rows).toEqual([
      { name: "City Doubles Classic", dates: "12 Oct 2026", finish: "1:58", label: null, href: `debrief.html?event=${legacyKey}`, eventIndex: 0 },
    ]);
  });

  it("shows only the event's dates, with no stale endDate from the debrief, after a re-date", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: ID_A, date: "2026-10-10", endDate: "2026-10-12" })] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_A, date: "2026-10-19" })])!;
    expect(rows).toHaveLength(1);
    expect(rows[0].dates).toBe("19 Oct 2026");
  });

  it("sorts an id-matched row by the dates it shows, not the debrief's stored date", () => {
    const v = view({ pastDebriefs: [
      debriefOf({ eventKey: ID_A, name: "Moved Run", date: "2026-03-01" }),
      debriefOf({ eventKey: ID_B, name: "Middle Run", date: "2026-06-01" }),
    ] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_A, name: "Moved Run", date: "2026-09-01" }), eventOf({ id: ID_B, name: "Middle Run", date: "2026-06-01" })])!;
    expect(rows.map((r) => r.name)).toEqual(["Moved Run", "Middle Run"]);
  });

  it("does not let a skipped debrief keyed by an event's id claim the event", () => {
    const v = view({ pastDebriefs: [debriefOf({ eventKey: ID_A, status: "skipped" })] });
    const { rows } = pastEventRows(v, [eventOf({ id: ID_A, name: "Renamed" })])!;
    expect(rows).toEqual([
      { name: "Renamed", dates: "12 Oct 2026", finish: null, label: null, href: null, eventIndex: 0 },
    ]);
  });

  it("still gives two rows to a renamed event with no id", () => {
    const v = view({ pastDebriefs: [debriefOf()] });
    expect(pastEventRows(v, [eventOf({ name: "City Doubles Classic" })])!.rows).toHaveLength(2);
  });
});

describe("pastResultFor by event id", () => {
  type Result = { finish: string | null; href: string } | null;
  const pastResultFor = (event: unknown, debriefs: unknown): Result =>
    (afterRaceViewModule as unknown as { pastResultFor: (e: unknown, d: unknown) => Result }).pastResultFor(event, debriefs);
  const ID_A = "3f1c2a9e-7b4d-4e0a-9c55-0d2f6a1b8e11";
  const ID_B = "9a7e5d30-1c2b-4f68-8a14-6b3d0e2c7f22";
  const ID_SKIPPED = "4f1c2a9e-7b4d-4e0a-9c55-0d2f6a1b8e11";
  const debriefs = [
    { eventKey: ID_A, name: "City Doubles Race", date: "2026-10-12", status: "answered", finishTimeMinutes: 105 },
    { eventKey: ID_B, name: "City Doubles Race", date: "2026-10-12", status: "answered", finishTimeMinutes: 90 },
    { eventKey: "2026-06-01_bbbbbbbbbb", name: "City 10K", date: "2026-06-01", status: "answered", finishTimeMinutes: null },
    { eventKey: ID_SKIPPED, name: "Skipped Run", date: "2026-05-01", status: "skipped", finishTimeMinutes: null },
  ];

  it("finds the debrief by id even after the event was renamed and re-dated", () => {
    expect(pastResultFor({ id: ID_A, name: "City Doubles Classic", date: "2026-10-19" }, debriefs))
      .toEqual({ finish: "1:45", href: `debrief.html?event=${ID_A}` });
  });

  it("prefers the id match over a name and date match to another debrief", () => {
    expect(pastResultFor({ id: ID_B, name: "City Doubles Race", date: "2026-10-12" }, debriefs))
      .toEqual({ finish: "1:30", href: `debrief.html?event=${ID_B}` });
  });

  it("falls back to name and date when the id matches no debrief", () => {
    expect(pastResultFor({ id: "5b2d8c41-6e9f-4a37-b0c8-1e4f7a9d3c55", name: "City 10K", date: "2026-06-01" }, debriefs))
      .toEqual({ finish: null, href: "debrief.html?event=2026-06-01_bbbbbbbbbb" });
  });

  it("matches an event with only an endDate by name and that date", () => {
    expect(pastResultFor({ name: "City 10K", endDate: "2026-06-01" }, debriefs))
      .toEqual({ finish: null, href: "debrief.html?event=2026-06-01_bbbbbbbbbb" });
  });

  it("matches the way showPastResults calls it, with an empty date and an endDate", () => {
    expect(pastResultFor({ name: "City 10K", date: "", endDate: "2026-06-01" }, debriefs))
      .toEqual({ finish: null, href: "debrief.html?event=2026-06-01_bbbbbbbbbb" });
  });

  it("matches by id when given an id, name, empty date and endDate together", () => {
    expect(pastResultFor({ id: ID_A, name: "Renamed", date: "", endDate: "2026-10-12" }, debriefs))
      .toEqual({ finish: "1:45", href: `debrief.html?event=${ID_A}` });
  });

  it("finds nothing by id for a debrief that is not answered, or without debriefs", () => {
    expect(pastResultFor({ id: ID_SKIPPED, name: "Else", date: "2026-01-01" }, debriefs)).toBeNull();
    expect(pastResultFor({ id: ID_A, name: "City Doubles Classic", date: "2026-10-19" }, undefined)).toBeNull();
  });
});

describe("debriefLinks", () => {
  type Link = { label: string; href: string };
  const debriefLinks = (state: unknown): Link[] =>
    (afterRaceViewModule as unknown as { debriefLinks: (s: unknown) => Link[] }).debriefLinks(state);

  it("offers a way back to Profile's past events, then Today, for a past debrief", () => {
    expect(debriefLinks({ mode: "read", past: true })).toEqual([
      { label: "Back to past events", href: "profile.html#pastEvents" },
      { label: "Go to Today", href: "dashboard.html" },
    ]);
  });

  it("offers only Today for the current event's debrief", () => {
    expect(debriefLinks({ mode: "read" })).toEqual([{ label: "Go to Today", href: "dashboard.html" }]);
    expect(debriefLinks({ mode: "read", past: false })).toEqual([{ label: "Go to Today", href: "dashboard.html" }]);
  });

  it("offers only Today when there is nothing to show", () => {
    expect(debriefLinks({ mode: "none" })).toEqual([{ label: "Go to Today", href: "dashboard.html" }]);
    expect(debriefLinks(null)).toEqual([{ label: "Go to Today", href: "dashboard.html" }]);
  });
});

describe("client event id format", () => {
  it("is the same pattern the server validates", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const { EVENT_ID } = await import("../src/lib/eventIdFormat");
    const source = readFileSync(resolve(__dirname, "../../public/js/after-race-view.js"), "utf8");
    const client = source.match(/const EVENT_ID = (\/.*\/);/)?.[1];
    expect(client).toBe(String(EVENT_ID));
  });
});

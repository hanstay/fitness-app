import { describe, it, expect } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import {
  easyDaysMoved, easyDaysPlan, easyDaysWeek, sameEasyDays, sameEasyEvent, usableEasyDays, type StoredEasyDays,
} from "../src/lib/easyDays";
import type { Week } from "../src/lib/recovery";
import { legacyEventKey } from "../src/lib/eventId";
import { planEasyDays } from "../src/generate/recoveryPlan";

const UUID = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
const OTHER_UUID = "9a1c7d20-1b3e-4c5d-8f60-2e3f4a5b6c7d";
const WINDOW = { start: "2026-11-30", end: "2026-12-06" };
const STORED_WINDOW = { start: "2026-11-30", end: "2026-12-20" };
const TUNE_UP = { name: "Tune-up 10k", date: "2026-11-29" };
const schedule = { daysPerWeek: 4, sessionLengthMinutes: 60 };

const stored = (over: Partial<StoredEasyDays> = {}): StoredEasyDays => ({
  eventId: UUID,
  eventName: TUNE_UP.name,
  eventDate: TUNE_UP.date,
  window: WINDOW,
  weekdays: ["Monday", "Tuesday"],
  replaced: { weeklyStructure: [], sessions: [] },
  ...over,
});
const legacyStored = (over: Partial<StoredEasyDays> = {}): StoredEasyDays => {
  const { eventId: _, ...rest } = stored(over);
  return rest as StoredEasyDays;
};

const exercise = { name: "Squat", sets: 3, reps: "5", rir: "2", rest_seconds: 120, load_note: null, substitution_note: null };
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
const MON_TUE = { start: "2026-11-30", end: "2026-12-01" };

describe("easy days carry the event's permanent id", () => {
  it("puts the stored id of the event on the plan", () => {
    expect(easyDaysPlan({ ...TUNE_UP, id: UUID }, WINDOW, "2026-11-30")?.eventId).toBe(UUID);
  });

  it("uses the legacy key for an event with no id, and for an invalid id", () => {
    expect(easyDaysPlan(TUNE_UP, WINDOW, "2026-11-30")?.eventId).toBe(legacyEventKey(TUNE_UP));
    expect(easyDaysPlan({ ...TUNE_UP, id: "../x" }, WINDOW, "2026-11-30")?.eventId).toBe(legacyEventKey(TUNE_UP));
  });

  it("accepts an event whose id is a legacy key", () => {
    const id = legacyEventKey(TUNE_UP);
    expect(easyDaysPlan({ ...TUNE_UP, id }, WINDOW, "2026-11-30")?.eventId).toBe(id);
  });

  it("writes the plan's id onto the stored record", () => {
    const plan = easyDaysPlan({ ...TUNE_UP, id: UUID }, WINDOW, "2026-11-30");
    expect(easyDaysWeek(coachWeek, null, plan, schedule).easyDays?.eventId).toBe(UUID);
  });

  it("keeps the stored id and the replaced sessions when the same event continues under a new name", () => {
    const entered = easyDaysWeek(coachWeek, null, easyDaysPlan({ ...TUNE_UP, id: UUID }, MON_TUE, "2026-11-30"), schedule);
    const renamed = easyDaysPlan({ name: "Renamed 10k", date: "2026-11-29", id: UUID }, MON_TUE, "2026-12-01");
    const next = easyDaysWeek(entered.week, entered.easyDays, renamed, schedule);
    expect(next.easyDays?.eventId).toBe(UUID);
    expect(next.easyDays?.eventName).toBe("Renamed 10k");
    expect(next.easyDays?.replaced.sessions).toEqual(coachWeek.sessions.filter((s) => s.day === "Tuesday"));
  });

  it("keeps the replaced sessions when the same event id is re-dated and its window moves", () => {
    const entered = easyDaysWeek(coachWeek, null, easyDaysPlan({ ...TUNE_UP, id: UUID }, MON_TUE, "2026-11-30"), schedule);
    const redated = easyDaysPlan({ ...TUNE_UP, date: "2026-11-30", id: UUID }, { start: "2026-12-01", end: "2026-12-02" }, "2026-12-01");
    const next = easyDaysWeek(entered.week, entered.easyDays, redated, schedule);
    expect(next.easyDays?.eventId).toBe(UUID);
    expect(next.easyDays?.eventDate).toBe("2026-11-30");
    expect(next.easyDays?.replaced.sessions).toEqual(coachWeek.sessions.filter((s) => s.day === "Tuesday"));
  });

  it("writes the plan's id onto an old record with no id when the same event continues", () => {
    const entered = easyDaysWeek(coachWeek, null, easyDaysPlan(TUNE_UP, MON_TUE, "2026-11-30"), schedule);
    const old = legacyStored({ weekdays: entered.easyDays!.weekdays, replaced: entered.easyDays!.replaced, window: MON_TUE });
    const next = easyDaysWeek(entered.week, old, easyDaysPlan({ ...TUNE_UP, id: UUID }, MON_TUE, "2026-11-30"), schedule);
    expect(next.easyDays?.eventId).toBe(UUID);
    expect(next.easyDays?.replaced).toEqual(entered.easyDays?.replaced);
    expect(next.week).toEqual(entered.week);
  });
});

describe("sameEasyEvent", () => {
  it("matches by id when the stored record has one, whatever the name or date", () => {
    expect(sameEasyEvent(stored(), { name: "Renamed 10k", date: "2026-11-29", id: UUID })).toBe(true);
    expect(sameEasyEvent(stored(), { name: TUNE_UP.name, date: "2026-11-28", id: UUID })).toBe(true);
  });

  it("does not match a different id with the same name and date", () => {
    expect(sameEasyEvent(stored(), { ...TUNE_UP, id: OTHER_UUID })).toBe(false);
  });

  it("does not match an event with no id when the stored record has one and the name changed", () => {
    expect(sameEasyEvent(stored(), { name: "Renamed 10k", date: "2026-11-29" })).toBe(false);
  });

  it("matches an event with no stored id by its legacy key, even when the stored name differs", () => {
    expect(sameEasyEvent(stored({ eventId: legacyEventKey(TUNE_UP), eventName: "Other" }), TUNE_UP)).toBe(true);
  });

  it("treats an invalid id on the event as absent", () => {
    expect(sameEasyEvent(stored(), { ...TUNE_UP, id: "a/b/c" })).toBe(false);
    expect(sameEasyEvent(legacyStored(), { ...TUNE_UP, id: "a/b/c" })).toBe(true);
    expect(sameEasyEvent(legacyStored(), { ...TUNE_UP, id: 7 })).toBe(true);
  });

  it("matches a record written before ids by name and date, as before", () => {
    expect(sameEasyEvent(legacyStored(), TUNE_UP)).toBe(true);
    expect(sameEasyEvent(legacyStored(), { ...TUNE_UP, id: UUID })).toBe(true);
    expect(sameEasyEvent(legacyStored(), { name: "Renamed 10k", date: "2026-11-29", id: UUID })).toBe(false);
    expect(sameEasyEvent(legacyStored(), { name: TUNE_UP.name, date: "2026-11-28", id: UUID })).toBe(false);
  });

  it("treats an invalid id on the stored record as absent", () => {
    expect(sameEasyEvent(stored({ eventId: "../x" }), TUNE_UP)).toBe(true);
    expect(sameEasyEvent(stored({ eventId: "../x" }), { name: "Renamed 10k", date: "2026-11-29" })).toBe(false);
  });

  it("is false with no stored record", () => {
    expect(sameEasyEvent(null, { ...TUNE_UP, id: UUID })).toBe(false);
  });
});

describe("usableEasyDays", () => {
  it("accepts a record with no id", () => {
    const record = legacyStored();
    expect(usableEasyDays(record)).toBe(record);
  });

  it("accepts a record with an id", () => {
    const record = stored();
    expect(usableEasyDays(record)).toBe(record);
  });

  it.each([["null", null], ["a number", 7]])("accepts a record whose id is %s, and matches it by name and date", (_, eventId) => {
    const record = stored({ eventId: eventId as never });
    expect(usableEasyDays(record)).toBe(record);
    expect(sameEasyEvent(record, TUNE_UP)).toBe(true);
    expect(sameEasyEvent(record, { name: "Renamed 10k", date: "2026-11-29", id: UUID })).toBe(false);
  });
});

describe("sameEasyDays says whether the stored record needs a write", () => {
  it("is true for the same record", () => {
    expect(sameEasyDays(stored(), stored())).toBe(true);
    expect(sameEasyDays(legacyStored(), legacyStored())).toBe(true);
  });

  it("is false when the id differs", () => {
    expect(sameEasyDays(stored(), stored({ eventId: OTHER_UUID }))).toBe(false);
  });

  it("is false when the same id has a new name, date or window", () => {
    expect(sameEasyDays(stored(), stored({ eventName: "Renamed 10k" }))).toBe(false);
    expect(sameEasyDays(stored(), stored({ eventDate: "2026-11-28" }))).toBe(false);
    expect(sameEasyDays(stored(), stored({ window: { start: "2026-11-30", end: "2026-12-04" } }))).toBe(false);
  });

  it("is false when the weekdays differ", () => {
    expect(sameEasyDays(stored(), stored({ weekdays: ["Monday"] }))).toBe(false);
  });

  it("is false when only one record has an id, so an old record is rewritten with it", () => {
    expect(sameEasyDays(legacyStored(), stored())).toBe(false);
    expect(sameEasyDays(stored(), legacyStored())).toBe(false);
  });

  it("is false when a record with no id has a new name", () => {
    expect(sameEasyDays(legacyStored(), legacyStored({ eventName: "Renamed 10k" }))).toBe(false);
  });
});

describe("easyDaysMoved", () => {
  it("keeps the event id and the event's name, date and window", () => {
    const moved = easyDaysMoved(stored(), { Monday: "Wednesday" });
    expect(moved.eventId).toBe(UUID);
    expect(moved.weekdays).toEqual(["Tuesday", "Wednesday"]);
    expect(moved).toMatchObject({ eventName: TUNE_UP.name, eventDate: TUNE_UP.date, window: WINDOW });
  });
});

describe("planEasyDays keeps the stored window for the same event id", () => {
  const TODAY = "2026-12-01";
  const NEXT = { name: "Spring Marathon", date: "2027-03-20" };
  const db = {
    collection: () => ({ where: () => ({ where: () => ({ get: async () => ({ docs: [] }) }) }) }),
    doc: () => ({ get: async () => ({ get: () => null }) }),
  } as unknown as Firestore;
  const longStored = (over: Partial<StoredEasyDays> = {}) => stored({ window: STORED_WINDOW, ...over });

  it("keeps the stored window when the tune-up was renamed and its last day is unchanged", async () => {
    const plan = await planEasyDays(db, "u", null, [{ name: "Renamed 10k", date: "2026-11-29", id: UUID }, NEXT], TODAY, longStored());
    expect(plan?.window).toEqual(STORED_WINDOW);
    expect(plan?.eventName).toBe("Renamed 10k");
    expect(plan?.eventId).toBe(UUID);
  });

  it("recomputes the window when the same id is re-dated later, since the window no longer starts the day after", async () => {
    const plan = await planEasyDays(db, "u", null, [{ name: TUNE_UP.name, date: "2026-11-30", id: UUID }, NEXT], TODAY, longStored());
    expect(plan?.window.start).toBe("2026-12-01");
    expect(plan?.eventId).toBe(UUID);
  });

  it("recomputes the window when the same id is renamed and re-dated earlier", async () => {
    const plan = await planEasyDays(db, "u", null, [{ name: "Renamed 10k", date: "2026-11-28", id: UUID }, NEXT], TODAY, longStored());
    expect(plan?.window.start).toBe("2026-11-29");
    expect(plan?.eventName).toBe("Renamed 10k");
    expect(plan?.eventId).toBe(UUID);
  });

  it("recomputes the window for another id with the same name and date", async () => {
    const plan = await planEasyDays(db, "u", null, [{ ...TUNE_UP, id: OTHER_UUID }, NEXT], TODAY, longStored());
    expect(plan?.window.end).not.toBe(STORED_WINDOW.end);
    expect(plan?.eventId).toBe(OTHER_UUID);
  });

  it("recomputes for a later tune-up with the same name as the earlier one the stored id belongs to", async () => {
    const earlier = { ...TUNE_UP, date: "2026-11-22", id: UUID };
    const later = { ...TUNE_UP, id: OTHER_UUID };
    const plan = await planEasyDays(db, "u", null, [earlier, later, NEXT], TODAY,
      longStored({ eventDate: "2026-11-22", window: { start: "2026-11-23", end: "2026-12-13" } }));
    expect(plan?.eventId).toBe(OTHER_UUID);
    expect(plan?.window.start).toBe("2026-11-30");
  });

  it("keeps the stored window for a record with no id and the same name and date, and puts the event id on the plan", async () => {
    const plan = await planEasyDays(db, "u", null, [{ ...TUNE_UP, id: UUID }, NEXT], TODAY, legacyStored({ window: STORED_WINDOW }));
    expect(plan?.window).toEqual(STORED_WINDOW);
    expect(plan?.eventId).toBe(UUID);
  });

  it("treats an invalid id on the event as absent and matches the stored legacy key", async () => {
    const plan = await planEasyDays(db, "u", null, [{ ...TUNE_UP, id: "a/b" }, NEXT], TODAY,
      longStored({ eventId: legacyEventKey(TUNE_UP), eventName: "Other" }));
    expect(plan?.window).toEqual(STORED_WINDOW);
    expect(plan?.eventId).toBe(legacyEventKey(TUNE_UP));
  });

  it("matches an event with an end date only by its id", async () => {
    const plan = await planEasyDays(db, "u", null, [{ name: "Stage race", endDate: "2026-11-29", id: UUID }, NEXT], TODAY, longStored());
    expect(plan?.window).toEqual(STORED_WINDOW);
    expect(plan?.eventId).toBe(UUID);
  });
});

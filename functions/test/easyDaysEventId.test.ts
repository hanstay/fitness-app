import { describe, it, expect } from "vitest";
import type { Firestore } from "firebase-admin/firestore";
import {
  easyDaysPlan, easyDaysWeek, sameEasyDays, sameEasyEvent, usableEasyDays, type StoredEasyDays,
} from "../src/lib/easyDays";
import { legacyEventKey } from "../src/lib/eventId";
import { planEasyDays } from "../src/generate/recoveryPlan";

const UUID = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
const OTHER_UUID = "9a1c7d20-1b3e-4c5d-8f60-2e3f4a5b6c7d";
const WINDOW = { start: "2026-11-30", end: "2026-12-06" };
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
    const { easyDays } = easyDaysWeek(
      { weeklyStructure: [], sessions: [] }, null, plan, schedule
    );
    expect(easyDays?.eventId).toBe(UUID);
  });

  it("keeps the stored id when the same event continues under a new name", () => {
    const entered = easyDaysWeek({ weeklyStructure: [], sessions: [] }, null,
      easyDaysPlan({ ...TUNE_UP, id: UUID }, WINDOW, "2026-11-30"), schedule);
    const renamed = easyDaysPlan({ name: "Renamed 10k", date: "2026-11-29", id: UUID }, WINDOW, "2026-12-01");
    const next = easyDaysWeek(entered.week, entered.easyDays, renamed, schedule);
    expect(next.easyDays?.eventId).toBe(UUID);
    expect(next.easyDays?.eventName).toBe("Renamed 10k");
    expect(next.easyDays?.replaced).toEqual(entered.easyDays?.replaced);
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

  it("matches by the event's legacy key when it has no stored id", () => {
    const id = legacyEventKey(TUNE_UP);
    expect(sameEasyEvent(stored({ eventId: id }), TUNE_UP)).toBe(true);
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
});

describe("sameEasyDays", () => {
  it("compares by id when both have one", () => {
    expect(sameEasyDays(stored(), stored({ eventName: "Renamed 10k", eventDate: "2026-11-28" }))).toBe(true);
    expect(sameEasyDays(stored(), stored({ eventId: OTHER_UUID }))).toBe(false);
  });

  it("still compares the weekdays", () => {
    expect(sameEasyDays(stored(), stored({ weekdays: ["Monday"] }))).toBe(false);
  });

  it("falls back to name and date when either has no id", () => {
    expect(sameEasyDays(legacyStored(), legacyStored())).toBe(true);
    expect(sameEasyDays(legacyStored(), stored())).toBe(true);
    expect(sameEasyDays(stored(), legacyStored({ eventName: "Renamed 10k" }))).toBe(false);
  });
});

describe("planEasyDays keeps the stored window for the same event id", () => {
  const TODAY = "2026-12-01";
  const NEXT = { name: "Spring Marathon", date: "2027-03-20" };
  const db = {
    collection: () => ({ where: () => ({ where: () => ({ get: async () => ({ docs: [] }) }) }) }),
    doc: () => ({ get: async () => ({ get: () => null }) }),
  } as unknown as Firestore;
  const longStored = (over: Partial<StoredEasyDays> = {}) => stored({ window: { start: "2026-11-30", end: "2027-01-15" }, ...over });

  it("keeps the stored window when the tune-up was renamed", async () => {
    const plan = await planEasyDays(db, "u", null, [{ name: "Renamed 10k", date: "2026-11-29", id: UUID }, NEXT], TODAY, longStored());
    expect(plan?.window).toEqual({ start: "2026-11-30", end: "2027-01-15" });
    expect(plan?.eventName).toBe("Renamed 10k");
    expect(plan?.eventId).toBe(UUID);
  });

  it("keeps the stored window when the tune-up was re-dated", async () => {
    const plan = await planEasyDays(db, "u", null, [{ name: TUNE_UP.name, date: "2026-11-28", id: UUID }, NEXT], TODAY, longStored());
    expect(plan?.window).toEqual({ start: "2026-11-30", end: "2027-01-15" });
  });

  it("recomputes the window for another id with the same name and date", async () => {
    const plan = await planEasyDays(db, "u", null, [{ ...TUNE_UP, id: OTHER_UUID }, NEXT], TODAY, longStored());
    expect(plan?.window.end).not.toBe("2027-01-15");
    expect(plan?.eventId).toBe(OTHER_UUID);
  });

  it("still keeps the stored window for a record with no id and the same name and date", async () => {
    const plan = await planEasyDays(db, "u", null, [{ ...TUNE_UP, id: UUID }, NEXT], TODAY, longStored({ eventId: undefined }));
    expect(plan?.window).toEqual({ start: "2026-11-30", end: "2027-01-15" });
    expect(plan?.eventId).toBe(UUID);
  });

  it("treats an invalid id on the event as absent and matches the legacy record by name and date", async () => {
    const plan = await planEasyDays(db, "u", null, [{ ...TUNE_UP, id: "a/b" }, NEXT], TODAY, longStored({ eventId: legacyEventKey(TUNE_UP) }));
    expect(plan?.window).toEqual({ start: "2026-11-30", end: "2027-01-15" });
  });

  it("matches an undated tune-up with an end date only by its id", async () => {
    const plan = await planEasyDays(db, "u", null, [{ name: "Stage race", endDate: "2026-11-29", id: UUID }, NEXT], TODAY, longStored());
    expect(plan?.window).toEqual({ start: "2026-11-30", end: "2027-01-15" });
    expect(plan?.eventId).toBe(UUID);
  });
});

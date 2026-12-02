import { describe, it, expect } from "vitest";
import { eventIdEndingOn } from "../src/generate/afterRaceInputs";
import { legacyEventKey } from "../src/lib/eventId";

const UUID = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
const OTHER_UUID = "9a1c7d20-1b3e-4c5d-8f60-2e3f4a5b6c7d";
const LAST_DAY = "2026-11-29";

describe("eventIdEndingOn, which callers pass to afterRaceBriefFor and fall back to its date lookup when null", () => {
  it("is the id of the one event whose last day is the given day", () => {
    const events = [{ name: "Earlier", date: "2026-11-01", id: OTHER_UUID }, { name: "City Half", date: LAST_DAY, id: UUID }];
    expect(eventIdEndingOn(events, LAST_DAY)).toBe(UUID);
  });

  it("is null when no event ends on that day, so the caller uses the date lookup", () => {
    expect(eventIdEndingOn([{ name: "City Half", date: "2026-11-28", id: UUID }], LAST_DAY)).toBeNull();
    expect(eventIdEndingOn([], LAST_DAY)).toBeNull();
    expect(eventIdEndingOn(null, LAST_DAY)).toBeNull();
    expect(eventIdEndingOn(undefined, LAST_DAY)).toBeNull();
  });

  it("is null when two events end on that day, so the caller uses the date lookup", () => {
    const events = [{ name: "10k", date: LAST_DAY, id: UUID }, { name: "5k", date: LAST_DAY, id: OTHER_UUID }];
    expect(eventIdEndingOn(events, LAST_DAY)).toBeNull();
  });

  it("is null when a multi-day event and a one-day event end on that day", () => {
    const events = [{ name: "Stage race", date: "2026-11-27", endDate: LAST_DAY, id: UUID }, { name: "5k", date: LAST_DAY, id: OTHER_UUID }];
    expect(eventIdEndingOn(events, LAST_DAY)).toBeNull();
  });

  it("is the event's legacy key when it has no id or an invalid id", () => {
    const race = { name: "City Half", date: LAST_DAY };
    expect(eventIdEndingOn([race], LAST_DAY)).toBe(legacyEventKey(race));
    expect(eventIdEndingOn([{ ...race, id: "../x" }], LAST_DAY)).toBe(legacyEventKey(race));
  });

  it("uses the end date of a multi-day event, and of an event with an end date only", () => {
    expect(eventIdEndingOn([{ name: "Stage race", date: "2026-11-27", endDate: LAST_DAY, id: UUID }], LAST_DAY)).toBe(UUID);
    expect(eventIdEndingOn([{ name: "Stage race", date: "2026-11-27", endDate: LAST_DAY, id: UUID }], "2026-11-27")).toBeNull();
    expect(eventIdEndingOn([{ name: "Ultra", endDate: LAST_DAY, id: UUID }], LAST_DAY)).toBe(UUID);
  });

  it("skips events with no date", () => {
    expect(eventIdEndingOn([{ name: "Someday", id: UUID }], LAST_DAY)).toBeNull();
  });
});

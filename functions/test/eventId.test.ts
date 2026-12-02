import { describe, it, expect } from "vitest";
import { eventDocId, eventIdOf, legacyEventKey } from "../src/lib/eventId";
import { EVENT_ID } from "../src/lib/eventIdFormat";

const UUID = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
const race = { name: "City Doubles Race", date: "2026-11-29" };
const LEGACY = "2026-11-29_ce4dabbbc4";

describe("EVENT_ID", () => {
  it.each([
    ["a legacy key", LEGACY],
    ["a lowercase v4 uuid", UUID],
  ])("accepts %s", (_, id) => {
    expect(EVENT_ID.test(id)).toBe(true);
  });

  it.each([
    ["an empty string", ""],
    ["a path", "a/b/c"],
    ["a parent path", "../x"],
    ["a path ending in a legacy key", `a/${LEGACY}`],
    ["a legacy key with uppercase hex", "2026-11-29_CE4DABBBC4"],
    ["a legacy key with a short hash", "2026-11-29_ce4dabbbc"],
    ["a legacy key with a long hash", "2026-11-29_ce4dabbbc4f"],
    ["a legacy key with no hash", "2026-11-29"],
    ["a legacy key with a bad date", "2026-1-29_ce4dabbbc4"],
    ["an uppercase uuid", UUID.toUpperCase()],
    ["a braced uuid", `{${UUID}}`],
    ["a uuid without hyphens", UUID.replace(/-/g, "")],
    ["a uuid with a trailing newline", `${UUID}\n`],
    ["a legacy key with a trailing newline", `${LEGACY}\n`],
    ["a uuid with a path suffix", `${UUID}/x`],
  ])("rejects %s", (_, id) => {
    expect(EVENT_ID.test(id)).toBe(false);
  });
});

describe("legacyEventKey", () => {
  it("is the start date and a short hash of the trimmed, lower-cased name", () => {
    expect(legacyEventKey(race)).toBe(LEGACY);
    expect(legacyEventKey({ name: "  CITY doubles RACE ", date: "2026-11-29" })).toBe(LEGACY);
  });

  it("uses the end date when there is no start date", () => {
    expect(legacyEventKey({ name: "City Doubles Race", date: null, endDate: "2026-11-29" })).toBe(LEGACY);
  });

  it("ignores any id on the event", () => {
    expect(legacyEventKey({ ...race, id: UUID } as typeof race)).toBe(LEGACY);
  });
});

describe("eventIdOf", () => {
  it("is the legacy key for an event with no id, as today", () => {
    expect(eventIdOf(race)).toBe(legacyEventKey(race));
    expect(eventIdOf({ ...race, id: null })).toBe(legacyEventKey(race));
    expect(eventIdOf({ ...race, id: undefined })).toBe(legacyEventKey(race));
  });

  it("is a valid uuid id as it stands, whatever the name and date say", () => {
    expect(eventIdOf({ ...race, id: UUID })).toBe(UUID);
    expect(eventIdOf({ name: "Renamed Race", date: "2027-01-01", id: UUID })).toBe(UUID);
  });

  it("is a legacy-key id as it stands, so a renamed or re-dated event keeps its old key", () => {
    expect(eventIdOf({ ...race, id: LEGACY })).toBe(LEGACY);
    expect(eventIdOf({ name: "City Doubles Race Final", date: "2026-11-30", id: LEGACY })).toBe(LEGACY);
  });

  it("equals the computed key when the id is the legacy key", () => {
    expect(eventIdOf({ ...race, id: LEGACY })).toBe(legacyEventKey(race));
  });

  it.each([
    ["a path", "a/b/c"],
    ["a parent path", "../x"],
    ["an empty string", ""],
    ["a number", 123],
    ["an object", { a: 1 }],
    ["an uppercase uuid", UUID.toUpperCase()],
    ["a braced uuid", `{${UUID}}`],
    ["a legacy key with uppercase hex", "2026-11-29_CE4DABBBC4"],
  ])("treats %s as no id and falls back to the legacy key", (_, id) => {
    expect(eventIdOf({ ...race, id })).toBe(legacyEventKey(race));
  });

  it("gives an undated event with a uuid its uuid, never an undefined_ key", () => {
    const id = eventIdOf({ name: "Open Date Trail", date: null, id: UUID });
    expect(id).toBe(UUID);
    expect(id).not.toMatch(/^undefined/);
  });

  it("gives two events with the same name and date the same id when neither has one, and different ids when they do", () => {
    expect(eventIdOf(race)).toBe(eventIdOf({ ...race }));
    const other = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
    expect(eventIdOf({ ...race, id: UUID })).not.toBe(eventIdOf({ ...race, id: other }));
  });
});

describe("eventDocId", () => {
  it("is the event's id or legacy key when that is a valid event id", () => {
    expect(eventDocId(race)).toBe(LEGACY);
    expect(eventDocId({ ...race, id: UUID })).toBe(UUID);
    expect(eventDocId({ name: race.name, date: "2026-11-29/a/b", id: UUID })).toBe(UUID);
  });

  it.each([
    ["a date with a path in it", { name: race.name, date: "2026-11-29/a/b" }],
    ["a parent-path date", { name: race.name, date: "../x" }],
    ["a date with a time", { name: race.name, date: "2026-11-29T00:00" }],
    ["an end date with a path in it", { name: race.name, date: null, endDate: "2026-11-29/a" }],
    ["no date at all", { name: race.name, date: null }],
    ["a path-like id and a path-like date", { name: race.name, date: "2026-11-29/a/b", id: "a/b" }],
  ])("is null for %s, so it never becomes a doc path", (_, event) => {
    expect(eventDocId(event)).toBeNull();
  });
});

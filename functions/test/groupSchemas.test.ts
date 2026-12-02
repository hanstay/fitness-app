import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from "vitest";
import { programSchema, PROGRAM_SHARED_FIELDS, PROGRAM_INDIVIDUAL_FIELDS, groupEventInputSchema } from "../src/lib/schemas";
import { groupDetailsInputSchema, groupDetailsInputSchemaFor, groupEventsSchemaFor } from "../src/generate/groupDetailsInput";

describe("PROGRAM_SHARED_FIELDS / PROGRAM_INDIVIDUAL_FIELDS", () => {
  it("together cover exactly programSchema's keys, with no overlap", () => {
    const fullKeys = new Set(Object.keys(programSchema.shape));
    const shared = new Set(PROGRAM_SHARED_FIELDS);
    const individual = new Set(PROGRAM_INDIVIDUAL_FIELDS);

    for (const key of shared) expect(individual.has(key)).toBe(false);

    const covered = new Set([...shared, ...individual]);
    expect(covered).toEqual(fullKeys);
  });
});

describe("groupEventInputSchema", () => {
  it.each([
    ["a single-day event", { name: "Race", date: "2026-12-06" }],
    ["a multi-day event", { name: "Stage race", date: "2026-12-06", endDate: "2026-12-08" }],
    ["a one-day event whose endDate is its date", { name: "Race", date: "2026-12-06", endDate: "2026-12-06" }],
    ["a finish time", { name: "Race", date: "2026-12-06", finishTimeMinutes: 95.5 }],
    ["a finish time of a whole week", { name: "Race", date: "2026-12-06", finishTimeMinutes: 10080 }],
    ["null optional fields", { name: "Race", date: null, endDate: null, finishTimeMinutes: null }],
  ])("accepts %s", (_, event) => {
    expect(groupEventInputSchema.safeParse(event).success).toBe(true);
  });

  it.each([
    ["a zero finish time", { name: "Race", date: "2026-12-06", finishTimeMinutes: 0 }],
    ["a finish time over a week", { name: "Race", date: "2026-12-06", finishTimeMinutes: 10081 }],
    ["a negative finish time", { name: "Race", date: "2026-12-06", finishTimeMinutes: -10 }],
    ["an empty name", { name: "", date: "2026-12-06" }],
  ])("rejects %s", (_, event) => {
    expect(groupEventInputSchema.safeParse(event).success).toBe(false);
  });

  it("rejects an endDate before the date", () => {
    expect(groupEventInputSchema.safeParse({ name: "Stage race", date: "2026-12-08", endDate: "2026-12-06" }).success).toBe(false);
  });

  it.each([
    ["date", { name: "Race", date: "next Saturday" }],
    ["date", { name: "Race", date: "2026-13-45" }],
    ["endDate", { name: "Race", date: "2026-12-06", endDate: "soon" }],
  ])("rejects an invalid %s string: %o", (_, event) => {
    expect(groupEventInputSchema.safeParse(event).success).toBe(false);
  });
});

describe("groupDetailsInputSchema events caps", () => {
  const NOW = new Date("2026-11-30T12:00:00Z");
  beforeAll(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  });
  afterAll(() => {
    vi.useRealTimers();
  });

  const upcoming = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Upcoming ${i}`, date: `2027-01-${String(i + 1).padStart(2, "0")}` }));
  const past = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Past ${i}`, date: `2025-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}` }));
  const details = (events: unknown[]) => ({ goal: "Train together", daysPerWeek: 4, events });

  it.each([
    ["10 upcoming events", upcoming(10), true],
    ["11 upcoming events", upcoming(11), false],
    ["11 past events", past(11), true],
    ["10 upcoming and 40 past events, 50 in total", [...upcoming(10), ...past(40)], true],
    ["50 past events", past(50), true],
    ["10 upcoming and 41 past events, 51 in total", [...upcoming(10), ...past(41)], false],
    ["51 past events", past(51), false],
    ["10 upcoming and a multi-day event still running", [...upcoming(10), { name: "Stage race", date: "2026-11-29", endDate: "2026-12-01" }], false],
    ["10 upcoming and a multi-day event that ended yesterday", [...upcoming(10), { name: "Stage race", date: "2026-11-27", endDate: "2026-11-29" }], true],
    ["10 upcoming and an event today", [...upcoming(10), { name: "Today's race", date: "2026-11-30" }], false],
  ])("%s: accepted is %s", (_, events, accepted) => {
    expect(groupDetailsInputSchema.safeParse(details(events)).success).toBe(accepted);
  });
});

describe("groupDetailsInputSchemaFor and groupEventsSchemaFor take the caller's today", () => {
  const upcoming = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Upcoming ${i}`, date: `2027-01-${String(i + 1).padStart(2, "0")}` }));
  const details = (events: unknown[]) => ({ goal: "Train together", daysPerWeek: 4, events });
  const edge = { name: "Edge race", date: "2026-12-01" };

  it.each([
    ["the edge event ended yesterday", "2026-12-02", true],
    ["the edge event is today", "2026-12-01", false],
    ["the edge event is tomorrow", "2026-11-30", false],
  ])("10 upcoming plus one more: %s", (_, today, accepted) => {
    expect(groupDetailsInputSchemaFor(today).safeParse(details([...upcoming(10), edge])).success).toBe(accepted);
    expect(groupEventsSchemaFor(today).safeParse([...upcoming(10), edge]).success).toBe(accepted);
  });

  it("counts a multi-day event by its last day against the given today", () => {
    const stage = { name: "Stage race", date: "2026-11-29", endDate: "2026-12-01" };
    expect(groupEventsSchemaFor("2026-12-01").safeParse([...upcoming(10), stage]).success).toBe(false);
    expect(groupEventsSchemaFor("2026-12-02").safeParse([...upcoming(10), stage]).success).toBe(true);
  });

  it("keeps the 50-event total cap whatever today is", () => {
    const events = Array.from({ length: 51 }, (_, i) => ({ name: `Old ${i}`, date: "2020-01-01" }));
    expect(groupEventsSchemaFor("2026-12-01").safeParse(events).success).toBe(false);
  });

  it("counts an event with no date as upcoming whatever today is", () => {
    const undated = { name: "Someday race" };
    for (const today of ["2026-12-01", "2030-01-01", "2099-12-31"]) {
      expect(groupEventsSchemaFor(today).safeParse([...upcoming(10), undated]).success).toBe(false);
    }
  });

  it("accepts 50 events that are all past", () => {
    const events = Array.from({ length: 50 }, (_, i) => ({ name: `Old ${i}`, date: "2020-01-01" }));
    expect(groupEventsSchemaFor("2026-12-01").safeParse(events).success).toBe(true);
  });

  describe("against the default schema, which uses the UTC today", () => {
    afterEach(() => {
      vi.useRealTimers();
    });
    const at = (iso: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) });
    const accepts = (schema: { safeParse(v: unknown): { success: boolean } }, events: unknown[]) => schema.safeParse(details(events)).success;

    it("both refuse when the edge event is today in UTC and in the given zone", () => {
      at("2026-12-01T12:00:00Z");
      const events = [...upcoming(10), edge];
      expect(accepts(groupDetailsInputSchema, events)).toBe(false);
      expect(accepts(groupDetailsInputSchemaFor("2026-12-01"), events)).toBe(false);
    });

    it("both accept when the edge event is past in UTC and still past in a western zone", () => {
      at("2026-12-02T00:30:00Z");
      const events = [...upcoming(10), { name: "Edge race", date: "2026-11-30" }];
      expect(accepts(groupDetailsInputSchema, events)).toBe(true);
      expect(accepts(groupDetailsInputSchemaFor("2026-12-01"), events)).toBe(true);
    });

    it("differ when the zone is a day behind UTC and the edge event falls between", () => {
      at("2026-12-02T00:30:00Z");
      const events = [...upcoming(10), edge];
      expect(accepts(groupDetailsInputSchema, events)).toBe(true);
      expect(accepts(groupDetailsInputSchemaFor("2026-12-01"), events)).toBe(false);
    });
  });
});

describe("groupEventInputSchema with permanent event ids", () => {
  const UUID = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
  const LEGACY = "2026-12-06_ce4dabbbc4";

  it.each([
    ["a uuid id", UUID],
    ["a legacy-key id", LEGACY],
  ])("keeps %s through the parse instead of stripping it", (_, id) => {
    const parsed = groupEventInputSchema.safeParse({ name: "City Doubles Race", date: "2026-12-06", id });
    expect(parsed.success && parsed.data).toMatchObject({ name: "City Doubles Race", date: "2026-12-06", id });
  });

  it("accepts an event with no id and adds none", () => {
    const parsed = groupEventInputSchema.safeParse({ name: "City Doubles Race", date: "2026-12-06" });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data).not.toHaveProperty("id");
  });

  it.each([
    ["a path", "a/b/c"],
    ["a parent path", "../x"],
    ["an empty string", ""],
    ["a number", 123],
    ["null", null],
    ["an uppercase uuid", UUID.toUpperCase()],
    ["a braced uuid", `{${UUID}}`],
    ["a uuid with a trailing newline", `${UUID}\n`],
    ["a 300-character string", "a".repeat(300)],
  ])("rejects %s as the id", (_, id) => {
    expect(groupEventInputSchema.safeParse({ name: "City Doubles Race", date: "2026-12-06", id }).success).toBe(false);
  });

  it("keeps ids on every event of a group's details", () => {
    const events = [
      { name: "City Doubles Race", date: "2027-01-10", id: UUID },
      { name: "Alex's Birthday Run", date: "2027-02-10" },
    ];
    const parsed = groupDetailsInputSchema.safeParse({ goal: "Train together", daysPerWeek: 4, events });
    expect(parsed.success && parsed.data.events).toEqual(events);
  });
});

import { describe, it, expect } from "vitest";
import {
  programSchema, programJsonSchema, programOverviewJsonSchema, saveRaceDebriefInputSchema, raceDebriefRequestSchema, nextGoalInputSchema,
} from "../src/lib/schemas";

const UUID = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
const LEGACY = "2026-11-29_ce4dabbbc4";
const TIME_ZONE = "Asia/Singapore";
const ANSWERS = { outcome: "asHoped", finishTimeMinutes: 118, heldBack: null, body: "sore", next: "keepFit" };
const event = { name: "City Doubles Race", date: "2026-11-29", weeksOut: "~14 weeks", goal: "Finish strong." };

describe("a program's events keep their id through the zod parse (edge 20)", () => {
  const events = programSchema.shape.events;

  it.each([
    ["a uuid id", UUID],
    ["a legacy-key id", LEGACY],
  ])("keeps %s", (_, id) => {
    const parsed = events.safeParse([{ ...event, id }]);
    expect(parsed.success && parsed.data[0]).toMatchObject({ ...event, id });
  });

  it("parses an event with no id as before, adding none", () => {
    const parsed = events.safeParse([event]);
    expect(parsed.success && parsed.data).toEqual([event]);
  });

  it.each(["a/b/c", "../x", "", 123, UUID.toUpperCase(), `${UUID}\n`, "a".repeat(300)])("rejects the id %j", (id) => {
    expect(events.safeParse([{ ...event, id }]).success).toBe(false);
  });
});

describe("the events the model sees", () => {
  const eventProperties = (schema: { properties: { events: { items: { properties: object } } } }) => Object.keys(schema.properties.events.items.properties);

  it.each([
    ["programJsonSchema", programJsonSchema],
    ["programOverviewJsonSchema", programOverviewJsonSchema],
  ])("%s has no id property, so the model never invents one", (_, schema) => {
    expect(eventProperties(schema as never)).not.toContain("id");
  });
});

describe("the race debrief callables' event key", () => {
  const solo = { timeZone: TIME_ZONE };
  const parsers: Array<[string, (eventKey: unknown) => { success: boolean }]> = [
    ["saveRaceDebrief answers", (eventKey) => saveRaceDebriefInputSchema.safeParse({ eventKey, answers: ANSWERS, ...solo })],
    ["saveRaceDebrief skip", (eventKey) => saveRaceDebriefInputSchema.safeParse({ eventKey, skip: true, ...solo })],
    ["generateRaceDebrief and getAfterRace's request", (eventKey) => raceDebriefRequestSchema.safeParse({ eventKey, ...solo })],
    ["setNextGoal noEvent", (eventKey) => nextGoalInputSchema.safeParse({ eventKey, choice: "noEvent", ...solo })],
    ["setNextGoal event", (eventKey) => nextGoalInputSchema.safeParse({ eventKey, choice: "event", event: { name: "Half B", date: "2027-03-01" }, ...solo })],
  ];

  describe.each(parsers)("%s", (_, parse) => {
    it.each([
      ["a legacy key", LEGACY],
      ["a lowercase uuid", UUID],
    ])("accepts %s", (__, key) => {
      expect(parse(key).success).toBe(true);
    });

    it.each([
      ["a path", "a/b/c"],
      ["a parent path", "../x"],
      ["a path ending in a key", `users/${LEGACY}`],
      ["an empty string", ""],
      ["a number", 123],
      ["null", null],
      ["an uppercase legacy hash", "2026-11-29_CE4DABBBC4"],
      ["an uppercase uuid", UUID.toUpperCase()],
      ["a braced uuid", `{${UUID}}`],
      ["a uuid with a trailing slash", `${UUID}/`],
      ["a uuid with a trailing newline", `${UUID}\n`],
      ["a 300-character string", "a".repeat(300)],
    ])("rejects %s", (__, key) => {
      expect(parse(key).success).toBe(false);
    });
  });
});

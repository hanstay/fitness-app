import { describe, it, expect } from "vitest";
import { computeWeeksOut, reconcileEvents, formatPastEvents, pastEvents, isPastEvent } from "../src/lib/eventReconciliation";

describe("computeWeeksOut", () => {
  const today = new Date("2026-08-24T00:00:00Z");

  it("computes whole weeks between today and a future date", () => {
    // 2026-11-29 is ~97 days out — 14 weeks, not the "~42 weeks" a real
    // model produced without a today's-date anchor (the bug this fixes).
    expect(computeWeeksOut("2026-11-29", today)).toBe("~14 weeks");
  });

  it("floors negative day counts at zero for a same-day or past event", () => {
    expect(computeWeeksOut("2026-08-24", today)).toBe("~0 weeks");
    expect(computeWeeksOut("2026-01-01", today)).toBe("~0 weeks");
  });

  it("returns null for a missing date", () => {
    expect(computeWeeksOut(null, today)).toBeNull();
    expect(computeWeeksOut(undefined, today)).toBeNull();
  });

  it("returns null for an unparseable date", () => {
    expect(computeWeeksOut("not-a-date", today)).toBeNull();
  });
});

describe("reconcileEvents", () => {
  const today = new Date("2026-08-24T00:00:00Z");
  const llmEvents = [
    { name: "City Doubles Race", date: "2026-11-29", weeksOut: "~42 weeks", goal: "Complete doubles race with strong running splits." },
    { name: "Vietnam Trail Marathon", date: "2027-01-16", weeksOut: "~48 weeks", goal: "Finish the half-marathon distance." },
    { name: "30km Birthday Run", date: "2026-12-30", weeksOut: "~44 weeks", goal: "Build aerobic base for 30km." },
  ];

  it("keeps only the group's stated events when the group has stated any", () => {
    const groupEvents = [{ name: "City Doubles Race", date: "2026-11-29" }];
    const result = reconcileEvents(llmEvents, groupEvents, today);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe("City Doubles Race");
  });

  it("recomputes weeksOut for the kept event instead of trusting the model's", () => {
    const groupEvents = [{ name: "City Doubles Race", date: "2026-11-29" }];
    const result = reconcileEvents(llmEvents, groupEvents, today);
    expect(result[0].weeksOut).toBe("~14 weeks");
  });

  it("matches by name case-insensitively to reuse the model's goal text", () => {
    const groupEvents = [{ name: "city doubles race", date: "2026-11-29" }];
    const result = reconcileEvents(llmEvents, groupEvents, today);
    expect(result[0].goal).toBe("Complete doubles race with strong running splits.");
  });

  it("falls back to a generic goal when the model didn't propose a matching event", () => {
    const groupEvents = [{ name: "A New Race Nobody Mentioned", date: "2026-11-29" }];
    const result = reconcileEvents(llmEvents, groupEvents, today);
    expect(result[0].goal).toBe("Be ready for A New Race Nobody Mentioned.");
  });

  it("preserves the group's event order, not the model's", () => {
    const groupEvents = [
      { name: "30km Birthday Run", date: "2026-12-30" },
      { name: "City Doubles Race", date: "2026-11-29" },
    ];
    const result = reconcileEvents(llmEvents, groupEvents, today);
    expect(result.map((e) => e.name)).toEqual(["30km Birthday Run", "City Doubles Race"]);
  });

  it("when the group stated no events, keeps the model's own list but still recomputes weeksOut", () => {
    const result = reconcileEvents(llmEvents, [], today);
    expect(result).toHaveLength(3);
    expect(result.map((e) => e.name)).toEqual(llmEvents.map((e) => e.name));
    expect(result[0].weeksOut).toBe("~14 weeks");
    expect(result[0].goal).toBe(llmEvents[0].goal);
  });
});

describe("past events", () => {
  const today = new Date("2026-11-30T00:00:00Z");
  const events = [
    { name: "Hyrox Singapore", date: "2026-11-22" },
    { name: "Trail Marathon", date: "2027-01-16" },
  ];

  it("drops past events from the targets and their weeksOut", () => {
    expect(reconcileEvents([], events, today).map((e) => e.name)).toEqual(["Trail Marathon"]);
    const llm = events.map((e) => ({ ...e, weeksOut: "~0 weeks", goal: "g" }));
    expect(reconcileEvents(llm, [], today).map((e) => e.name)).toEqual(["Trail Marathon"]);
  });

  it("tells the coach a past event is done, including when the goal names it", () => {
    const text = formatPastEvents(pastEvents(events, "2026-11-30"), "Sub-90 at Hyrox Singapore");
    expect(text).toContain("- Hyrox Singapore on 2026-11-22");
    expect(text).toContain("NOT targets");
    expect(text).toContain("The goal text mentions Hyrox Singapore, which is already done.");
    expect(formatPastEvents([], "x")).toBe("");
    expect(formatPastEvents([{ name: "Stage race", date: null, endDate: "2026-11-22" }])).toContain("- Stage race on 2026-11-22");
  });

  it("is upcoming again once its date moves to today or later", () => {
    expect(isPastEvent({ name: "Hyrox", date: "2026-11-30" }, "2026-11-30")).toBe(false);
    expect(isPastEvent({ name: "Hyrox", date: null }, "2026-11-30")).toBe(false);
  });

  it("keeps a multi-day event upcoming until its last day has passed", () => {
    const stageRace = { name: "Stage race", date: "2026-11-20", endDate: "2026-11-22" };
    expect(isPastEvent(stageRace, "2026-11-21")).toBe(false);
    expect(isPastEvent(stageRace, "2026-11-23")).toBe(true);
  });
});

describe("reconcileEvents with permanent event ids", () => {
  const today = new Date("2026-08-24T00:00:00Z");
  const UUID = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
  const llmEvents = [{ name: "City Doubles Race", date: "2026-11-29", weeksOut: "~42 weeks", goal: "Complete doubles race with strong running splits." }];

  it("carries a stated event's uuid id onto the program event (edge 20)", () => {
    const stated = [{ name: "City Doubles Race", date: "2026-11-29", id: UUID }];
    expect(reconcileEvents(llmEvents, stated, today)[0]).toMatchObject({ name: "City Doubles Race", id: UUID, goal: llmEvents[0].goal });
  });

  it("carries a legacy-key id", () => {
    const stated = [{ name: "City Doubles Race", date: "2026-11-29", id: "2026-11-29_ce4dabbbc4" }];
    expect(reconcileEvents(llmEvents, stated, today)[0]).toMatchObject({ id: "2026-11-29_ce4dabbbc4" });
  });

  it("keeps each id on its own event when the model's goal text is matched by name", () => {
    const other = "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d";
    const stated = [
      { name: "30km Birthday Run", date: "2026-12-30", id: other },
      { name: "City Doubles Race", date: "2026-11-29", id: UUID },
    ];
    const result = reconcileEvents(llmEvents, stated, today);
    expect(result.map((e) => [e.name, (e as { id?: string }).id])).toEqual([["30km Birthday Run", other], ["City Doubles Race", UUID]]);
  });

  it("leaves id off an event stated without one, so today's data is unchanged", () => {
    const [event] = reconcileEvents(llmEvents, [{ name: "City Doubles Race", date: "2026-11-29" }], today);
    expect(event).not.toHaveProperty("id");
    expect(event).toEqual({ name: "City Doubles Race", date: "2026-11-29", weeksOut: "~14 weeks", goal: llmEvents[0].goal });
  });

  it("does not carry an id that is not a valid event id", () => {
    const stated = [{ name: "City Doubles Race", date: "2026-11-29", id: "a/b/c" }];
    expect(reconcileEvents(llmEvents, stated, today)[0]).not.toHaveProperty("id");
  });

  it("strips an id the model put on its own events when nothing is stated", () => {
    const modelEvents = [{ ...llmEvents[0], id: UUID }];
    const [event] = reconcileEvents(modelEvents, [], today);
    expect(event).not.toHaveProperty("id");
    expect(event).toMatchObject({ name: "City Doubles Race" });
  });

  it("does not take an id from the model's event matched by name", () => {
    const modelEvents = [{ ...llmEvents[0], id: UUID }];
    const [event] = reconcileEvents(modelEvents, [{ name: "City Doubles Race", date: "2026-11-29" }], today);
    expect(event).not.toHaveProperty("id");
  });
});

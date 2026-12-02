import { describe, it, expect, vi, afterEach } from "vitest";
// @ts-expect-error: a browser module with no types
import { isPastEvent, splitEvents, collectEvents, shiftEndDate, keptFieldsOf, eventsForEditing, eventsWithIds } from "../../public/js/events-editor.js";
// @ts-expect-error: a browser module with no types
import * as editorModule from "../../public/js/events-editor.js";
import { legacyEventKey as nodeLegacyKey } from "../src/lib/eventId";
import { reconcileEvents } from "../src/lib/eventReconciliation";

const TODAY = "2026-11-30";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("isPastEvent", () => {
  it.each([
    ["a single-day event before today", { name: "Race", date: "2026-11-29" }, true],
    ["a single-day event today", { name: "Race", date: "2026-11-30" }, false],
    ["a multi-day event before its endDate", { name: "Stage race", date: "2026-11-28", endDate: "2026-12-01" }, false],
    ["a multi-day event on its endDate", { name: "Stage race", date: "2026-11-28", endDate: "2026-11-30" }, false],
    ["a multi-day event the day after its endDate", { name: "Stage race", date: "2026-11-27", endDate: "2026-11-29" }, true],
    ["an undated event", { name: "Someday", date: null }, false],
  ])("%s: past is %s", (_, event, past) => {
    expect(isPastEvent(event, TODAY)).toBe(past);
  });
});

describe("splitEvents", () => {
  it("tags past events and keeps a running multi-day event upcoming, in order", () => {
    const done = { name: "Done", date: "2026-11-01" };
    const running = { name: "Stage race", date: "2026-11-29", endDate: "2026-12-01" };
    const later = { name: "Later", date: "2027-02-01" };
    const undated = { name: "Someday", date: null };
    expect(splitEvents([done, running, later, undated], TODAY)).toEqual({ upcoming: [running, later, undated], past: [done] });
  });

  it("is empty for no events", () => {
    expect(splitEvents(null, TODAY)).toEqual({ upcoming: [], past: [] });
  });
});

describe("collectEvents", () => {
  const row = (name: string, date: string, keptFields: Record<string, unknown> = {}) => ({
    keptFields,
    querySelector: (selector: string) => ({ ".event-name": { value: name }, ".event-date": { value: date } } as Record<string, { value: string }>)[selector],
  });
  const container = (rows: ReturnType<typeof row>[]) => ({
    querySelectorAll: (selector: string) => (selector === ".event-row" ? rows : []),
  });

  it("keeps every named row, past ones too, with their endDate and finish time", () => {
    const rows = [
      row(" Upcoming ", "2027-02-01"),
      row("Undated", ""),
      row("", "2027-03-01"),
      row("Stage race", "2026-11-01", { endDate: "2026-11-03", finishTimeMinutes: 600 }),
      row("Hyrox", "2026-10-01", { finishTimeMinutes: 85 }),
    ];
    expect(collectEvents(container(rows))).toEqual([
      { name: "Upcoming", date: "2027-02-01", id: expect.stringMatching(UUID) },
      { name: "Undated", date: null, id: expect.stringMatching(UUID) },
      { name: "Stage race", date: "2026-11-01", endDate: "2026-11-03", finishTimeMinutes: 600, id: expect.stringMatching(UUID) },
      { name: "Hyrox", date: "2026-10-01", finishTimeMinutes: 85, id: expect.stringMatching(UUID) },
    ]);
  });

  it("never saves an endDate before the date", () => {
    const rows = [row("Stage race", "2026-12-10", { endDate: "2026-11-03", finishTimeMinutes: 600 })];
    expect(collectEvents(container(rows))).toEqual([{ name: "Stage race", date: "2026-12-10", finishTimeMinutes: 600, id: expect.stringMatching(UUID) }]);
  });

  describe("event ids", () => {
    const existing = "2026-10-01_0123456789";
    const uuid = "123e4567-e89b-42d3-a456-426614174000";
    const rowFor = (event: Record<string, unknown>, name = event.name as string, date = (event.date as string) ?? "") =>
      row(name, date, keptFieldsOf(event));

    it("keptFieldsOf carries the id with the other kept fields", () => {
      expect(keptFieldsOf({ name: "Hyrox", date: "2026-10-01", id: existing, endDate: "2026-10-02", finishTimeMinutes: 85 })).toEqual({
        id: existing, endDate: "2026-10-02", finishTimeMinutes: 85,
      });
    });

    it("keeps an existing id through a rename and a date change", () => {
      const event = { name: "Hyrox", date: "2026-10-01", id: existing, finishTimeMinutes: 85 };
      expect(collectEvents(container([rowFor(event, "Renamed Hyrox", "2026-10-08")]))).toEqual([
        { name: "Renamed Hyrox", date: "2026-10-08", finishTimeMinutes: 85, id: existing },
      ]);
    });

    it("never overwrites an existing uuid", () => {
      const event = { name: "A", date: null, id: uuid };
      expect(collectEvents(container([rowFor(event)]))[0].id).toBe(uuid);
    });

    it("assigns a fresh uuid to a row without an id, different for each row", () => {
      const out = collectEvents(container([row("A", "2027-01-01"), row("B", "2027-01-01")]));
      expect(out[0].id).toMatch(UUID);
      expect(out[1].id).toMatch(UUID);
      expect(out[0].id).not.toBe(out[1].id);
    });

    it.each([["a/b"], [""], [123], ["2026-10-01_ABCDEF0123"]])("replaces the invalid id %j with a uuid", (bad) => {
      const out = collectEvents(container([row("A", "2027-01-01", { id: bad })]));
      expect(out[0].id).toMatch(UUID);
    });

    it("keeps the id it gives an id-less row across repeated saves", () => {
      const r = row("A", "2027-01-01");
      const first = collectEvents(container([r]));
      const second = collectEvents(container([r]));
      expect(first[0].id).toMatch(UUID);
      expect(second[0].id).toBe(first[0].id);
      expect(r.keptFields.id).toBe(first[0].id);
    });

    it("does not add an id to a row without a name", () => {
      expect(collectEvents(container([row("  ", "2027-01-01")]))).toEqual([]);
    });

    it("returns no events and no ids for an empty editor", () => {
      expect(collectEvents(container([]))).toEqual([]);
    });
  });
});

describe("eventsForEditing", () => {
  const today = "2026-12-02";
  const rowFor = (event: Record<string, unknown>, name: string) => ({
    keptFields: keptFieldsOf(event),
    querySelector: (selector: string) => ({ ".event-name": { value: name }, ".event-date": { value: (event.date as string) ?? "" } } as Record<string, { value: string }>)[selector],
  });

  it("stamps legacy events so a renamed row keeps the old key", async () => {
    const legacy = { name: "Hyrox London", date: "2027-03-01" };
    const { upcoming } = await eventsForEditing([legacy], today);
    expect(upcoming[0].id).toBe(nodeLegacyKey(legacy as never));
    const rows = [rowFor(upcoming[0], "Hyrox Manchester")];
    const saved = collectEvents({ querySelectorAll: () => rows });
    expect(saved).toEqual([{ name: "Hyrox Manchester", date: "2027-03-01", id: nodeLegacyKey(legacy as never) }]);
  });

  it("returns past events with their stamped ids, split from upcoming", async () => {
    const pastEvent = { name: "Harbour 10K", date: "2026-03-01", finishTimeMinutes: 55 };
    const next = { name: "Spring Marathon", date: "2027-04-04" };
    const { upcoming, past } = await eventsForEditing([pastEvent, next], today);
    expect(past).toEqual([{ ...pastEvent, id: nodeLegacyKey(pastEvent as never) }]);
    expect(upcoming).toEqual([{ ...next, id: nodeLegacyKey(next as never) }]);
  });

  it("gives undated events a uuid and handles no events", async () => {
    const { upcoming } = await eventsForEditing([{ name: "Someday Swim", date: null }], today);
    expect(upcoming[0].id).toMatch(UUID);
    expect(await eventsForEditing([], today)).toEqual({ upcoming: [], past: [] });
  });
});

describe("when the browser cannot hash", () => {
  const today = "2026-12-02";
  const events = [{ name: "Harbour 10K", date: "2026-03-01" }, { name: "Spring Marathon", date: "2027-04-04" }];
  afterEach(() => vi.unstubAllGlobals());

  it("eventsForEditing falls back to the unstamped split", async () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => real.getRandomValues(a), randomUUID: () => real.randomUUID() });
    expect(await eventsForEditing(events, today)).toEqual(splitEvents(events, today));
  });

  it("eventsWithIds returns the events unchanged", async () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) });
    expect(await eventsWithIds(events)).toEqual(events);
  });

  it("collectEvents still gives a valid uuid without crypto.randomUUID", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (a: Uint8Array) => real.getRandomValues(a), subtle: real.subtle });
    const rows = [{ keptFields: {}, querySelector: (sel: string) => ({ ".event-name": { value: "A" }, ".event-date": { value: "2027-01-01" } } as Record<string, { value: string }>)[sel] }];
    let out: Array<{ id: string }> = [];
    expect(() => { out = collectEvents({ querySelectorAll: () => rows }); }).not.toThrow();
    expect(out[0].id).toMatch(UUID);
  });

  it("eventsWithIds stamps when hashing works", async () => {
    expect((await eventsWithIds(events)).map((e: { id: string }) => e.id)).toEqual(events.map((e) => nodeLegacyKey(e as never)));
  });
});

describe("shiftEndDate", () => {
  it("moves the end date with a changed date, keeping the span", () => {
    expect(shiftEndDate("2026-11-03", "2026-11-01", "2026-12-30")).toBe("2027-01-01");
    expect(shiftEndDate("2026-11-03", "2026-11-01", "2026-10-30")).toBe("2026-11-01");
  });

  it("has nothing to shift without an end date, or once the date is cleared", () => {
    expect(shiftEndDate(undefined, "2026-11-01", "2026-12-01")).toBeNull();
    expect(shiftEndDate("2026-11-03", "2026-11-01", "")).toBeNull();
  });
});

describe("a reconciled multi-day event on the Program page", () => {
  it("stays upcoming while it is running", () => {
    const [stageRace] = reconcileEvents([], [{ name: "Stage race", date: "2026-11-20", endDate: "2026-11-22" }], new Date("2026-11-21T00:00:00Z"));
    expect(stageRace.endDate).toBe("2026-11-22");
    expect(splitEvents([stageRace], "2026-11-21").upcoming).toEqual([stageRace]);
  });
});

describe("saving the Profile events editor", () => {
  const editor = (name: string) => (editorModule as unknown as Record<string, unknown>)[name] as (...args: unknown[]) => unknown;
  const mergeEventsForSave = (upcoming: unknown, keptPast: unknown) => editor("mergeEventsForSave")(upcoming, keptPast) as Array<Record<string, unknown>>;
  const removePastEvent = (past: unknown, index: number) => editor("removePastEvent")(past, index) as Array<Record<string, unknown>>;

  const past = [
    { name: "City Doubles Race", date: "2026-10-12", finishTimeMinutes: 118 },
    { name: "Harbour 10K", date: "2026-03-01", endDate: "2026-03-02" },
    { name: "Hill Climb", date: "2025-06-14" },
  ];
  const upcoming = [{ name: "Spring Marathon", date: "2027-04-04" }, { name: "Someday Swim", date: null }];

  it("are functions of the events editor module", () => {
    expect(typeof editor("mergeEventsForSave")).toBe("function");
    expect(typeof editor("removePastEvent")).toBe("function");
  });

  it("writes back the upcoming rows and every kept past event, losing none", () => {
    const saved = mergeEventsForSave(upcoming, past);
    expect(saved).toHaveLength(5);
    for (const e of [...upcoming, ...past]) expect(saved).toContainEqual(e);
  });

  it("keeps each past event's finish time and end date untouched", () => {
    const saved = mergeEventsForSave([], past);
    expect(saved).toEqual(past);
  });

  it("lists upcoming events first, then past ones, each group in the order given", () => {
    expect(mergeEventsForSave(upcoming, past).map((e) => e.name)).toEqual([
      "Spring Marathon", "Someday Swim", "City Doubles Race", "Harbour 10K", "Hill Climb",
    ]);
  });

  it("gives the same result when run again on its own output split back apart", () => {
    const once = mergeEventsForSave(upcoming, past);
    const { upcoming: up, past: pa } = splitEvents(once, "2026-12-02");
    expect(mergeEventsForSave(up, pa)).toEqual(once);
  });

  it("writes an edited upcoming event and leaves past events as they were", () => {
    const edited = [{ name: "Spring Marathon Relay", date: "2027-04-11" }, upcoming[1]];
    const saved = mergeEventsForSave(edited, past);
    expect(saved.slice(0, 2)).toEqual(edited);
    expect(saved.slice(2)).toEqual(past);
    expect(saved.map((e) => e.name)).not.toContain("Spring Marathon");
  });

  it("writes only the past events when every upcoming row was removed", () => {
    expect(mergeEventsForSave([], past)).toEqual(past);
  });

  it("writes only the upcoming rows when no past events are kept", () => {
    expect(mergeEventsForSave(upcoming, [])).toEqual(upcoming);
    expect(mergeEventsForSave([], [])).toEqual([]);
  });

  it("does not dedupe: the same event in both lists is kept twice", () => {
    const same = { name: "City Doubles Race", date: "2026-10-12", finishTimeMinutes: 118 };
    const saved = mergeEventsForSave([{ ...same, finishTimeMinutes: 125, endDate: "2026-10-13" }], [same]);
    expect(saved).toEqual([{ ...same, finishTimeMinutes: 125, endDate: "2026-10-13" }, same]);
  });

  it("keeps an upcoming row dated in the past, as the page may have crossed midnight or the date was typed", () => {
    const late = { name: "Late Run", date: "2020-01-01" };
    expect(mergeEventsForSave([late, ...upcoming], past)).toEqual([late, ...upcoming, ...past]);
    expect(mergeEventsForSave([late], [])).toEqual([late]);
  });

  it("keeps an upcoming row sharing a name with a past event but not its date", () => {
    const sameName = { name: "City Doubles Race", date: "2027-10-11" };
    const saved = mergeEventsForSave([sameName], past);
    expect(saved).toEqual([sameName, ...past]);
  });

  it("does not change its inputs or return either of them", () => {
    const copies = structuredClone({ upcoming, past });
    const saved = mergeEventsForSave(upcoming, past);
    expect({ upcoming, past }).toEqual(copies);
    expect(saved).not.toBe(upcoming);
    expect(saved).not.toBe(past);
  });

  it("removes only the chosen past event, keeping the others in order", () => {
    expect(removePastEvent(past, 1)).toEqual([past[0], past[2]]);
    expect(removePastEvent(past, 0)).toEqual([past[1], past[2]]);
    expect(removePastEvent(past, 2)).toEqual([past[0], past[1]]);
  });

  it("removes nothing for an index that is not there, and does not change its input", () => {
    const copy = structuredClone(past);
    expect(removePastEvent(past, 7)).toEqual(past);
    expect(removePastEvent(past, -1)).toEqual(past);
    removePastEvent(past, 0);
    expect(past).toEqual(copy);
  });

  it("drops a removed past event from the save and nothing else", () => {
    const saved = mergeEventsForSave(upcoming, removePastEvent(past, 1));
    expect(saved.map((e) => e.name)).toEqual(["Spring Marathon", "Someday Swim", "City Doubles Race", "Hill Climb"]);
  });
});

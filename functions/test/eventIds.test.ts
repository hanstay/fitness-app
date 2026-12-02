import { describe, it, expect, vi, afterEach } from "vitest";
// @ts-expect-error: a browser module with no types
import * as eventIds from "../../public/js/event-ids.js";
import { legacyEventKey as nodeLegacyKey } from "../src/lib/eventId";
import { EVENT_ID } from "../src/lib/eventIdFormat";

type Ev = Record<string, unknown>;
const legacyEventKey = (e: Ev) => (eventIds as Record<string, (e: Ev) => Promise<string>>).legacyEventKey(e);
const newEventId = () => (eventIds as Record<string, () => string>).newEventId();
const withEventIds = (events: Ev[]) => (eventIds as Record<string, (e: Ev[]) => Promise<Ev[]>>).withEventIds(events);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("legacyEventKey in the browser", () => {
  it.each([
    ["a plain name", { name: "Spring Marathon", date: "2027-04-04" }],
    ["a name with surrounding spaces and capitals", { name: "  HYROX London ", date: "2026-10-01" }],
    ["a non-ASCII name", { name: "Zürich İstanbul Run ", date: "2026-05-17" }],
    ["an emoji name", { name: "Beach 🏖️ Run", date: "2026-07-04" }],
    ["an event with only an endDate", { name: "Stage race", date: null, endDate: "2026-11-03" }],
    ["a dated event with an endDate", { name: "Stage race", date: "2026-11-01", endDate: "2026-11-03" }],
  ])("equals the server key for %s", async (_, event) => {
    expect(await legacyEventKey(event)).toBe(nodeLegacyKey(event as never));
  });

  it("matches the legacy key format", async () => {
    expect(await legacyEventKey({ name: "Race", date: "2027-01-01" })).toMatch(/^\d{4}-\d{2}-\d{2}_[0-9a-f]{10}$/);
  });

  it("ignores case and surrounding spaces in the name", async () => {
    expect(await legacyEventKey({ name: " RACE ", date: "2027-01-01" })).toBe(await legacyEventKey({ name: "race", date: "2027-01-01" }));
  });
});

describe("EVENT_ID in the browser", () => {
  it("has the same pattern as the server", () => {
    expect((eventIds as { EVENT_ID: RegExp }).EVENT_ID.source).toBe(EVENT_ID.source);
    expect((eventIds as { EVENT_ID: RegExp }).EVENT_ID.flags).toBe(EVENT_ID.flags);
  });
});

describe("without crypto.randomUUID or crypto.subtle", () => {
  afterEach(() => vi.unstubAllGlobals());
  const onlyRandomValues = () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: <T extends ArrayBufferView>(a: T) => real.getRandomValues(a as never) as T });
  };

  it("newEventId still makes distinct v4 uuids the server accepts", () => {
    onlyRandomValues();
    const a = newEventId();
    expect(a).toMatch(UUID);
    expect(EVENT_ID.test(a)).toBe(true);
    expect(newEventId()).not.toBe(a);
  });

  it("withEventIds never gives a dated event a uuid in place of its legacy key", async () => {
    onlyRandomValues();
    const out = await withEventIds([{ name: "Harbour 10K", date: "2026-03-01" }]).catch(() => null);
    if (out) expect(out[0].id).not.toMatch(UUID);
  });

  it("withEventIds still stamps undated events and keeps stored ids", async () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: <T extends ArrayBufferView>(a: T) => real.getRandomValues(a as never) as T, subtle: real.subtle });
    const uuid = "123e4567-e89b-42d3-a456-426614174000";
    const out = await withEventIds([{ name: "Someday", date: null }, { name: "Kept", date: null, id: uuid }]);
    expect(out[0].id).toMatch(UUID);
    expect(out[1].id).toBe(uuid);
  });
});

describe("newEventId", () => {
  it("is a lowercase v4 uuid accepted by the server pattern, and differs each call", () => {
    const a = newEventId();
    expect(a).toMatch(UUID);
    expect(EVENT_ID.test(a)).toBe(true);
    expect(newEventId()).not.toBe(a);
  });
});

describe("withEventIds", () => {
  it("returns an empty list for no events", async () => {
    expect(await withEventIds([])).toEqual([]);
  });

  it("stamps a dated event with its legacy key and keeps other fields", async () => {
    const event = { name: "Harbour 10K", date: "2026-03-01", endDate: "2026-03-02", finishTimeMinutes: 55 };
    const [stamped] = await withEventIds([event]);
    expect(stamped).toEqual({ ...event, id: nodeLegacyKey(event as never) });
  });

  it("stamps an undated event with a uuid, never undefined_", async () => {
    const [stamped] = await withEventIds([{ name: "Someday Swim", date: null }]);
    expect(stamped.id).toMatch(UUID);
    const [missing] = await withEventIds([{ name: "Someday Swim" }]);
    expect(missing.id).toMatch(UUID);
  });

  it("never overwrites a valid id, legacy or uuid", async () => {
    const uuid = "123e4567-e89b-42d3-a456-426614174000";
    const events = [
      { name: "Renamed", date: "2026-03-01", id: "2026-03-01_0123456789" },
      { name: "Fresh", date: "2027-01-01", id: uuid },
      { name: "Undated", date: null, id: uuid.replace("123e", "abcd") },
    ];
    expect(await withEventIds(events)).toEqual(events);
  });

  it.each([["a/b"], [""], [123], [null], ["../x"], ["2026-03-01_ABCDEF0123"], ["{123e4567-e89b-42d3-a456-426614174000}"]])(
    "replaces the invalid id %j",
    async (bad) => {
      const event = { name: "Race", date: "2027-01-01", id: bad };
      const [stamped] = await withEventIds([event]);
      expect(stamped.id).toBe(nodeLegacyKey(event as never));
      const [undated] = await withEventIds([{ name: "Race", date: null, id: bad }]);
      expect(undated.id).toMatch(UUID);
    },
  );

  it("gives the first of identical name and date the legacy key and later ones uuids", async () => {
    const same = { name: "City Doubles", date: "2026-10-12" };
    const out = await withEventIds([same, { ...same }, { ...same, name: "CITY DOUBLES " }]);
    expect(out[0].id).toBe(nodeLegacyKey(same as never));
    expect(out[1].id).toMatch(UUID);
    expect(out[2].id).toMatch(UUID);
    expect(new Set(out.map((e) => e.id)).size).toBe(3);
  });

  it("lets a later event keep the legacy key by id when an earlier twin has none", async () => {
    const same = { name: "City Doubles", date: "2026-10-12" };
    const key = nodeLegacyKey(same as never);
    const out = await withEventIds([{ ...same }, { ...same, id: key }]);
    expect(out[0].id).toMatch(UUID);
    expect(out[1].id).toBe(key);
  });

  it("collects stored ids before handing out legacy keys", async () => {
    const a = { name: "Event A", date: "2026-10-12" };
    const key = nodeLegacyKey(a as never);
    const out = await withEventIds([{ name: "Event B", date: "2026-10-12", id: key }, { ...a }]);
    expect(out[0].id).toBe(key);
    expect(out[1].id).toMatch(UUID);
  });

  it("keeps a repeated stored id on the first event only", async () => {
    const uuid = "123e4567-e89b-42d3-a456-426614174000";
    const out = await withEventIds([
      { name: "A", date: "2027-01-01", id: uuid },
      { name: "B", date: "2027-02-01", id: uuid },
      { name: "C", date: null, id: uuid },
    ]);
    expect(out[0].id).toBe(uuid);
    expect(out[1].id).toMatch(UUID);
    expect(out[2].id).toMatch(UUID);
    expect(new Set(out.map((e) => e.id)).size).toBe(3);
  });

  it("does not throw on a missing or non-string name, and gives it a uuid", async () => {
    const out = await withEventIds([{ date: "2027-01-01" }, { name: 5, date: null }, { name: null, date: null }]);
    for (const e of out) expect(e.id).toMatch(UUID);
  });

  it.each([["2026-5-1"], ["not a date"], ["2026-05-01T00:00"]])("gives an event with the malformed date %j a uuid", async (date) => {
    const [stamped] = await withEventIds([{ name: "Race", date }]);
    expect(stamped.id).toMatch(UUID);
    const [ended] = await withEventIds([{ name: "Race", date: null, endDate: date }]);
    expect(ended.id).toMatch(UUID);
  });

  it("treats an empty date with no endDate as undated", async () => {
    const [stamped] = await withEventIds([{ name: "Race", date: "" }]);
    expect(stamped.id).toMatch(UUID);
  });

  it("keys a whitespace-only name like any other name", async () => {
    const event = { name: "   ", date: "2027-01-01" };
    const [stamped] = await withEventIds([event]);
    expect(stamped.id).toBe(nodeLegacyKey(event as never));
  });

  it("gives every event a distinct valid id", async () => {
    const out = await withEventIds([
      { name: "A", date: "2027-01-01" },
      { name: "B", date: "2027-01-01" },
      { name: "C", date: null },
      { name: "D", date: null },
    ]);
    for (const e of out) expect(EVENT_ID.test(String(e.id))).toBe(true);
    expect(new Set(out.map((e) => e.id)).size).toBe(4);
  });

  it("does not mutate its input", async () => {
    const input = [{ name: "A", date: "2027-01-01" }, { name: "B", date: null, id: "x/y" }];
    const copy = structuredClone(input);
    await withEventIds(input);
    expect(input).toEqual(copy);
  });

  it("is deterministic for dated events across calls", async () => {
    const events = [{ name: "Zürich İstanbul Run ", date: "2026-05-17" }];
    expect(await withEventIds(events)).toEqual(await withEventIds(events));
  });
});

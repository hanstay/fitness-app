import { describe, it, expect } from "vitest";
import { assignEventIds, eventDocId, eventIdOf, legacyEventKey } from "../src/lib/eventId";
import { EVENT_ID } from "../src/lib/eventIdFormat";
import { isUuid } from "./helpers/uuid";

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

describe("assignEventIds", () => {
  const UUID_A = "11111111-1111-4111-8111-111111111111";
  const UUID_B = "22222222-2222-4222-8222-222222222222";
  const UUID_CLIENT = "33333333-3333-4333-8333-333333333333";
  const A = { name: "Half A", date: "2030-01-10" };
  const B = { name: "Half B", date: "2030-02-14" };
  const keyA = legacyEventKey(A);
  const keyB = legacyEventKey(B);
  const ids = (events: { id?: string }[]) => events.map((e) => e.id);

  it("keeps an incoming id that is a previous event's stored id", () => {
    const result = assignEventIds([{ ...A, id: UUID_A }], [{ ...A, id: UUID_A }]);
    expect(ids(result)).toEqual([UUID_A]);
  });

  it("keeps an incoming legacy key that is the effective id of a previous event with no id", () => {
    expect(ids(assignEventIds([{ ...A, id: keyA }], [A]))).toEqual([keyA]);
  });

  it("keeps the id when the leader renames the event", () => {
    const result = assignEventIds([{ name: "Half A, renamed", date: "2030-01-10", id: UUID_A }], [{ ...A, id: UUID_A }]);
    expect(result[0]).toMatchObject({ name: "Half A, renamed", id: UUID_A });
  });

  it("keeps the id when the leader re-dates the event", () => {
    const result = assignEventIds([{ name: A.name, date: "2030-03-01", id: keyA }], [A]);
    expect(ids(result)).toEqual([keyA]);
  });

  it("restores a stored uuid by legacy key when a stale page stripped the ids", () => {
    const result = assignEventIds([A, B], [{ ...A, id: UUID_A }, { ...B, id: UUID_B }]);
    expect(ids(result)).toEqual([UUID_A, UUID_B]);
  });

  it("restores the legacy key as the id for previous events that never had one", () => {
    expect(ids(assignEventIds([A, B], [A, B]))).toEqual([keyA, keyB]);
  });

  it("restores by legacy key whatever order the incoming events come in", () => {
    const result = assignEventIds([B, A], [{ ...A, id: UUID_A }, { ...B, id: UUID_B }]);
    expect(ids(result)).toEqual([UUID_B, UUID_A]);
  });

  it("restores by legacy key when the name differs only in case and surrounding spaces", () => {
    const result = assignEventIds([{ name: "  HALF a ", date: A.date }], [{ ...A, id: UUID_A }]);
    expect(ids(result)).toEqual([UUID_A]);
  });

  it("restores by the end date for an event with no start date", () => {
    const previous = { name: "Open water", date: null, endDate: "2030-05-05", id: UUID_A };
    const result = assignEventIds([{ name: "Open water", date: null, endDate: "2030-05-05" }], [previous]);
    expect(ids(result)).toEqual([UUID_A]);
  });

  it("mints a uuid for a new event with no id", () => {
    const result = assignEventIds([A], []);
    expect(isUuid(result[0].id)).toBe(true);
  });

  it("mints a uuid, never a legacy key, for a new dated event", () => {
    expect(assignEventIds([A], [])[0].id).not.toBe(keyA);
  });

  it("mints a uuid for an event with no dates, never an undefined_ key", () => {
    const result = assignEventIds([{ name: "Someday", date: null }], []);
    expect(isUuid(result[0].id)).toBe(true);
  });

  it("replaces a client-sent uuid that no previous event holds", () => {
    const result = assignEventIds([{ ...A, id: UUID_CLIENT }], []);
    expect(isUuid(result[0].id)).toBe(true);
    expect(result[0].id).not.toBe(UUID_CLIENT);
  });

  it("replaces a client-sent legacy key that no previous event holds", () => {
    const result = assignEventIds([{ ...A, id: keyA }], []);
    expect(isUuid(result[0].id)).toBe(true);
  });

  it("keeps an incoming id that a previous event holds, whatever the name and date now say", () => {
    const result = assignEventIds([{ ...B, id: UUID_A }], [{ ...A, id: UUID_A }]);
    expect(result[0].id).toBe(UUID_A);
  });

  it("falls back to the legacy match when the incoming id is unknown", () => {
    const result = assignEventIds([{ ...A, id: UUID_CLIENT }], [{ ...A, id: UUID_A }]);
    expect(ids(result)).toEqual([UUID_A]);
  });

  it("gives each new event its own uuid", () => {
    const result = assignEventIds([A, B, { name: "Half C", date: "2030-03-03" }], []);
    expect(new Set(ids(result)).size).toBe(3);
    expect(ids(result).every(isUuid)).toBe(true);
  });

  it("gives two new events with the same name and date different uuids", () => {
    const result = assignEventIds([A, { ...A }], []);
    expect(new Set(ids(result)).size).toBe(2);
    expect(ids(result).every(isUuid)).toBe(true);
  });

  it("lets a later event claim an id before an earlier unknown id is replaced", () => {
    const result = assignEventIds([{ ...A, id: UUID_CLIENT }, { ...B, id: UUID_A }], [{ ...A, id: UUID_A }]);
    expect(isUuid(result[0].id)).toBe(true);
    expect(result[0].id).not.toBe(UUID_A);
    expect(result[1].id).toBe(UUID_A);
  });

  it("lets a later event keep a held id ahead of an earlier stripped event with the same legacy key", () => {
    const result = assignEventIds([{ ...B, id: UUID_A }, A], [{ ...A, id: UUID_A }]);
    expect(result[0].id).toBe(UUID_A);
    expect(isUuid(result[1].id)).toBe(true);
    expect(result[1].id).not.toBe(UUID_A);
  });

  it("restores a previous event's stored uuid when the client sent that event's legacy key", () => {
    expect(ids(assignEventIds([{ ...A, id: keyA }], [{ ...A, id: UUID_A }]))).toEqual([UUID_A]);
  });

  describe("an id that is not a valid event id", () => {
    it.each([
      ["a path", "a/b"],
      ["an empty string", ""],
      ["a number", 123],
    ])("treats %s as absent and restores the previous event's id", (_, bad) => {
      const result = assignEventIds([{ ...A, id: bad } as never], [{ ...A, id: UUID_A }]);
      expect(ids(result)).toEqual([UUID_A]);
    });

    it.each([
      ["a path", "a/b"],
      ["an empty string", ""],
      ["a number", 123],
    ])("mints a uuid for %s on a new event", (_, bad) => {
      const result = assignEventIds([{ ...A, id: bad } as never], []);
      expect(isUuid(result[0].id)).toBe(true);
    });

    it("treats an invalid stored id on a previous event as absent, so its legacy key is its id", () => {
      const result = assignEventIds([{ ...A, id: keyA }], [{ ...A, id: "a/b" } as never]);
      expect(ids(result)).toEqual([keyA]);
    });
  });

  describe("repeated ids in the incoming array", () => {
    it("lets the first occurrence keep the id and gives later ones new uuids", () => {
      const result = assignEventIds([{ ...A, id: UUID_A }, { ...B, id: UUID_A }], [{ ...A, id: UUID_A }]);
      expect(result[0].id).toBe(UUID_A);
      expect(isUuid(result[1].id)).toBe(true);
      expect(result[1].id).not.toBe(UUID_A);
    });

    it("never repeats an id across the result", () => {
      const result = assignEventIds(
        [{ ...A, id: UUID_A }, { ...A, id: UUID_A }, { ...B, id: UUID_A }],
        [{ ...A, id: UUID_A }],
      );
      expect(new Set(ids(result)).size).toBe(3);
    });

    it("gives a later duplicate legacy key a uuid", () => {
      const result = assignEventIds([{ ...A, id: keyA }, { ...A, id: keyA }], [A]);
      expect(result[0].id).toBe(keyA);
      expect(isUuid(result[1].id)).toBe(true);
    });
  });

  describe("two previous events with the same name and date", () => {
    it("gives the first the legacy key and the second a uuid when no ids are stored and the page stripped them", () => {
      const result = assignEventIds([A, { ...A }], [A, { ...A }]);
      expect(result[0].id).toBe(keyA);
      expect(isUuid(result[1].id)).toBe(true);
    });

    it("pairs incoming duplicates with previous duplicates in order", () => {
      const result = assignEventIds([A, { ...A }], [{ ...A, id: keyA }, { ...A, id: UUID_B }]);
      expect(ids(result)).toEqual([keyA, UUID_B]);
    });

    it("lets each previous event be claimed once", () => {
      const result = assignEventIds([A, { ...A }], [{ ...A, id: UUID_A }]);
      expect(result[0].id).toBe(UUID_A);
      expect(isUuid(result[1].id)).toBe(true);
      expect(result[1].id).not.toBe(UUID_A);
    });

    it("resolves explicit ids across the whole array before restoring stripped events", () => {
      const result = assignEventIds([A, { ...A, id: UUID_B }], [{ ...A, id: UUID_B }, { ...A, id: UUID_A }]);
      expect(ids(result)).toEqual([UUID_A, UUID_B]);
    });
  });

  describe("empty lists", () => {
    it("returns nothing for no events and no previous events", () => {
      expect(assignEventIds([], [])).toEqual([]);
    });

    it("returns nothing when every event was removed", () => {
      expect(assignEventIds([], [{ ...A, id: UUID_A }])).toEqual([]);
    });

    it("mints ids for every event when there were none before", () => {
      expect(ids(assignEventIds([A, B], [])).every(isUuid)).toBe(true);
    });
  });

  it("keeps every other field and the order of the events", () => {
    const incoming = [
      { name: "Half B", date: "2030-02-14", endDate: "2030-02-15", finishTimeMinutes: 120 },
      { name: "Half A", date: "2030-01-10" },
    ];
    const result = assignEventIds(incoming, []);
    expect(result).toEqual([
      { ...incoming[0], id: expect.any(String) },
      { ...incoming[1], id: expect.any(String) },
    ]);
  });

  it("does not change the events it was given", () => {
    const incoming = [{ ...A }];
    const previous = [{ ...A, id: UUID_A }];
    assignEventIds(incoming, previous);
    expect(incoming).toEqual([A]);
    expect(previous).toEqual([{ ...A, id: UUID_A }]);
  });

  it("returns only valid event ids", () => {
    const result = assignEventIds([A, B, { name: "Someday", date: null }, { ...A, id: "a/b" } as never], [{ ...A, id: UUID_A }]);
    expect(ids(result).every((id) => typeof id === "string" && EVENT_ID.test(id))).toBe(true);
  });
});

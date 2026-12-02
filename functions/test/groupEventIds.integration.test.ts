// Emulator-backed: createGroup and updateGroup stamp server-owned event ids
// (lib/eventId.ts assignEventIds). See functions/test/README.md for how to run this.
import { describe, it, expect, beforeEach } from "vitest";
import { getTestDb, clearFirestoreEmulator } from "./helpers/emulatorFirestore";
import { createGroup } from "../src/generate/createGroup";
import { updateGroup } from "../src/generate/updateGroup";
import { legacyEventKey } from "../src/lib/eventId";
import { UUID_SHAPE } from "./helpers/uuid";

const db = getTestDb();

type Callable = { run(req: unknown): Promise<unknown> };
const call = <T = Record<string, any>>(fn: unknown, uid: string, data: unknown) =>
  (fn as Callable).run({ auth: { uid, token: { email: `${uid}@test.com` } }, data }) as Promise<T>;

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";
const UUID_CLIENT = "33333333-3333-4333-8333-333333333333";
const A = { name: "Half A", date: "2030-01-10" };
const B = { name: "Half B", date: "2030-02-14" };
const details = (events: object[]) => ({ goal: "Train together", daysPerWeek: 4, events });

type StoredEvent = { id?: string; name: string; date: string | null };
const storedEvents = async (groupId: string) => (await db.doc(`groups/${groupId}`).get()).get("events") as StoredEvent[];

beforeEach(async () => {
  await clearFirestoreEmulator();
});

describe("createGroup event ids", () => {
  beforeEach(async () => {
    await db.doc("users/lead/state/summary").set({ activeProgramSource: "personal" });
  });

  it("gives every event its own uuid", async () => {
    const { groupId } = await call<{ groupId: string }>(createGroup, "lead", details([A, B, { ...A }]));
    const events = await storedEvents(groupId);
    expect(events.map((e) => e.name)).toEqual([A.name, B.name, A.name]);
    for (const e of events) expect(e.id).toMatch(UUID_SHAPE);
    expect(new Set(events.map((e) => e.id)).size).toBe(3);
  });

  it("replaces a uuid the client made up with its own", async () => {
    const { groupId } = await call<{ groupId: string }>(createGroup, "lead", details([{ ...A, id: UUID_CLIENT }]));
    const [event] = await storedEvents(groupId);
    expect(event.id).toMatch(UUID_SHAPE);
    expect(event.id).not.toBe(UUID_CLIENT);
  });

  it("replaces a legacy key the client sent", async () => {
    const { groupId } = await call<{ groupId: string }>(createGroup, "lead", details([{ ...A, id: legacyEventKey(A) }]));
    const [event] = await storedEvents(groupId);
    expect(event.id).toMatch(UUID_SHAPE);
  });

  it("gives the same id to no two events when the client repeats one", async () => {
    const { groupId } = await call<{ groupId: string }>(createGroup, "lead", details([{ ...A, id: UUID_CLIENT }, { ...B, id: UUID_CLIENT }]));
    const events = await storedEvents(groupId);
    expect(new Set(events.map((e) => e.id)).size).toBe(2);
  });

  it("stores an empty list for a group with no events", async () => {
    const { groupId } = await call<{ groupId: string }>(createGroup, "lead", details([]));
    expect(await storedEvents(groupId)).toEqual([]);
  });
});

describe("updateGroup event ids", () => {
  async function seedGroup(events: object[]) {
    await db.doc("groups/g1").set({
      name: "Crew", goal: "Train together", events, daysPerWeek: 4, fixedSessions: [],
      leaderUid: "lead", memberUids: ["lead"], memberEmails: { lead: "lead@test.com" },
    });
    await db.doc("users/lead/state/summary").set({ groupId: "g1", activeProgramSource: "group" });
  }

  it("restores stored ids by legacy key when an old page sends events with no ids", async () => {
    await seedGroup([{ ...A, id: UUID_A }, { ...B, id: UUID_B }]);
    await call(updateGroup, "lead", details([A, B]));
    expect((await storedEvents("g1")).map((e) => e.id)).toEqual([UUID_A, UUID_B]);
  });

  it("restores the right id when an old page reorders the events", async () => {
    await seedGroup([{ ...A, id: UUID_A }, { ...B, id: UUID_B }]);
    await call(updateGroup, "lead", details([B, A]));
    expect((await storedEvents("g1")).map((e) => e.id)).toEqual([UUID_B, UUID_A]);
  });

  it("gives events that were stored without ids their legacy keys", async () => {
    await seedGroup([A, B]);
    await call(updateGroup, "lead", details([A, B]));
    expect((await storedEvents("g1")).map((e) => e.id)).toEqual([legacyEventKey(A), legacyEventKey(B)]);
  });

  it("keeps the id when the leader renames an event", async () => {
    await seedGroup([{ ...A, id: UUID_A }]);
    await call(updateGroup, "lead", details([{ name: "Half A, renamed", date: A.date, id: UUID_A }]));
    expect(await storedEvents("g1")).toEqual([{ name: "Half A, renamed", date: A.date, id: UUID_A }]);
  });

  it("keeps the id when the leader re-dates an event", async () => {
    await seedGroup([{ ...A, id: UUID_A }]);
    await call(updateGroup, "lead", details([{ name: A.name, date: "2030-03-01", id: UUID_A }]));
    expect((await storedEvents("g1")).map((e) => e.id)).toEqual([UUID_A]);
  });

  it("gives a new event a server uuid and replaces the one the client sent", async () => {
    await seedGroup([{ ...A, id: UUID_A }]);
    await call(updateGroup, "lead", details([{ ...A, id: UUID_A }, { ...B, id: UUID_CLIENT }]));
    const events = await storedEvents("g1");
    expect(events[0].id).toBe(UUID_A);
    expect(events[1].id).toMatch(UUID_SHAPE);
    expect(events[1].id).not.toBe(UUID_CLIENT);
  });

  it("gives a new event a uuid when the page sent no id", async () => {
    await seedGroup([{ ...A, id: UUID_A }]);
    await call(updateGroup, "lead", details([A, B]));
    const events = await storedEvents("g1");
    expect(events[0].id).toBe(UUID_A);
    expect(events[1].id).toMatch(UUID_SHAPE);
  });

  it("does not hand a removed event's id to a new event with the same name and another date", async () => {
    await seedGroup([{ ...A, id: UUID_A }]);
    await call(updateGroup, "lead", details([{ name: A.name, date: "2030-06-06" }]));
    const [event] = await storedEvents("g1");
    expect(event.id).toMatch(UUID_SHAPE);
    expect(event.id).not.toBe(UUID_A);
  });

  it("keeps the first of two same-name same-date events on the stored id and gives the second a uuid", async () => {
    await seedGroup([A, { ...A }]);
    await call(updateGroup, "lead", details([A, { ...A }]));
    const events = await storedEvents("g1");
    expect(events[0].id).toBe(legacyEventKey(A));
    expect(events[1].id).toMatch(UUID_SHAPE);
  });

  it("lets a later event keep a held id when an earlier event claims a stale one", async () => {
    await seedGroup([{ ...A, id: UUID_A }]);
    await call(updateGroup, "lead", details([{ ...A, id: UUID_CLIENT }, { ...B, id: UUID_A }]));
    const events = await storedEvents("g1");
    expect(events[0].id).toMatch(UUID_SHAPE);
    expect(events[0].id).not.toBe(UUID_A);
    expect(events[1].id).toBe(UUID_A);
  });

  it("gives no two events the same id when the client repeats one", async () => {
    await seedGroup([{ ...A, id: UUID_A }]);
    await call(updateGroup, "lead", details([{ ...A, id: UUID_A }, { ...B, id: UUID_A }]));
    const events = await storedEvents("g1");
    expect(events[0].id).toBe(UUID_A);
    expect(new Set(events.map((e) => e.id)).size).toBe(2);
  });

  it("stores an empty list when the leader removes every event", async () => {
    await seedGroup([{ ...A, id: UUID_A }]);
    await call(updateGroup, "lead", details([]));
    expect(await storedEvents("g1")).toEqual([]);
  });

  it("changes nothing for a member who is not the leader", async () => {
    await seedGroup([{ ...A, id: UUID_A }]);
    await db.doc("users/mem/state/summary").set({ groupId: "g1" });
    await expect(call(updateGroup, "mem", details([B]))).rejects.toMatchObject({ code: "permission-denied" });
    expect(await storedEvents("g1")).toEqual([{ ...A, id: UUID_A }]);
  });
});

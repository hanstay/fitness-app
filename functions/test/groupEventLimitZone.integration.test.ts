// Emulator-backed: createGroup and updateGroup count "upcoming" events against
// the caller's own today. See functions/test/README.md for how to run this.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getTestDb, clearFirestoreEmulator } from "./helpers/emulatorFirestore";
import { createGroup } from "../src/generate/createGroup";
import { updateGroup } from "../src/generate/updateGroup";

const db = getTestDb();

type Callable = { run(req: unknown): Promise<unknown> };
const call = <T = Record<string, any>>(fn: unknown, uid: string, data: unknown) =>
  (fn as Callable).run({ auth: { uid, token: { email: `${uid}@test.com` } }, data }) as Promise<T>;

const KIRITIMATI = "Pacific/Kiritimati";
const PAGO_PAGO = "Pacific/Pago_Pago";

const upcoming = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Upcoming ${i}`, date: `2027-01-${String(i + 1).padStart(2, "0")}` }));
const details = (events: object[], extra: object = {}) => ({ goal: "Train together", daysPerWeek: 4, events, ...extra });

const NOON_UTC = "2026-12-01T12:00:00Z";
const EARLY_UTC = "2026-12-01T05:00:00Z";

type Case = { label: string; now: string; edgeDate: string; timeZone?: string; accepted: boolean };
const cases: Case[] = [
  { label: "Kiritimati is already on 2 December, so 1 December is past", now: NOON_UTC, edgeDate: "2026-12-01", timeZone: KIRITIMATI, accepted: true },
  { label: "Pago Pago is still on 1 December, so 1 December is upcoming", now: NOON_UTC, edgeDate: "2026-12-01", timeZone: PAGO_PAGO, accepted: false },
  { label: "no time zone falls back to UTC, where 1 December is upcoming", now: NOON_UTC, edgeDate: "2026-12-01", accepted: false },
  { label: "an invalid time zone falls back to UTC", now: NOON_UTC, edgeDate: "2026-12-01", timeZone: "Not/AZone", accepted: false },
  { label: "a non-string time zone falls back to UTC", now: NOON_UTC, edgeDate: "2026-12-01", timeZone: 42 as unknown as string, accepted: false },
  { label: "Pago Pago is still on 30 November, so 30 November is upcoming", now: EARLY_UTC, edgeDate: "2026-11-30", timeZone: PAGO_PAGO, accepted: false },
  { label: "UTC is on 1 December, so 30 November is past", now: EARLY_UTC, edgeDate: "2026-11-30", accepted: true },
  { label: "Kiritimati is on 1 December, so 30 November is past", now: EARLY_UTC, edgeDate: "2026-11-30", timeZone: KIRITIMATI, accepted: true },
];

beforeEach(async () => {
  await clearFirestoreEmulator();
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

type StoredCase = { label: string; stored?: string; payload?: unknown; edgeDate: string; accepted: boolean };
const storedCases: StoredCase[] = [
  { label: "a stored Kiritimati zone and no payload zone counts as Kiritimati", stored: KIRITIMATI, edgeDate: "2026-12-01", accepted: true },
  { label: "a stored Pago Pago zone and no payload zone counts as Pago Pago", stored: PAGO_PAGO, edgeDate: "2026-12-01", accepted: false },
  { label: "the payload zone wins over a different stored zone (Kiritimati over Pago Pago)", stored: PAGO_PAGO, payload: KIRITIMATI, edgeDate: "2026-12-01", accepted: true },
  { label: "the payload zone wins over a different stored zone (Pago Pago over Kiritimati)", stored: KIRITIMATI, payload: PAGO_PAGO, edgeDate: "2026-12-01", accepted: false },
  { label: "an invalid payload zone falls back to the stored zone (Kiritimati)", stored: KIRITIMATI, payload: "Not/AZone", edgeDate: "2026-12-01", accepted: true },
  { label: "an invalid payload zone falls back to the stored zone (Pago Pago)", stored: PAGO_PAGO, payload: "Not/AZone", edgeDate: "2026-12-01", accepted: false },
  { label: "an invalid stored zone and no payload zone falls back to UTC", stored: "Not/AZone", edgeDate: "2026-12-01", accepted: false },
  { label: "no stored zone and no payload zone falls back to UTC", edgeDate: "2026-12-01", accepted: false },
];

describe("createGroup upcoming-event limit", () => {
  beforeEach(async () => {
    await db.doc("users/lead/state/summary").set({ activeProgramSource: "personal" });
  });

  it.each(cases)("$label: accepted is $accepted", async ({ now, edgeDate, timeZone, accepted }) => {
    vi.setSystemTime(new Date(now));
    const events = [...upcoming(10), { name: "Edge race", date: edgeDate }];
    const result = call(createGroup, "lead", details(events, timeZone === undefined ? {} : { timeZone }));
    if (accepted) {
      const { groupId } = await result as { groupId: string };
      expect((await db.doc(`groups/${groupId}`).get()).get("events")).toHaveLength(11);
    } else {
      await expect(result).rejects.toMatchObject({ code: "invalid-argument", message: "At most 10 upcoming events." });
    }
  });

  it.each(storedCases)("$label: accepted is $accepted", async ({ stored, payload, edgeDate, accepted }) => {
    vi.setSystemTime(new Date(NOON_UTC));
    if (stored !== undefined) await db.doc("users/lead/state/summary").update({ timeZone: stored });
    const events = [...upcoming(10), { name: "Edge race", date: edgeDate }];
    const result = call(createGroup, "lead", details(events, payload === undefined ? {} : { timeZone: payload }));
    if (accepted) {
      const { groupId } = await result as { groupId: string };
      expect((await db.doc(`groups/${groupId}`).get()).get("events")).toHaveLength(11);
    } else {
      await expect(result).rejects.toMatchObject({ code: "invalid-argument", message: "At most 10 upcoming events." });
    }
  });

  it("still creates a group with 10 upcoming events when the time zone is invalid", async () => {
    vi.setSystemTime(new Date(NOON_UTC));
    const { groupId } = await call<{ groupId: string }>(createGroup, "lead", details(upcoming(10), { timeZone: "Not/AZone" }));
    expect((await db.doc(`groups/${groupId}`).get()).get("events")).toHaveLength(10);
  });

  it("does not store the time zone on the group", async () => {
    vi.setSystemTime(new Date(NOON_UTC));
    const { groupId } = await call<{ groupId: string }>(createGroup, "lead", details(upcoming(2), { timeZone: KIRITIMATI }));
    expect((await db.doc(`groups/${groupId}`).get()).data()).not.toHaveProperty("timeZone");
  });
});

describe("updateGroup upcoming-event limit", () => {
  beforeEach(async () => {
    await db.doc("groups/g1").set({
      name: "Crew", goal: "Train together", events: [], daysPerWeek: 4, fixedSessions: [],
      leaderUid: "lead", memberUids: ["lead"], memberEmails: { lead: "lead@test.com" },
    });
    await db.doc("users/lead/state/summary").set({ groupId: "g1", activeProgramSource: "group" });
  });

  it.each(cases)("$label: accepted is $accepted", async ({ now, edgeDate, timeZone, accepted }) => {
    vi.setSystemTime(new Date(now));
    const events = [...upcoming(10), { name: "Edge race", date: edgeDate }];
    const result = call(updateGroup, "lead", details(events, timeZone === undefined ? {} : { timeZone }));
    if (accepted) {
      await result;
      expect((await db.doc("groups/g1").get()).get("events")).toHaveLength(11);
    } else {
      await expect(result).rejects.toMatchObject({ code: "invalid-argument", message: "At most 10 upcoming events." });
      expect((await db.doc("groups/g1").get()).get("events")).toEqual([]);
    }
  });

  it.each(storedCases)("$label: accepted is $accepted", async ({ stored, payload, edgeDate, accepted }) => {
    vi.setSystemTime(new Date(NOON_UTC));
    if (stored !== undefined) await db.doc("users/lead/state/summary").update({ timeZone: stored });
    const events = [...upcoming(10), { name: "Edge race", date: edgeDate }];
    const result = call(updateGroup, "lead", details(events, payload === undefined ? {} : { timeZone: payload }));
    if (accepted) {
      await result;
      expect((await db.doc("groups/g1").get()).get("events")).toHaveLength(11);
    } else {
      await expect(result).rejects.toMatchObject({ code: "invalid-argument", message: "At most 10 upcoming events." });
      expect((await db.doc("groups/g1").get()).get("events")).toEqual([]);
    }
  });

  it("does not store the time zone on the group", async () => {
    vi.setSystemTime(new Date(NOON_UTC));
    await call(updateGroup, "lead", details(upcoming(2), { timeZone: KIRITIMATI }));
    expect((await db.doc("groups/g1").get()).data()).not.toHaveProperty("timeZone");
  });

  it("still updates a group with 10 upcoming events when the time zone is invalid", async () => {
    vi.setSystemTime(new Date(NOON_UTC));
    await call(updateGroup, "lead", details(upcoming(10), { timeZone: "Not/AZone" }));
    expect((await db.doc("groups/g1").get()).get("events")).toHaveLength(10);
  });
});

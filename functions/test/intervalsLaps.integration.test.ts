import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getTestDb, clearFirestoreEmulator } from "./helpers/emulatorFirestore";
import { syncIntervalsActivitiesForUser } from "../src/lib/intervalsClient";

const db = getTestDb();
const UID = "icu-laps-user";

const activity = (id: number, icu_lap_count?: number) =>
  ({ id, start_date_local: "2026-10-10T07:00:00", type: "Run", name: `Run ${id}`, ...(icu_lap_count ? { icu_lap_count } : {}) });

let activities: object[] = [];
type LapResponse = { status: number; body?: unknown } | ((init: RequestInit) => Promise<unknown>);
let lapResponses: Record<string, LapResponse> = {};
let fetchMock: ReturnType<typeof vi.fn>;

const isLapUrl = (url: unknown) => /\/activity\/[^/]+\/intervals/.test(String(url));
const lapCalls = () => fetchMock.mock.calls.filter(([url]) => isLapUrl(url));
const lapUrls = () => lapCalls().map(([url]) => String(url));
const storedActivity = async (id: number) => (await db.doc(`users/${UID}/activities/${id}`).get()).data();

beforeEach(async () => {
  await clearFirestoreEmulator();
  await db.doc(`users/${UID}/state/summary`).set({ integrationsStatus: { intervalsIcu: { connected: true } } });
  activities = [];
  lapResponses = {};
  fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const lapMatch = url.match(/\/activity\/([^/]+)\/intervals/);
    if (lapMatch) {
      const res = lapResponses[decodeURIComponent(lapMatch[1])] ?? { status: 404 };
      if (typeof res === "function") return res(init);
      return { ok: res.status < 400, status: res.status, json: async () => res.body };
    }
    return {
      ok: true,
      status: 200,
      json: async () => (url.includes("/activities") ? activities : [{ id: "2026-10-10", ctl: 40, atl: 50 }]),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const rejectOnAbort = (init: RequestInit) =>
  new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)));

const realShapeLaps = {
  id: "i1",
  analyzed: true,
  icu_intervals: [
    { type: "WORK", start_time: 0, end_time: 139, elapsed_time: 139, moving_time: 139, distance: 304.5, average_heartrate: 119, max_heartrate: 121 },
    { type: "RECOVERY", start_time: 139, end_time: 140, elapsed_time: 1, moving_time: 1, distance: 2.6, average_heartrate: 121, max_heartrate: 121 },
    { type: "WORK", start_time: 140, end_time: 380, elapsed_time: 240, moving_time: 238, distance: 1000.2, average_heartrate: 150.4, max_heartrate: 158 },
    { type: "RECOVERY", start_time: 380, end_time: 381, elapsed_time: 1, moving_time: 1, distance: 2.7, average_heartrate: 158, max_heartrate: 158 },
    { type: "WORK", start_time: 381, end_time: 616, elapsed_time: 235, moving_time: 235, distance: 1000, average_heartrate: 162.6, max_heartrate: 170 },
    { type: "RECOVERY", start_time: 616, end_time: 617, elapsed_time: 1, moving_time: 1, distance: 2.6, average_heartrate: 170, max_heartrate: 170 },
    { type: "WORK", start_time: 617, end_time: 917, elapsed_time: 300, moving_time: 295, distance: 1198.7, average_heartrate: 131, max_heartrate: 140 },
  ],
  icu_groups: [{ id: "g1", count: 4, elapsed_time: 914 }],
};

const threeLaps = {
  icu_intervals: [
    { elapsed_time: 270, moving_time: 260, distance: 1000, average_heartrate: 165, max_heartrate: 172 },
    { elapsed_time: 130, distance: 0, average_heartrate: 170, max_heartrate: 178 },
    { elapsed_time: 300, distance: 1200.4, average_heartrate: 150.6, max_heartrate: 160.2 },
  ],
};

describe("intervals.icu lap sync", () => {
  it("stores laps on first sync and does not refetch them on the next", async () => {
    activities = [activity(1, 3)];
    lapResponses["1"] = { status: 200, body: threeLaps };

    await syncIntervalsActivitiesForUser(UID, "token");
    expect(lapUrls()).toHaveLength(1);
    expect((await storedActivity(1))?.laps).toEqual([
      { durationS: 270, distanceM: 1000, avgHr: 165, maxHr: 172 },
      { durationS: 130, distanceM: 0, avgHr: 170, maxHr: 178 },
      { durationS: 300, distanceM: 1200, avgHr: 151, maxHr: 160 },
    ]);

    fetchMock.mockClear();
    await syncIntervalsActivitiesForUser(UID, "token");
    expect(lapUrls()).toHaveLength(0);
    expect((await storedActivity(1))?.laps).toHaveLength(3);
  });

  it("drops 1-second slivers between laps and keeps the real laps in order", async () => {
    activities = [activity(1, 4)];
    lapResponses["1"] = { status: 200, body: realShapeLaps };

    await syncIntervalsActivitiesForUser(UID, "token");
    expect((await storedActivity(1))?.laps).toEqual([
      { durationS: 139, distanceM: 305, avgHr: 119, maxHr: 121 },
      { durationS: 240, distanceM: 1000, avgHr: 150, maxHr: 158 },
      { durationS: 235, distanceM: 1000, avgHr: 163, maxHr: 170 },
      { durationS: 300, distanceM: 1199, avgHr: 131, maxHr: 140 },
    ]);
  });

  it("does not fetch laps for an activity without at least two laps", async () => {
    activities = [activity(1), activity(2, 1)];
    await syncIntervalsActivitiesForUser(UID, "token");
    expect(lapUrls()).toHaveLength(0);
    expect((await storedActivity(1))?.laps).toBeUndefined();
    expect((await storedActivity(2))?.laps).toBeUndefined();
  });

  it("commits the activity without laps when the lap fetch fails, and retries next sync", async () => {
    activities = [activity(1, 3)];
    lapResponses["1"] = { status: 500 };

    expect(await syncIntervalsActivitiesForUser(UID, "token")).toMatchObject({ activitiesSynced: 1, newActivities: 1 });
    const stored = await storedActivity(1);
    expect(stored).toMatchObject({ type: "Run", name: "Run 1" });
    expect(stored?.laps).toBeUndefined();

    fetchMock.mockClear();
    lapResponses["1"] = { status: 200, body: threeLaps };
    await syncIntervalsActivitiesForUser(UID, "token");
    expect(lapUrls()).toHaveLength(1);
    expect((await storedActivity(1))?.laps).toHaveLength(3);
  });

  it("refetches laps when the stored laps array is empty", async () => {
    await db.doc(`users/${UID}/activities/1`).set({ date: "2026-10-10", type: "Run", name: "Run 1", laps: [] });
    activities = [activity(1, 3)];
    lapResponses["1"] = { status: 200, body: threeLaps };

    await syncIntervalsActivitiesForUser(UID, "token");
    expect(lapUrls()).toHaveLength(1);
    expect((await storedActivity(1))?.laps).toHaveLength(3);
  });

  it("takes lap duration from elapsed_time, then moving_time, then end_time - start_time, rounded", async () => {
    activities = [activity(1, 5)];
    lapResponses["1"] = {
      status: 200,
      body: {
        icu_intervals: [
          { elapsed_time: 100.6, moving_time: 90, start_time: 0, end_time: 80 },
          { moving_time: 89.4, start_time: 0, end_time: 80 },
          { start_time: 1000, end_time: 1060.5 },
          { elapsed_time: "100", moving_time: "90", distance: "1000", average_heartrate: "150", max_heartrate: null },
          { elapsed_time: Number.NaN, distance: Number.POSITIVE_INFINITY, average_heartrate: 140.4 },
        ],
      },
    };

    await syncIntervalsActivitiesForUser(UID, "token");
    expect((await storedActivity(1))?.laps).toEqual([
      { durationS: 101, distanceM: null, avgHr: null, maxHr: null },
      { durationS: 89, distanceM: null, avgHr: null, maxHr: null },
      { durationS: 61, distanceM: null, avgHr: null, maxHr: null },
      { durationS: null, distanceM: null, avgHr: null, maxHr: null },
      { durationS: null, distanceM: null, avgHr: 140, maxHr: null },
    ]);
  });

  it.each([
    ["a network error", () => Promise.reject(new TypeError("fetch failed"))],
    ["a timeout", () => Promise.reject(new DOMException("The operation was aborted due to timeout", "TimeoutError"))],
    ["an empty body", { status: 200, body: {} }],
    ["icu_intervals that is not an array", { status: 200, body: { icu_intervals: "nope" } }],
    ["a null body", { status: 200, body: null }],
    ["no laps", { status: 200, body: { icu_intervals: [] } }],
  ] as Array<[string, LapResponse]>)("commits the activity without laps after %s, and retries next sync", async (_, response) => {
    activities = [activity(1, 3)];
    lapResponses["1"] = response;

    expect(await syncIntervalsActivitiesForUser(UID, "token")).toMatchObject({ activitiesSynced: 1, newActivities: 1 });
    const stored = await storedActivity(1);
    expect(stored).toMatchObject({ type: "Run", name: "Run 1" });
    expect(stored?.laps).toBeUndefined();

    fetchMock.mockClear();
    lapResponses["1"] = { status: 200, body: threeLaps };
    await syncIntervalsActivitiesForUser(UID, "token");
    expect(lapUrls()).toHaveLength(1);
    expect((await storedActivity(1))?.laps).toHaveLength(3);
  });

  it("gives every lap fetch an abort signal", async () => {
    activities = [activity(1, 3), activity(2, 3)];
    lapResponses["1"] = { status: 200, body: threeLaps };
    lapResponses["2"] = { status: 200, body: threeLaps };

    await syncIntervalsActivitiesForUser(UID, "token");
    expect(lapCalls()).toHaveLength(2);
    for (const [, init] of lapCalls()) expect((init as RequestInit).signal).toBeInstanceOf(AbortSignal);
  });

  it("stops fetching laps at the deadline, commits every activity, and fetches the skipped laps next sync", async () => {
    activities = [1, 2, 3, 4, 5, 6].map((id) => activity(id, 3));
    for (const id of ["1", "2", "3", "4", "5", "6"]) lapResponses[id] = rejectOnAbort;

    const started = Date.now();
    expect(await syncIntervalsActivitiesForUser(UID, "token", 42, 50)).toMatchObject({ activitiesSynced: 6, newActivities: 6 });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(lapUrls()).toHaveLength(4);
    for (const id of [1, 2, 3, 4, 5, 6]) expect((await storedActivity(id))?.laps).toBeUndefined();

    fetchMock.mockClear();
    for (const id of ["1", "2", "3", "4", "5", "6"]) lapResponses[id] = { status: 200, body: threeLaps };
    await syncIntervalsActivitiesForUser(UID, "token");
    expect(lapUrls()).toHaveLength(6);
    for (const id of [1, 2, 3, 4, 5, 6]) expect((await storedActivity(id))?.laps).toHaveLength(3);
  });

  it("stores at most 100 laps", async () => {
    activities = [activity(1, 120)];
    lapResponses["1"] = {
      status: 200,
      body: { icu_intervals: Array.from({ length: 120 }, (_, i) => ({ elapsed_time: i + 2 })) },
    };

    await syncIntervalsActivitiesForUser(UID, "token");
    const laps = (await storedActivity(1))?.laps;
    expect(laps).toHaveLength(100);
    expect(laps[0]).toEqual({ durationS: 2, distanceM: null, avgHr: null, maxHr: null });
    expect(laps[99]).toEqual({ durationS: 101, distanceM: null, avgHr: null, maxHr: null });
  });
});

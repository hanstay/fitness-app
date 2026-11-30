import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getTestDb, clearFirestoreEmulator } from "./helpers/emulatorFirestore";
import { syncIntervalsActivitiesForUser } from "../src/lib/intervalsClient";

const db = getTestDb();
const UID = "icu-laps-user";

const activity = (id: number, icu_lap_count?: number) =>
  ({ id, start_date_local: "2026-10-10T07:00:00", type: "Run", name: `Run ${id}`, ...(icu_lap_count ? { icu_lap_count } : {}) });

let activities: object[] = [];
let lapResponses: Record<string, { status: number; body?: unknown }> = {};
let fetchMock: ReturnType<typeof vi.fn>;

const lapUrls = () => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => /\/activity\/[^/]+\/intervals/.test(url));
const storedActivity = async (id: number) => (await db.doc(`users/${UID}/activities/${id}`).get()).data();

beforeEach(async () => {
  await clearFirestoreEmulator();
  await db.doc(`users/${UID}/state/summary`).set({ integrationsStatus: { intervalsIcu: { connected: true } } });
  activities = [];
  lapResponses = {};
  fetchMock = vi.fn(async (url: string) => {
    const lapMatch = url.match(/\/activity\/([^/]+)\/intervals/);
    if (lapMatch) {
      const res = lapResponses[decodeURIComponent(lapMatch[1])] ?? { status: 404 };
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
});

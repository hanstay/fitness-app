// Deterministic intervals.icu API client — ports tools/sync-intervals.ps1.
// Uses OAuth2 Bearer tokens; athlete id "0" is intervals.icu's alias for
// "the athlete who authorized this token" (see connectIntervalsIcuOAuth.ts),
// so callers never need to pass or store a numeric athlete id to make calls.
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { countNew, readExistingDocs } from "./newDocs";
import type { ActivityLap } from "./trainingLog";

const BASE = "https://intervals.icu/api/v1";
const SELF = "0";
const MAX_LAPS = 100;
const LAP_FETCH_CONCURRENCY = 4;
const LAP_FETCH_TIMEOUT_MS = 8_000;
const LAP_PHASE_DEADLINE_MS = 25_000;

function authHeader(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}` };
}

interface IntervalsActivity {
  id: string | number;
  start_date_local: string;
  type?: string;
  name?: string;
  distance?: number;
  moving_time?: number;
  elapsed_time?: number;
  average_speed?: number;
  average_heartrate?: number;
  icu_training_load?: number;
  icu_hr_zones?: number[];
  interval_summary?: string[];
  icu_lap_count?: number;
}

interface IntervalsWellness {
  id: string;
  ctl?: number | null;
  atl?: number | null;
}

function formatPace(metersPerSec: number | undefined, type: string): string | null {
  if (!metersPerSec || metersPerSec <= 0) return null;
  if (!/run|walk|hike/i.test(type)) return null;
  const secPerKm = 1000 / metersPerSec;
  const m = Math.floor(secPerKm / 60);
  let s = Math.round(secPerKm % 60);
  let mm = m;
  if (s === 60) { mm++; s = 0; }
  return `${mm}:${String(s).padStart(2, "0")}/km`;
}

function roundedNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : null;
}

function toLap(interval: unknown): ActivityLap {
  const i = (interval && typeof interval === "object" ? interval : {}) as Record<string, unknown>;
  const startEnd = typeof i.start_time === "number" && typeof i.end_time === "number" ? i.end_time - i.start_time : null;
  return {
    durationS: roundedNumber(i.elapsed_time) ?? roundedNumber(i.moving_time) ?? roundedNumber(startEnd),
    distanceM: roundedNumber(i.distance),
    avgHr: roundedNumber(i.average_heartrate),
    maxHr: roundedNumber(i.max_heartrate),
  };
}

async function fetchLaps(
  activityId: string | number,
  headers: Record<string, string>,
  deadline: AbortSignal
): Promise<ActivityLap[] | null> {
  try {
    const res = await fetch(`${BASE}/activity/${encodeURIComponent(String(activityId))}/intervals`, {
      headers,
      signal: AbortSignal.any([AbortSignal.timeout(LAP_FETCH_TIMEOUT_MS), deadline]),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { icu_intervals?: unknown } | null;
    if (!Array.isArray(body?.icu_intervals)) return null;
    return body.icu_intervals
      .map(toLap)
      .filter((lap) => lap.durationS === null || lap.durationS > 1)
      .slice(0, MAX_LAPS);
  } catch {
    return null;
  }
}

async function fetchLapsByActivity(
  activities: IntervalsActivity[],
  headers: Record<string, string>,
  deadlineMs: number
): Promise<Map<string, ActivityLap[]>> {
  const laps = new Map<string, ActivityLap[]>();
  const queue = [...activities];
  const deadline = AbortSignal.timeout(deadlineMs);
  const worker = async () => {
    while (queue.length && !deadline.aborted) {
      const a = queue.shift()!;
      const fetched = await fetchLaps(a.id, headers, deadline);
      if (fetched?.length) laps.set(String(a.id), fetched);
    }
  };
  await Promise.all(Array.from({ length: LAP_FETCH_CONCURRENCY }, worker));
  return laps;
}

/**
 * Pulls recent activities + the latest wellness (CTL/ATL/TSB) snapshot from
 * intervals.icu and writes them into Firestore for the given user. Shared by
 * both connectIntervalsIcuOAuth (auto-sync on connect) and
 * syncIntervalsActivities (manual "Sync Now").
 */
export async function syncIntervalsActivitiesForUser(
  uid: string,
  accessToken: string,
  days = 42,
  lapPhaseDeadlineMs = LAP_PHASE_DEADLINE_MS
): Promise<{ activitiesSynced: number; newActivities: number; wellness: { ctl: number; atl: number; tsb: number; asOf: string } | null }> {
  const db = getFirestore();
  const newest = new Date().toISOString().slice(0, 10);
  const oldest = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  const headers = authHeader(accessToken);

  const [activitiesRes, wellnessRes] = await Promise.all([
    fetch(`${BASE}/athlete/${SELF}/activities?oldest=${oldest}&newest=${newest}`, { headers }),
    fetch(`${BASE}/athlete/${SELF}/wellness?oldest=${oldest}&newest=${newest}`, { headers }),
  ]);
  if (!activitiesRes.ok) throw new Error(`intervals.icu activities fetch failed (${activitiesRes.status})`);
  if (!wellnessRes.ok) throw new Error(`intervals.icu wellness fetch failed (${wellnessRes.status})`);

  const activities = (await activitiesRes.json()) as IntervalsActivity[];
  const wellnessRows = (await wellnessRes.json()) as IntervalsWellness[];

  const latestWellness = wellnessRows
    .filter((w) => w.ctl !== null && w.ctl !== undefined)
    .sort((a, b) => a.id.localeCompare(b.id))
    .at(-1);

  let wellness: { ctl: number; atl: number; tsb: number; asOf: string } | null = null;
  if (latestWellness) {
    const ctl = Math.round((latestWellness.ctl ?? 0) * 10) / 10;
    const atl = Math.round((latestWellness.atl ?? 0) * 10) / 10;
    wellness = { ctl, atl, tsb: Math.round((ctl - atl) * 10) / 10, asOf: latestWellness.id };
  }

  const refs = activities.map((a) => db.doc(`users/${uid}/activities/${a.id}`));
  const existing = await readExistingDocs(db, refs);
  const newActivities = countNew(refs, existing);

  const storedLaps = (i: number): ActivityLap[] | null => {
    const laps = existing.get(refs[i].path)?.laps;
    return Array.isArray(laps) && laps.length ? laps : null;
  };
  const fetchedLaps = await fetchLapsByActivity(
    activities.filter((a, i) => (a.icu_lap_count ?? 0) >= 2 && !storedLaps(i)),
    headers,
    lapPhaseDeadlineMs
  );

  const batch = db.batch();
  for (const [i, a] of activities.entries()) {
    // intervals.icu doesn't guarantee every field is present despite the
    // IntervalsActivity type — an activity missing "type" would otherwise
    // write `undefined` into Firestore, which it rejects outright.
    const type = a.type ?? "Other";
    const laps = storedLaps(i) ?? fetchedLaps.get(String(a.id));
    batch.set(refs[i], {
      date: a.start_date_local?.slice(0, 10) ?? null,
      type,
      name: a.name ?? null,
      distance_km: a.distance ? Math.round((a.distance / 1000) * 100) / 100 : null,
      duration_s: a.moving_time ?? null,
      elapsed_s: a.elapsed_time ?? null,
      pace: formatPace(a.average_speed, type),
      avg_hr: a.average_heartrate ? Math.round(a.average_heartrate) : null,
      training_load: a.icu_training_load ?? null,
      hrZones: a.icu_hr_zones ?? null,
      intervalSummary: a.interval_summary ?? null,
      ...(laps ? { laps } : {}),
      ctl: wellness?.ctl ?? null,
      atl: wellness?.atl ?? null,
      tsb: wellness?.tsb ?? null,
      syncedAt: FieldValue.serverTimestamp(),
      raw: a,
    });
  }

  batch.update(db.doc(`users/${uid}/state/summary`), {
    wellness,
    "integrationsStatus.intervalsIcu.lastSyncedAt": FieldValue.serverTimestamp(),
    "integrationsStatus.intervalsIcu.activitiesSynced": activities.length,
    "integrationsStatus.intervalsIcu.newActivities": newActivities,
    "integrationsStatus.intervalsIcu.lastError": null,
    // When a sync last brought in activities not stored before; the check-in
    // only offers a plan update for data newer than the plan.
    ...(newActivities > 0 ? { "integrationsStatus.intervalsIcu.lastNewDataAt": FieldValue.serverTimestamp() } : {}),
  });

  await batch.commit();
  return { activitiesSynced: activities.length, newActivities, wellness };
}

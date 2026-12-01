// Deterministic intervals.icu API client — ports tools/sync-intervals.ps1.
// Uses OAuth2 Bearer tokens; athlete id "0" is intervals.icu's alias for
// "the athlete who authorized this token" (see connectIntervalsIcuOAuth.ts),
// so callers never need to pass or store a numeric athlete id to make calls.
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import { countNewDocs } from "./newDocs";

const BASE = "https://intervals.icu/api/v1";
const SELF = "0";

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

/**
 * Pulls recent activities + the latest wellness (CTL/ATL/TSB) snapshot from
 * intervals.icu and writes them into Firestore for the given user. Shared by
 * both connectIntervalsIcuOAuth (auto-sync on connect) and
 * syncIntervalsActivities (manual "Sync Now").
 */
export async function syncIntervalsActivitiesForUser(
  uid: string,
  accessToken: string,
  days = 42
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
  const newActivities = await countNewDocs(db, refs);

  const batch = db.batch();
  for (const [i, a] of activities.entries()) {
    // intervals.icu doesn't guarantee every field is present despite the
    // IntervalsActivity type — an activity missing "type" would otherwise
    // write `undefined` into Firestore, which it rejects outright.
    const type = a.type ?? "Other";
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

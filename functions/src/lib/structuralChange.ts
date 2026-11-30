import { isPastEvent } from "./eventReconciliation";

interface SnapshotEvent {
  name: string;
  date?: string | null;
  endDate?: string | null;
  finishTimeMinutes?: number | null;
}

export interface AthleteProfileSnapshot {
  goal?: string | null;
  events?: SnapshotEvent[] | null;
  training_days_per_week?: number | null;
  session_length_minutes?: number | null;
  preferred_split?: string | null;
  equipment?: string[] | null;
  fixed_sessions?: Array<{ day: string; activity: string }> | null;
}

function sameStringSet(a?: string[] | null, b?: string[] | null): boolean {
  const sa = [...(a ?? [])].sort();
  const sb = [...(b ?? [])].sort();
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

function eventKey(e: SnapshotEvent, today?: string): string {
  const key = `${e.name}|${e.date ?? ""}`;
  return today && isPastEvent(e, today) ? key : `${key}|${e.endDate ?? ""}|${e.finishTimeMinutes ?? ""}`;
}

export function sameEvents(a?: SnapshotEvent[] | null, b?: SnapshotEvent[] | null, today?: string): boolean {
  const ea = (a ?? []).map((e) => eventKey(e, today)).sort();
  const eb = (b ?? []).map((e) => eventKey(e, today)).sort();
  return ea.length === eb.length && ea.every((v, i) => v === eb[i]);
}

export function sameFixedSessions(
  a?: Array<{ day: string; activity: string }> | null,
  b?: Array<{ day: string; activity: string }> | null
): boolean {
  const fa = (a ?? []).map((s) => `${s.day}|${s.activity}`).sort();
  const fb = (b ?? []).map((s) => `${s.day}|${s.activity}`).sort();
  return fa.length === fb.length && fa.every((v, i) => v === fb[i]);
}

/** True if any structural input (goal, events, schedule shape, equipment) changed since the snapshot was taken. */
export function structuralChanged(
  athlete: AthleteProfileSnapshot,
  snapshot: AthleteProfileSnapshot | null | undefined,
  today?: string
): boolean {
  if (!snapshot) return true;
  if ((athlete.goal ?? null) !== (snapshot.goal ?? null)) return true;
  if ((athlete.training_days_per_week ?? null) !== (snapshot.training_days_per_week ?? null)) return true;
  if ((athlete.session_length_minutes ?? null) !== (snapshot.session_length_minutes ?? null)) return true;
  if ((athlete.preferred_split ?? null) !== (snapshot.preferred_split ?? null)) return true;
  if (!sameStringSet(athlete.equipment, snapshot.equipment)) return true;
  if (!sameEvents(athlete.events, snapshot.events, today)) return true;
  if (!sameFixedSessions(athlete.fixed_sessions, snapshot.fixed_sessions)) return true;
  return false;
}

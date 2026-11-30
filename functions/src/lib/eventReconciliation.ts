// Deterministic, LLM-free post-processing for a generated program's
// "events" list — fixes two bugs traced to trusting the model with things
// code can just compute:
//   1. weeksOut being wildly wrong (the model has no reliable anchor for
//      "today" unless told, and date arithmetic isn't guaranteed even then).
//   2. individual members' own stale/differing events leaking into a
//      group's roadmap even once the group has its own authoritative list.
// Pure — no Firebase dependency, unit-testable without any API call.
import type { EventOutput } from "./schemas";

export interface DatedEvent {
  name: string;
  date?: string | null;
  endDate?: string | null;
}

export function lastDayOf(event: DatedEvent): string | null {
  return event.endDate ?? event.date ?? null;
}

export function isPastEvent(event: DatedEvent, today: string): boolean {
  const lastDay = lastDayOf(event);
  return !!lastDay && lastDay < today;
}

export function upcomingEvents<T extends DatedEvent>(events: T[] | null | undefined, today: string): T[] {
  return (events ?? []).filter((e) => !isPastEvent(e, today));
}

export function pastEvents<T extends DatedEvent>(events: T[] | null | undefined, today: string): T[] {
  return (events ?? []).filter((e) => isPastEvent(e, today));
}

function eventDates(event: DatedEvent): string {
  const { date, endDate } = event;
  return date && endDate && endDate !== date ? `${date} to ${endDate}` : (date ?? endDate ?? "an unknown date");
}

export function formatPastEvents(past: DatedEvent[], goal?: string | null): string {
  if (past.length === 0) return "";
  const lowerGoal = (goal ?? "").toLowerCase();
  const namedInGoal = past.filter((e) => lowerGoal.includes(e.name.trim().toLowerCase()));
  return [
    `Past events (already done: history only, NOT targets; do not plan toward them or list them in "events"):`,
    ...past.map((e) => `- ${e.name} on ${eventDates(e)}`),
    ...namedInGoal.map((e) => `The goal text mentions ${e.name}, which is already done.`),
  ].join("\n");
}

/** Whole-number weeks between today and the event date; null if the date is missing/unparseable. */
export function computeWeeksOut(date: string | null | undefined, today: Date = new Date()): string | null {
  if (!date) return null;
  const eventMs = new Date(date).getTime();
  if (!Number.isFinite(eventMs)) return null;
  const days = Math.round((eventMs - today.getTime()) / 86_400_000);
  return `~${Math.max(0, Math.round(days / 7))} weeks`;
}

/**
 * Reconciles the model's proposed events against the source of truth. Past
 * events are dropped either way: they're history, not targets.
 * - No group-stated events: keep the model's own list, but recompute every
 *   weeksOut deterministically (the "infer from members' profiles" case).
 * - Group has stated events: use ONLY those (in the group's order), matching
 *   by name (case-insensitive) to reuse the model's "goal" description where
 *   it proposed one for that event, and always recomputing weeksOut.
 */
export function reconcileEvents(
  llmEvents: EventOutput[],
  groupEvents: DatedEvent[],
  today: Date = new Date()
): EventOutput[] {
  const todayIso = today.toISOString().slice(0, 10);
  if (groupEvents.length === 0) {
    return upcomingEvents(llmEvents, todayIso).map((e) => ({ ...e, weeksOut: computeWeeksOut(e.date, today) }));
  }
  const byName = new Map(llmEvents.map((e) => [e.name.trim().toLowerCase(), e]));
  return upcomingEvents(groupEvents, todayIso).map((ge) => {
    const match = byName.get(ge.name.trim().toLowerCase());
    return {
      name: ge.name,
      date: ge.date ?? null,
      ...(ge.endDate ? { endDate: ge.endDate } : {}),
      weeksOut: computeWeeksOut(ge.date, today),
      goal: match?.goal ?? `Be ready for ${ge.name}.`,
    };
  });
}

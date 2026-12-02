// Deterministic, LLM-free post-processing for a generated program's
// "events" list — fixes two bugs traced to trusting the model with things
// code can just compute:
//   1. weeksOut being wildly wrong (the model has no reliable anchor for
//      "today" unless told, and date arithmetic isn't guaranteed even then).
//   2. individual members' own stale/differing events leaking into a
//      group's roadmap even once the group has its own authoritative list.
// Pure — no Firebase dependency, unit-testable without any API call.
import type { EventOutput } from "./schemas";
import { storedEventId } from "./eventIdFormat";

export interface DatedEvent {
  name: string;
  date?: string | null;
  endDate?: string | null;
  id?: unknown;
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

export function eventDates(event: DatedEvent): string {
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
 * Takes the group's or the athlete's stated events and keeps only the upcoming
 * ones, in their order, reusing the model's goal text by name. With none
 * stated, keeps the model's upcoming events. weeksOut is always recomputed.
 */
export function reconcileEvents(
  llmEvents: EventOutput[],
  statedEvents: DatedEvent[],
  today: Date = new Date()
): EventOutput[] {
  const todayIso = today.toISOString().slice(0, 10);
  if (statedEvents.length === 0) {
    return upcomingEvents(llmEvents, todayIso).map(({ id: _id, ...e }) => ({ ...e, weeksOut: computeWeeksOut(e.date, today) }));
  }
  const byName = new Map(llmEvents.map((e) => [e.name.trim().toLowerCase(), e]));
  return upcomingEvents(statedEvents, todayIso).map((stated) => {
    const match = byName.get(stated.name.trim().toLowerCase());
    const id = storedEventId(stated);
    return {
      ...(id ? { id } : {}),
      name: stated.name,
      date: stated.date ?? null,
      ...(stated.endDate ? { endDate: stated.endDate } : {}),
      weeksOut: computeWeeksOut(stated.date, today),
      goal: match?.goal ?? `Be ready for ${stated.name}.`,
    };
  });
}

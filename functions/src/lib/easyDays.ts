import { WEEKDAYS, Weekday } from "./days";
import { addDays, shortDate, weekdayOf } from "./checkinFormat";
import { DayMoves, moveDayName, withDaysMoved } from "./moveDay";
import { EASY_CUE, RecoverySchedule, Week, withDaysReplaced, withEasyDays } from "./recovery";
import type { ProgramOutput } from "./schemas";
import { eventIdOf, legacyEventKey } from "./eventId";
import { storedEventId } from "./eventIdFormat";

export interface EasyWindow {
  start: string;
  end: string;
}

export interface EasyDaysPlan {
  eventId: string;
  eventName: string;
  eventDate: string;
  window: EasyWindow;
  dates: string[];
  weekdays: Weekday[];
}

export interface StoredEasyDays {
  eventId?: string;
  eventName: string;
  eventDate: string;
  window: EasyWindow;
  weekdays: Weekday[];
  replaced: Week;
}

const isList = (value: unknown): boolean => Array.isArray(value);

export function usableEasyDays(stored: StoredEasyDays | null | undefined): StoredEasyDays | null {
  const ok = !!stored && typeof stored === "object" &&
    typeof stored.eventName === "string" && typeof stored.eventDate === "string" &&
    typeof stored.window?.start === "string" && typeof stored.window?.end === "string" &&
    isList(stored.weekdays) && isList(stored.replaced?.sessions) && isList(stored.replaced?.weeklyStructure);
  return ok ? stored! : null;
}

type EasyWeek = Week & { running?: ProgramOutput["running"] };

export function easyWindow(lastDay: string, days: number): EasyWindow | null {
  return days > 0 ? { start: addDays(lastDay, 1), end: addDays(lastDay, days) } : null;
}

type EasyEvent = { id?: unknown; name: string; date: string };

export function easyDaysPlan(
  event: EasyEvent,
  window: EasyWindow | null,
  weekStart: string
): EasyDaysPlan | null {
  if (!window) return null;
  const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)).filter((d) => d >= window.start && d <= window.end);
  if (!dates.length) return null;
  const weekdays = WEEKDAYS.filter((d) => dates.some((date) => weekdayOf(date) === d));
  return { eventId: eventIdOf(event), eventName: event.name, eventDate: event.date, window, dates, weekdays };
}

const easyRecordId = (stored: StoredEasyDays) =>
  storedEventId({ id: stored.eventId }) ?? legacyEventKey({ name: stored.eventName, date: stored.eventDate });

export function sameEasyEvent(stored: StoredEasyDays | null | undefined, event: EasyEvent): boolean {
  const usable = usableEasyDays(stored);
  return !!usable && easyRecordId(usable) === eventIdOf(event);
}

export function sameEasyDays(first: StoredEasyDays | null | undefined, second: StoredEasyDays | null | undefined): boolean {
  const a = usableEasyDays(first);
  const b = usableEasyDays(second);
  if (!a || !b) return !a && !b;
  return easyRecordId(a) === easyRecordId(b) && a.eventName === b.eventName && a.weekdays.join() === b.weekdays.join();
}

export function easyDaysChangeSummary(easy: Pick<StoredEasyDays, "eventName" | "window">): string {
  return `Easy days after ${easy.eventName}, until ${shortDate(easy.window.end)}.`;
}

export function easyDaysPromptText(plan: EasyDaysPlan): string {
  return [
    `Easy days after ${plan.eventName}: ${plan.dates.map((d) => `${weekdayOf(d)} ${d}`).join(", ")}.`,
    `Code replaces the sessions on those days with easy zone 1–2 aerobic work and mobility, and keeps fixed sessions there but easy.`,
    `Plan the rest of the week around them: no hard session on those days, and ease back into intensity after them.`,
  ].join("\n");
}

const pacesLine = (easy: Pick<StoredEasyDays, "eventName" | "window">) => `${easyDaysChangeSummary(easy)} ${EASY_CUE}`;

function withPacesLine<T extends EasyWeek>(week: T, remove: StoredEasyDays | null | undefined, add: StoredEasyDays | null): T {
  if (!week.running) return week;
  const drop = new Set([remove, add].flatMap((e) => (e ? [pacesLine(e)] : [])));
  const lines = week.running.pacesNote.split("\n").filter((l) => !drop.has(l));
  return { ...week, running: { ...week.running, pacesNote: [...(add ? [pacesLine(add)] : []), ...lines].join("\n") } };
}

function daysOf(week: Week, days: Weekday[]): Map<Weekday, Week> {
  return new Map(days.map((day) => [day, {
    weeklyStructure: week.weeklyStructure.filter((e) => e.day === day),
    sessions: week.sessions.filter((s) => s.day === day),
  }]));
}

export function weekWithoutEasyDays<T extends EasyWeek>(week: T, storedRecord: StoredEasyDays | null | undefined): T {
  const stored = usableEasyDays(storedRecord);
  return stored ? withPacesLine(withDaysReplaced(week, daysOf(stored.replaced, stored.weekdays)), stored, null) : week;
}

export function easyDaysWeek<T extends EasyWeek>(
  week: T,
  storedRecord: StoredEasyDays | null | undefined,
  plan: EasyDaysPlan | null,
  schedule: RecoverySchedule
): { week: T; easyDays: StoredEasyDays | null } {
  const stored = usableEasyDays(storedRecord);
  const continuing = plan && stored && easyRecordId(stored) === plan.eventId ? stored : null;
  const staying = continuing ? plan!.weekdays.filter((d) => continuing.weekdays.includes(d)) : [];
  const leaving = (stored?.weekdays ?? []).filter((d) => !staying.includes(d));
  const restored = stored ? withPacesLine(withDaysReplaced(week, daysOf(stored.replaced, leaving)), stored, null) : week;
  if (!plan) return { week: restored, easyDays: null };
  const arriving = plan.weekdays.filter((d) => !staying.includes(d));
  const kept = continuing ? [...daysOf(continuing.replaced, staying).values()] : [];
  const captured = [...daysOf(restored, arriving).values()];
  const easyDays: StoredEasyDays = {
    eventId: plan.eventId,
    eventName: plan.eventName,
    eventDate: plan.eventDate,
    window: plan.window,
    weekdays: plan.weekdays,
    replaced: {
      weeklyStructure: [...kept, ...captured].flatMap((d) => d.weeklyStructure),
      sessions: [...kept, ...captured].flatMap((d) => d.sessions),
    },
  };
  return { week: withPacesLine(withEasyDays(restored, plan.weekdays, schedule), null, easyDays), easyDays };
}

export function easyDaysMoved(stored: StoredEasyDays, moves: DayMoves): StoredEasyDays {
  const weekdays = new Set(stored.weekdays.map((d) => moveDayName(d, moves)));
  return {
    ...stored,
    weekdays: WEEKDAYS.filter((d) => weekdays.has(d)),
    replaced: {
      weeklyStructure: withDaysMoved(stored.replaced.weeklyStructure, moves),
      sessions: withDaysMoved(stored.replaced.sessions, moves),
    },
  };
}

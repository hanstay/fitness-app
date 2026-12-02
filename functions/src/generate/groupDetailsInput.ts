// Shared input validation for createGroup and updateGroup — same fields,
// same rules, so a leader editing a group later can't submit something the
// creation form wouldn't have accepted.
import { z } from "zod";
import { HttpsError } from "firebase-functions/v2/https";
import { groupEventInputSchema, groupFixedSessionInputSchema } from "../lib/schemas";
import { upcomingEvents } from "../lib/eventReconciliation";
import { localDate, validTimeZone } from "../lib/timeZone";

const MAX_UPCOMING_GROUP_EVENTS = 10;
const MAX_GROUP_EVENTS = 50;

const utcToday = () => localDate(new Date(), "UTC");

function eventsSchema(today: () => string) {
  return z.array(groupEventInputSchema)
    .max(MAX_GROUP_EVENTS)
    .refine((events) => upcomingEvents(events, today()).length <= MAX_UPCOMING_GROUP_EVENTS, {
      message: `At most ${MAX_UPCOMING_GROUP_EVENTS} upcoming events.`,
    });
}

function detailsSchema(today: () => string) {
  return z.object({
    name: z.string().trim().max(100).optional(),
    goal: z.string().trim().min(1).max(1000),
    events: eventsSchema(today).optional(),
    daysPerWeek: z.number().int().min(1).max(7),
    fixedSessions: z.array(groupFixedSessionInputSchema).max(7).optional(),
  });
}

export const groupEventsSchemaFor = (today: string) => eventsSchema(() => today);
export const groupDetailsInputSchemaFor = (today: string) => detailsSchema(() => today);

export const groupEventsSchema = eventsSchema(utcToday);
export const groupDetailsInputSchema = detailsSchema(utcToday);

export function parseGroupDetails(data: unknown, storedTimeZone: unknown) {
  const requested = (data as { timeZone?: unknown } | null | undefined)?.timeZone;
  const timeZone = validTimeZone(requested) ?? validTimeZone(storedTimeZone);
  const parsed = groupDetailsInputSchemaFor(localDate(new Date(), timeZone)).safeParse(data);
  if (!parsed.success) {
    throw new HttpsError("invalid-argument", parsed.error.issues[0]?.message ?? "Invalid group details.");
  }
  return parsed.data;
}

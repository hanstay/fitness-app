// Shared input validation for createGroup and updateGroup — same fields,
// same rules, so a leader editing a group later can't submit something the
// creation form wouldn't have accepted.
import { z } from "zod";
import { groupEventInputSchema, groupFixedSessionInputSchema } from "../lib/schemas";
import { upcomingEvents } from "../lib/eventReconciliation";
import { localDate } from "../lib/timeZone";

const MAX_UPCOMING_GROUP_EVENTS = 10;
const MAX_GROUP_EVENTS = 50;

export const groupEventsSchema = z.array(groupEventInputSchema)
  .max(MAX_GROUP_EVENTS)
  .refine((events) => upcomingEvents(events, localDate(new Date())).length <= MAX_UPCOMING_GROUP_EVENTS, {
    message: `At most ${MAX_UPCOMING_GROUP_EVENTS} upcoming events.`,
  });

export const groupDetailsInputSchema = z.object({
  name: z.string().trim().max(100).optional(),
  goal: z.string().trim().min(1).max(1000),
  events: groupEventsSchema.optional(),
  daysPerWeek: z.number().int().min(1).max(7),
  fixedSessions: z.array(groupFixedSessionInputSchema).max(7).optional(),
});

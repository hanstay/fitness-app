import { createHash } from "node:crypto";
import type { DatedEvent } from "./eventReconciliation";
import { EVENT_ID, normalName, storedEventId } from "./eventIdFormat";

export function legacyEventKey(event: DatedEvent): string {
  const hash = createHash("sha1").update(normalName(event.name)).digest("hex").slice(0, 10);
  return `${event.date ?? event.endDate}_${hash}`;
}

export function eventIdOf(event: DatedEvent): string {
  return storedEventId(event) ?? legacyEventKey(event);
}

export function eventDocId(event: DatedEvent): string | null {
  const id = eventIdOf(event);
  return EVENT_ID.test(id) ? id : null;
}

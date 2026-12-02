import { createHash } from "node:crypto";
import type { DatedEvent } from "./eventReconciliation";

export const EVENT_ID = /^(?:\d{4}-\d{2}-\d{2}_[0-9a-f]{10}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export const normalName = (name: string) => name.trim().toLowerCase();

export function legacyEventKey(event: DatedEvent): string {
  const hash = createHash("sha1").update(normalName(event.name)).digest("hex").slice(0, 10);
  return `${event.date ?? event.endDate}_${hash}`;
}

export function storedEventId(event: { id?: unknown }): string | null {
  return typeof event.id === "string" && EVENT_ID.test(event.id) ? event.id : null;
}

export function eventIdOf(event: DatedEvent): string {
  return storedEventId(event) ?? legacyEventKey(event);
}

export function eventDocId(event: DatedEvent): string | null {
  const id = eventIdOf(event);
  return EVENT_ID.test(id) ? id : null;
}

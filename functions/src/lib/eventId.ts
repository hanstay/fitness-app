import { createHash, randomUUID } from "node:crypto";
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

export function assignEventIds<T extends DatedEvent>(incoming: T[], previous: DatedEvent[]): (Omit<T, "id"> & { id: string })[] {
  const previousIds = previous.map(eventIdOf);
  const previousKeys = previous.map(legacyEventKey);
  const claimed = new Set<number>();
  const used = new Set<string>();
  const ids: (string | undefined)[] = incoming.map(() => undefined);

  const claim = (i: number, j: number) => {
    claimed.add(j);
    used.add(previousIds[j]);
    ids[i] = previousIds[j];
  };

  incoming.forEach((event, i) => {
    const sent = storedEventId(event);
    if (!sent || used.has(sent)) return;
    const j = previousIds.findIndex((id, k) => id === sent && !claimed.has(k));
    if (j >= 0) claim(i, j);
  });

  incoming.forEach((event, i) => {
    if (ids[i]) return;
    const key = legacyEventKey(event);
    const j = previousKeys.findIndex((k, n) =>
      k === key && !claimed.has(n) && !used.has(previousIds[n]) && EVENT_ID.test(previousIds[n]));
    if (j >= 0) claim(i, j);
  });

  return incoming.map((event, i) => ({ ...event, id: ids[i] ?? randomUUID() }));
}

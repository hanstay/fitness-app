export const EVENT_ID = /^(?:\d{4}-\d{2}-\d{2}_[0-9a-f]{10}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function storedEventId(event) {
  return typeof event?.id === "string" && EVENT_ID.test(event.id) ? event.id : null;
}

export function newEventId() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function legacyEventKey(event) {
  const bytes = new TextEncoder().encode(event.name.trim().toLowerCase());
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes));
  const hash = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 10);
  return `${event.date ?? event.endDate}_${hash}`;
}

const isKeyable = (event) => typeof event?.name === "string" && !!(event.date || event.endDate);

export async function withEventIds(events) {
  const list = events || [];
  const held = new Set();
  const stored = list.map(storedEventId);
  const ids = stored.map((id) => {
    if (!id || held.has(id)) return null;
    held.add(id);
    return id;
  });
  const keys = await Promise.all(list.map((event, i) => (stored[i] || !isKeyable(event) ? null : legacyEventKey(event))));
  return list.map((event, i) => {
    let id = ids[i];
    if (!id && keys[i] && EVENT_ID.test(keys[i]) && !held.has(keys[i])) {
      id = keys[i];
      held.add(id);
    }
    return { ...event, id: id ?? newEventId() };
  });
}

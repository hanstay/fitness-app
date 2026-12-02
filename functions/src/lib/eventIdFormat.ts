export const EVENT_ID = /^(?:\d{4}-\d{2}-\d{2}_[0-9a-f]{10}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export const normalName = (name: string) => name.trim().toLowerCase();

export function storedEventId(event: { id?: unknown }): string | null {
  return typeof event.id === "string" && EVENT_ID.test(event.id) ? event.id : null;
}

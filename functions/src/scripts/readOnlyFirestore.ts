import type { Firestore } from "firebase-admin/firestore";

const WRITE_METHODS = new Set([
  "set", "update", "delete", "create", "add", "commit", "runTransaction", "bulkWriter", "recursiveDelete",
]);

const WRAPPED_CLASSES = new Set([
  "Firestore", "DocumentReference", "CollectionReference", "Query", "CollectionGroup", "AggregateQuery",
  "QuerySnapshot", "DocumentSnapshot", "QueryDocumentSnapshot", "WriteBatch",
]);

export class WriteBlockedError extends Error {
  constructor(method: string) {
    super(`Read-only dry run: Firestore ${method}() is blocked.`);
    this.name = "WriteBlockedError";
  }
}

function shouldWrap(value: unknown): value is object {
  return typeof value === "object" && value !== null && WRAPPED_CLASSES.has(value.constructor?.name);
}

function guarded(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(guarded);
  if (value instanceof Promise) return value.then(guarded);
  return shouldWrap(value) ? readOnly(value) : value;
}

const proxies = new WeakMap<object, object>();

function readOnly<T extends object>(target: T): T {
  const existing = proxies.get(target);
  if (existing) return existing as T;
  const proxy = new Proxy(target, {
    get(obj, prop) {
      if (typeof prop === "string" && WRITE_METHODS.has(prop)) {
        return () => {
          throw new WriteBlockedError(prop);
        };
      }
      const value = Reflect.get(obj, prop, obj);
      if (typeof value !== "function") return guarded(value);
      return (...args: unknown[]) => guarded(value.apply(obj, args));
    },
    set() {
      throw new WriteBlockedError("property assignment");
    },
  });
  proxies.set(target, proxy);
  return proxy;
}

export function readOnlyFirestore(db: Firestore): Firestore {
  return readOnly(db);
}

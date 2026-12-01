import { describe, it, expect, afterAll } from "vitest";
import { Firestore } from "firebase-admin/firestore";
import { WriteBlockedError, readOnlyFirestore } from "../src/scripts/readOnlyFirestore";

const raw = new Firestore({ projectId: "demo-read-only" });
const db = readOnlyFirestore(raw);

afterAll(() => raw.terminate());

describe("readOnlyFirestore", () => {
  it.each([
    ["doc set", () => db.doc("users/a").set({ x: 1 })],
    ["doc update", () => db.doc("users/a").update({ x: 1 })],
    ["doc delete", () => db.doc("users/a").delete()],
    ["doc create", () => db.doc("users/a").create({ x: 1 })],
    ["collection add", () => db.collection("users").add({ x: 1 })],
    ["new doc in a collection", () => db.collection("users").doc().set({ x: 1 })],
    ["nested doc via parent", () => db.doc("users/a/state/summary").parent.doc("other").set({ x: 1 })],
    ["batch commit", () => db.batch().commit()],
    ["batch set", () => db.batch().set(db.doc("users/a"), { x: 1 })],
    ["runTransaction", () => db.runTransaction(async () => undefined)],
    ["bulkWriter", () => db.bulkWriter()],
    ["recursiveDelete", () => db.recursiveDelete(db.collection("users"))],
    ["batch from a ref's firestore", () => db.doc("users/a").firestore.batch().commit()],
  ])("blocks %s before it reaches the server", (_name, write) => {
    expect(write).toThrow(WriteBlockedError);
  });

  it("keeps queries usable and guarded", () => {
    const query = db.collection("users/a/activities").where("date", ">=", "2026-11-29").limit(5);
    expect(() => (query as unknown as { add: () => void }).add()).toThrow(WriteBlockedError);
  });
});

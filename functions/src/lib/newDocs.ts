import type { DocumentData, DocumentReference, Firestore } from "firebase-admin/firestore";

// getAll reads every ref in one round trip; kept to a batch-sized chunk.
const REFS_PER_READ = 400;

/** The data of each of `refs` that exists, keyed by path. */
export async function readExistingDocs(db: Firestore, refs: DocumentReference[]): Promise<Map<string, DocumentData>> {
  // An import can name the same doc twice; it's one doc, not two.
  const unique = [...new Map(refs.map((ref) => [ref.path, ref])).values()];
  const existing = new Map<string, DocumentData>();
  for (let i = 0; i < unique.length; i += REFS_PER_READ) {
    const snaps = await db.getAll(...unique.slice(i, i + REFS_PER_READ));
    for (const snap of snaps) if (snap.exists) existing.set(snap.ref.path, snap.data() ?? {});
  }
  return existing;
}

export function countNew(refs: DocumentReference[], existing: Map<string, DocumentData>): number {
  return new Set(refs.map((ref) => ref.path)).size - existing.size;
}

/**
 * How many of `refs` don't exist yet. Imports call it before writing, so a
 * re-import of data already stored (and so already seen by a plan update)
 * isn't reported as new.
 */
export async function countNewDocs(db: Firestore, refs: DocumentReference[]): Promise<number> {
  return countNew(refs, await readExistingDocs(db, refs));
}

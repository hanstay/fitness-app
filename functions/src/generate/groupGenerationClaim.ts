import { randomUUID } from "node:crypto";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { HttpsError } from "firebase-functions/v2/https";
import { isGenerationInFlight } from "../lib/staleGeneration";

export async function claimGroupGeneration(groupId: string, expectedActiveProgramId: string | null): Promise<string> {
  const db = getFirestore();
  const groupRef = db.doc(`groups/${groupId}`);
  const claimId = randomUUID();
  await db.runTransaction(async (tx) => {
    const group = await tx.get(groupRef);
    const active = await tx.get(db.collection(`groups/${groupId}/programs`).where("status", "==", "active").limit(1));
    if (isGenerationInFlight(group.get("programGenerationStatus"), group.get("programGenerationStartedAt")?.toDate() ?? null, Date.now())) {
      throw new HttpsError("aborted", "Another member is already updating your group's plan. Please update yours once it's ready.");
    }
    if ((active.docs[0]?.id ?? null) !== expectedActiveProgramId) {
      throw new HttpsError("aborted", "Your group's plan changed while it was being updated. Please update it again.");
    }
    tx.update(groupRef, {
      programGenerationStatus: "generating",
      programGenerationStartedAt: FieldValue.serverTimestamp(),
      programGenerationId: claimId,
    });
  });
  return claimId;
}

export async function releaseGroupGeneration(groupId: string, claimId: string): Promise<void> {
  const db = getFirestore();
  const groupRef = db.doc(`groups/${groupId}`);
  await db.runTransaction(async (tx) => {
    const group = await tx.get(groupRef);
    if (group.get("programGenerationId") !== claimId) return;
    tx.update(groupRef, {
      programGenerationStatus: FieldValue.delete(),
      programGenerationStartedAt: FieldValue.delete(),
      programGenerationId: FieldValue.delete(),
    });
  });
}

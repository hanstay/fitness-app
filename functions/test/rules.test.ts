import { readFileSync } from "fs";
import { resolve } from "path";
import { beforeAll, afterAll, beforeEach, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc, updateDoc, deleteDoc } from "firebase/firestore";

const PROJECT_ID = "hj-rules-test";
const OWNER_UID = "owner-uid";
const OTHER_UID = "other-uid";

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync(resolve(__dirname, "../../firestore.rules"), "utf8"),
      host: "127.0.0.1",
      port: 8080,
    },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

/** Seed a document bypassing security rules, as Cloud Functions (Admin SDK) would. */
async function seedAsAdmin(path: string, data: Record<string, unknown>) {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), path), data);
  });
}

describe("unauthenticated access", () => {
  it("cannot read another user's profile doc", async () => {
    await seedAsAdmin(`users/${OWNER_UID}`, { uid: OWNER_UID, email: "a@test.com" });
    const unauth = testEnv.unauthenticatedContext();
    await assertFails(getDoc(doc(unauth.firestore(), `users/${OWNER_UID}`)));
  });

  it("cannot write anywhere, including credentials", async () => {
    const unauth = testEnv.unauthenticatedContext();
    await assertFails(
      setDoc(doc(unauth.firestore(), `credentials/${OWNER_UID}`), { intervalsIcu: { apiKey: "x" } })
    );
  });
});

describe("cross-user isolation", () => {
  beforeEach(async () => {
    await seedAsAdmin(`users/${OWNER_UID}`, { uid: OWNER_UID, email: "owner@test.com" });
    await seedAsAdmin(`users/${OWNER_UID}/state/summary`, { currentTargets: null });
    await seedAsAdmin(`users/${OWNER_UID}/programs/p1`, { status: "active" });
  });

  it("owner can read their own profile doc", async () => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertSucceeds(getDoc(doc(owner.firestore(), `users/${OWNER_UID}`)));
  });

  it("another authenticated user cannot read the owner's profile doc", async () => {
    const other = testEnv.authenticatedContext(OTHER_UID);
    await assertFails(getDoc(doc(other.firestore(), `users/${OWNER_UID}`)));
  });

  it("another authenticated user cannot write the owner's profile doc", async () => {
    const other = testEnv.authenticatedContext(OTHER_UID);
    await assertFails(
      updateDoc(doc(other.firestore(), `users/${OWNER_UID}`), { "athlete.bodyweight_kg": 999 })
    );
  });

  it("another authenticated user cannot read the owner's generated program", async () => {
    const other = testEnv.authenticatedContext(OTHER_UID);
    await assertFails(getDoc(doc(other.firestore(), `users/${OWNER_UID}/programs/p1`)));
  });

  it("another authenticated user cannot read the owner's state summary", async () => {
    const other = testEnv.authenticatedContext(OTHER_UID);
    await assertFails(getDoc(doc(other.firestore(), `users/${OWNER_UID}/state/summary`)));
  });

  it("another authenticated user (a group mate, say) cannot read the owner's check-in history", async () => {
    await seedAsAdmin(`users/${OWNER_UID}/planHistory/h1`, { changeSummary: [] });
    const other = testEnv.authenticatedContext(OTHER_UID);
    await assertFails(getDoc(doc(other.firestore(), `users/${OWNER_UID}/planHistory/h1`)));
  });

  it("another authenticated user (a group mate, say) cannot read the owner's answers to their notes", async () => {
    await seedAsAdmin(`users/${OWNER_UID}/state/groupFeedback`, { feedbackResponses: [] });
    const other = testEnv.authenticatedContext(OTHER_UID);
    await assertFails(getDoc(doc(other.firestore(), `users/${OWNER_UID}/state/groupFeedback`)));
  });
});

describe("users/{uid} profile doc", () => {
  it("owner cannot create their own top-level doc (onUserCreate only)", async () => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(
      setDoc(doc(owner.firestore(), `users/${OWNER_UID}`), { uid: OWNER_UID, email: "x@test.com" })
    );
  });

  it("owner can update their own profile fields once seeded", async () => {
    await seedAsAdmin(`users/${OWNER_UID}`, { uid: OWNER_UID, email: "owner@test.com" });
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertSucceeds(
      updateDoc(doc(owner.firestore(), `users/${OWNER_UID}`), { "athlete.bodyweight_kg": 70.5 })
    );
  });

  it("owner cannot delete their own profile doc", async () => {
    await seedAsAdmin(`users/${OWNER_UID}`, { uid: OWNER_UID, email: "owner@test.com" });
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(deleteDoc(doc(owner.firestore(), `users/${OWNER_UID}`)));
  });
});

describe("Functions-only collections reject client writes, even for the owner", () => {
  it.each<[string, Record<string, unknown>]>([
    ["state/summary", { currentTargets: null }],
    ["targetHistory/th1", { tdee: 2800 }],
    ["programs/p1", { status: "active" }],
    ["mealPlans/m1", { status: "active" }],
    ["activities/a1", { type: "Run" }],
    ["strengthSessions/s1", { date: "2026-08-10" }],
    ["checkins/c1", { summary: "..." }],
    ["feedbackNotes/n1", { status: "pending" }],
    ["state/groupFeedback", { feedbackResponses: [] }],
    ["planHistory/h1", { changeSummary: [] }],
  ])("owner cannot write users/{uid}/%s", async (subpath) => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(setDoc(doc(owner.firestore(), `users/${OWNER_UID}/${subpath}`), { x: 1 }));
  });

  it.each([
    "state/summary",
    "targetHistory/th1",
    "programs/p1",
    "mealPlans/m1",
    "activities/a1",
    "strengthSessions/s1",
    "checkins/c1",
    "feedbackNotes/n1",
    "state/groupFeedback",
    "planHistory/h1",
  ])("owner CAN read users/{uid}/%s once seeded", async (subpath) => {
    await seedAsAdmin(`users/${OWNER_UID}/${subpath}`, { x: 1 });
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertSucceeds(getDoc(doc(owner.firestore(), `users/${OWNER_UID}/${subpath}`)));
  });
});

describe("bodyScans — create is Functions-only, update is owner-writable", () => {
  it("owner cannot create a bodyScans doc directly", async () => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(
      setDoc(doc(owner.firestore(), `users/${OWNER_UID}/bodyScans/scan1`), {
        extracted: { weight_kg: 70 },
        confirmedByUser: false,
      })
    );
  });

  it("owner CAN update an existing bodyScans doc (correcting extracted values)", async () => {
    await seedAsAdmin(`users/${OWNER_UID}/bodyScans/scan1`, {
      extracted: { weight_kg: 70 },
      confirmedByUser: false,
    });
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertSucceeds(
      updateDoc(doc(owner.firestore(), `users/${OWNER_UID}/bodyScans/scan1`), {
        "extracted.weight_kg": 70.5,
        confirmedByUser: true,
      })
    );
  });

  it("another user cannot update the owner's bodyScans doc", async () => {
    await seedAsAdmin(`users/${OWNER_UID}/bodyScans/scan1`, {
      extracted: { weight_kg: 70 },
      confirmedByUser: false,
    });
    const other = testEnv.authenticatedContext(OTHER_UID);
    await assertFails(
      updateDoc(doc(other.firestore(), `users/${OWNER_UID}/bodyScans/scan1`), { confirmedByUser: true })
    );
  });

  it("owner cannot delete a bodyScans doc", async () => {
    await seedAsAdmin(`users/${OWNER_UID}/bodyScans/scan1`, { extracted: {}, confirmedByUser: false });
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(deleteDoc(doc(owner.firestore(), `users/${OWNER_UID}/bodyScans/scan1`)));
  });
});

describe("Phase 2 seams — owner has full read/write, others do not", () => {
  it.each(["workouts/w1", "nutritionDays/2026-08-02"])(
    "owner can create/read/update/delete users/{uid}/%s",
    async (subpath) => {
      const owner = testEnv.authenticatedContext(OWNER_UID);
      const ref = doc(owner.firestore(), `users/${OWNER_UID}/${subpath}`);
      await assertSucceeds(setDoc(ref, { note: "test" }));
      await assertSucceeds(getDoc(ref));
      await assertSucceeds(updateDoc(ref, { note: "updated" }));
      await assertSucceeds(deleteDoc(ref));
    }
  );

  it.each(["workouts/w1", "nutritionDays/2026-08-02"])(
    "another user cannot touch users/{uid}/%s",
    async (subpath) => {
      await seedAsAdmin(`users/${OWNER_UID}/${subpath}`, { note: "test" });
      const other = testEnv.authenticatedContext(OTHER_UID);
      await assertFails(getDoc(doc(other.firestore(), `users/${OWNER_UID}/${subpath}`)));
    }
  );
});

describe("credentials/{uid} — Admin SDK only, never client-reachable", () => {
  it("owner (matching uid) cannot read their own credentials doc", async () => {
    await seedAsAdmin(`credentials/${OWNER_UID}`, { intervalsIcu: { apiKey: "secret" } });
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(getDoc(doc(owner.firestore(), `credentials/${OWNER_UID}`)));
  });

  it("owner (matching uid) cannot write their own credentials doc", async () => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(
      setDoc(doc(owner.firestore(), `credentials/${OWNER_UID}`), { intervalsIcu: { apiKey: "x" } })
    );
  });
});

describe("groups/{groupId} — read gated on membership, writes Functions-only", () => {
  const GROUP_ID = "group1";
  const THIRD_UID = "third-uid";

  beforeEach(async () => {
    await seedAsAdmin(`groups/${GROUP_ID}`, { memberUids: [OWNER_UID, OTHER_UID], memberEmails: {} });
    await seedAsAdmin(`groups/${GROUP_ID}/programs/p1`, { status: "active" });
    await seedAsAdmin(`groups/${GROUP_ID}/members/${OWNER_UID}`, { currentState: null });
  });

  it("a member can read the group doc", async () => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertSucceeds(getDoc(doc(owner.firestore(), `groups/${GROUP_ID}`)));
  });

  it("a non-member cannot read the group doc", async () => {
    const outsider = testEnv.authenticatedContext(THIRD_UID);
    await assertFails(getDoc(doc(outsider.firestore(), `groups/${GROUP_ID}`)));
  });

  it("a member can read the group's shared program", async () => {
    const other = testEnv.authenticatedContext(OTHER_UID);
    await assertSucceeds(getDoc(doc(other.firestore(), `groups/${GROUP_ID}/programs/p1`)));
  });

  it("a non-member cannot read the group's shared program", async () => {
    const outsider = testEnv.authenticatedContext(THIRD_UID);
    await assertFails(getDoc(doc(outsider.firestore(), `groups/${GROUP_ID}/programs/p1`)));
  });

  it("a member can read a teammate's individual layer doc", async () => {
    const other = testEnv.authenticatedContext(OTHER_UID);
    await assertSucceeds(getDoc(doc(other.firestore(), `groups/${GROUP_ID}/members/${OWNER_UID}`)));
  });

  it("a non-member cannot read a member's individual layer doc", async () => {
    const outsider = testEnv.authenticatedContext(THIRD_UID);
    await assertFails(getDoc(doc(outsider.firestore(), `groups/${GROUP_ID}/members/${OWNER_UID}`)));
  });

  it("a member cannot write the group doc directly", async () => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(updateDoc(doc(owner.firestore(), `groups/${GROUP_ID}`), { memberUids: [OWNER_UID] }));
  });

  it("a member cannot write the shared program doc directly", async () => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(setDoc(doc(owner.firestore(), `groups/${GROUP_ID}/programs/p1`), { status: "active" }));
  });

  it("a member cannot write their own individual layer doc directly", async () => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(setDoc(doc(owner.firestore(), `groups/${GROUP_ID}/members/${OWNER_UID}`), { currentState: null }));
  });
});

describe("race debriefs — Functions-only", () => {
  const GROUP_ID = "group1";
  const KEY = "2026-11-29_abcdef0123";

  beforeEach(async () => {
    await seedAsAdmin(`users/${OWNER_UID}/raceDebriefs/${KEY}`, { status: "answered" });
    await seedAsAdmin(`groups/${GROUP_ID}`, { memberUids: [OWNER_UID], memberEmails: {} });
    await seedAsAdmin(`groups/${GROUP_ID}/afterRace/${KEY}`, { eventName: "Half" });
  });

  it("the owner cannot read or write their own race debrief", async () => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    const path = `users/${OWNER_UID}/raceDebriefs/${KEY}`;
    await assertFails(getDoc(doc(owner.firestore(), path)));
    await assertFails(setDoc(doc(owner.firestore(), path), { status: "skipped" }));
    await assertFails(updateDoc(doc(owner.firestore(), path), { status: "skipped" }));
    await assertFails(deleteDoc(doc(owner.firestore(), path)));
  });

  it("another user cannot read or write it", async () => {
    const other = testEnv.authenticatedContext(OTHER_UID);
    await assertFails(getDoc(doc(other.firestore(), `users/${OWNER_UID}/raceDebriefs/${KEY}`)));
    await assertFails(setDoc(doc(other.firestore(), `users/${OWNER_UID}/raceDebriefs/new`), { status: "skipped" }));
  });

  it("a group member cannot read or write the group's after-race record", async () => {
    const member = testEnv.authenticatedContext(OWNER_UID);
    const path = `groups/${GROUP_ID}/afterRace/${KEY}`;
    await assertFails(getDoc(doc(member.firestore(), path)));
    await assertFails(setDoc(doc(member.firestore(), path), { eventName: "Other" }));
    await assertFails(deleteDoc(doc(member.firestore(), path)));
  });
});

describe("default-deny for anything else", () => {
  it("rejects reads on an undeclared top-level collection", async () => {
    const owner = testEnv.authenticatedContext(OWNER_UID);
    await assertFails(getDoc(doc(owner.firestore(), "somethingElse/doc1")));
  });
});

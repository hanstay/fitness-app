const path = require("path");
const { createRequire } = require("module");
const lib = require("./lib.cjs");

lib.requireEmulatorHosts();

const fromFunctions = createRequire(path.join(lib.REPO, "functions/package.json"));
const { initializeApp } = fromFunctions("firebase-admin/app");
const { getFirestore, FieldValue } = fromFunctions("firebase-admin/firestore");
const { getAuth } = fromFunctions("firebase-admin/auth");

const ex = (name, sets, reps, extra = {}) => ({
  name, sets, reps, rir: "2", rest_seconds: 120, load_note: null, substitution_note: null, ...extra,
});
const REST = [{ name: "Rest", sets: 1, reps: "n/a", rir: "n/a", rest_seconds: 0, load_note: null, substitution_note: null }];

const WEEK = [
  { day: "Monday", label: "Upper A", exercises: [ex("Barbell Bench Press", 4, "5-6"), ex("Chest-Supported Row", 3, "8-10")] },
  { day: "Tuesday", label: "Lower A", exercises: [ex("Back Squat", 4, "5-6", { rest_seconds: 180 }), ex("Romanian Deadlift", 3, "8-10")] },
  { day: "Wednesday", label: "Rest", exercises: REST },
  { day: "Thursday", label: "Upper B", exercises: [ex("Overhead Press", 3, "6-8"), ex("Weighted Pull-up", 4, "5-8")] },
  { day: "Friday", label: "Lower B", exercises: [ex("Trap Bar Deadlift", 3, "4-6", { rest_seconds: 180 }), ex("Walking Lunge", 3, "10-12")] },
  { day: "Saturday", label: "Easy Run", exercises: [ex("Easy Run", 1, "30 min", { rir: "n/a", rest_seconds: 0 })] },
  { day: "Sunday", label: "Rest", exercises: REST },
];

const PROGRAM = {
  status: "active",
  model: "verify-skill-seed",
  title: "Verify Strength Block",
  goalSummary: "Seeded by the verify-fitness-app skill",
  split: "Upper/Lower",
  daysPerWeek: 5,
  events: [],
  roadmap: [{ phase: "Base", dates: "Weeks 1-6", focus: "Build baseline strength", lifting: "Upper/Lower", running: null, nutrition: null }],
  weeklyStructure: WEEK.map((s) => ({ day: s.day, focus: s.label, note: null })),
  sessions: WEEK.map((s) => ({ day: s.day, label: s.label, focus_note: null, exercises: s.exercises })),
  running: null,
  progressionRules: "Add load when reps and RIR targets are hit twice in a row.",
  deloadGuidance: "Deload every 6th week.",
  warmupNotes: "5-10 min general warm-up.",
  swaps: [],
};

const ATHLETE = {
  sex: null, age: 30, height_cm: 175, bodyweight_kg: 75, bodyweight_date: null, body_fat_pct: null,
  activity_level: "moderate", equipment: ["barbell", "dumbbells", "rack"], training_days_per_week: 5,
  session_length_minutes: 60, preferred_split: "Upper/Lower", training_experience_years: 3,
  injuries_constraints: "", events: [], fixed_sessions: [], goal: "Get stronger", current_lifts: [],
  recovery: { sleep_hours: 7, sleep_quality: "good", stress_1_10: 4 },
};

async function main() {
  await lib.assertOurInstance();
  initializeApp({ projectId: lib.projectId() });
  const db = getFirestore();
  const auth = getAuth();
  const { uid, email, password, displayName } = lib.USER;

  await auth.deleteUser(uid).catch(() => {});
  await auth.createUser({ uid, email, password, displayName, emailVerified: true });

  const now = FieldValue.serverTimestamp();
  for (const note of (await db.collection(`users/${uid}/feedbackNotes`).get()).docs) await note.ref.delete();
  await db.doc(`users/${uid}`).set({
    uid, email, displayName, createdAt: now,
    onboarding: { completed: true, step: "done", updatedAt: now },
    athlete: ATHLETE,
    nutrition: {
      diet_style: "omnivore", allergies: [], foods_to_avoid: [], preferred_cuisines: [], meals_per_day: 3,
      cooking_time_preference: "mix", eat_out_frequency: "sometimes", budget_preference: null, supplements: [],
    },
  });
  await db.doc(`credentials/${uid}`).set({ intervalsIcu: null, updatedAt: now });
  await db.doc(`users/${uid}/programs/${lib.PROGRAM_ID}`).set({ ...PROGRAM, createdAt: now });
  await db.doc(`users/${uid}/state/summary`).set({
    currentTargets: null, currentTargetHistoryId: null, currentProgramId: lib.PROGRAM_ID, currentMealPlanId: null,
    wellness: null, groupId: null, activeProgramSource: "personal",
    integrationsStatus: {
      intervalsIcu: { connected: false, athleteId: null, verifiedAt: null, lastSyncedAt: null, activitiesSynced: 0, lastError: null },
      hevy: { csvUploaded: false, storagePath: null, parsedAt: null, liftsImported: 0, lastError: null },
    },
  });
  console.log(`Seeded ${email} (uid ${uid}) with program ${lib.PROGRAM_ID} into the emulator for ${lib.projectId()}.`);
}

main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });

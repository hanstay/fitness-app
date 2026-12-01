// Cloud Functions entry point — Phase 1 (multi-user Firebase app).
// Individual functions are implemented and exported here as each is built out
// (see .claude/plans/2026-08-02-multiuser-firebase-phase1.md for the full list).

import dotenv from "dotenv";
import { initializeApp } from "firebase-admin/app";

dotenv.config();

// The Admin SDK's default bucket is `{projectId}.appspot.com`, but this project
// (and the web SDK config in public/js/firebase-init.js) uses the newer
// `.firebasestorage.app` bucket. Without setting this, getStorage().bucket()
// resolves to the wrong bucket and every storage read (body-scan PDF)
// 404s with "No such object". Keep this in sync with firebase-init.js.
initializeApp({
  storageBucket: "fitness-app-47a06.firebasestorage.app",
});

export { saveHevySessions } from "./integrations/saveHevySessions";
export { connectIntervalsIcuOAuth } from "./integrations/connectIntervalsIcuOAuth";
export { syncIntervalsActivities } from "./integrations/syncIntervalsActivities";
export { parseBodyScan } from "./scans/parseBodyScan";
export { calculateTargets } from "./profile/calculateTargets";
export { generateProgram } from "./generate/generateProgram";
export { generateMealPlan } from "./generate/generateMealPlan";
export { queueProgramGeneration } from "./generate/queueProgramGeneration";
export { onProgramGenerationRequested } from "./generate/onProgramGenerationRequested";
export { queueMealPlanGeneration } from "./generate/queueMealPlanGeneration";
export { onMealPlanGenerationRequested } from "./generate/onMealPlanGenerationRequested";
export { sweepStaleGenerations } from "./generate/sweepStaleGenerations";
export { createGroup } from "./generate/createGroup";
export { updateGroup } from "./generate/updateGroup";
export { addGroupMember } from "./generate/addGroupMember";
export { setActiveProgramSource, leaveGroup } from "./generate/groupMembership";
export { addFeedbackNote, removeFeedbackNote, updateFeedbackNoteGroup, followUpFeedbackNote } from "./feedback/feedbackNotes";
export { getCheckinQuestions, answerCheckinQuestion } from "./checkin/checkinQuestions";
export { suggestExerciseSwaps, applyExerciseSwap, undoExerciseSwap } from "./feedback/exerciseSwap";
export { moveProgramDay } from "./feedback/moveDay";
export { getAfterRace, saveRaceDebrief, generateRaceDebrief, setNextGoal } from "./checkin/raceDebrief";

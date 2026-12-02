import { describe, it, expect, beforeEach, vi } from "vitest";
import { getTestDb, clearFirestoreEmulator } from "./helpers/emulatorFirestore";
import { afterRaceBriefFor, soloScope, type DebriefScope } from "../src/generate/afterRaceInputs";
import { legacyEventKey } from "../src/lib/eventId";
import * as afterRace from "../src/lib/afterRace";

const db = getTestDb();
const UUID = "3f2b8c1e-5d4a-4e7b-9a60-1c2d3e4f5a6b";
const OTHER_UUID = "9a1c7d20-1b3e-4c5d-8f60-2e3f4a5b6c7d";
const LAST_DAY = "2026-11-29";
const INJURY_NOTE = (afterRace as unknown as { INJURY_NOTE_LABEL: string }).INJURY_NOTE_LABEL;
const EVIDENCE = "Went out too fast and faded after 15 km.";

const answers = { outcome: "asHoped", finishTimeMinutes: 118, heldBack: null, body: "fresh", next: "keepFit" };
const debrief = (key: string, over: Record<string, unknown> = {}) => ({
  eventKey: key, eventName: "City Half", eventDate: LAST_DAY, eventEndDate: null, source: "personal", groupId: null,
  status: "answered", version: 1, answers, answersHash: "h", answerHistory: [], debrief: null, previousDebriefs: [],
  coach: { limiter: "pacing", evidence: EVIDENCE }, recovery: null, nextGoal: null, ...over,
});
const seed = (uid: string, key: string, over: Record<string, unknown> = {}) =>
  db.doc(`users/${uid}/raceDebriefs/${key}`).set(debrief(key, over));

beforeEach(async () => {
  await clearFirestoreEmulator();
});

describe("afterRaceBriefFor with an event id", () => {
  it("finds the debrief by its key, whatever its stored dates", async () => {
    await seed("u", UUID, { eventDate: "2026-11-20", eventName: "Old Name" });
    const brief = await afterRaceBriefFor(db, soloScope("u"), LAST_DAY, UUID);
    expect(brief).toContain(EVIDENCE);
    expect(brief).toContain("Old Name");
  });

  it("does not find a debrief stored under another key", async () => {
    await seed("u", OTHER_UUID, { eventDate: "2026-11-20" });
    expect(await afterRaceBriefFor(db, soloScope("u"), LAST_DAY, UUID)).toBeNull();
  });

  it("does not take a same-day debrief for another event when the id is given", async () => {
    await seed("u", OTHER_UUID);
    expect(await afterRaceBriefFor(db, soloScope("u"), LAST_DAY, UUID)).toBeNull();
  });

  it("finds a debrief keyed by a legacy key", async () => {
    const key = legacyEventKey({ name: "City Half", date: LAST_DAY });
    await seed("u", key, { eventDate: "2026-11-20" });
    expect(await afterRaceBriefFor(db, soloScope("u"), LAST_DAY, key)).toContain(EVIDENCE);
  });

  it("finds the debrief of a multi-day event whose last day is its end date", async () => {
    await seed("u", UUID, { eventDate: "2026-11-27", eventEndDate: "2026-12-02" });
    expect(await afterRaceBriefFor(db, soloScope("u"), "2026-12-02", UUID)).toContain(EVIDENCE);
  });

  it("uses the athlete's own answered debrief over a teammate's in a group", async () => {
    const scope: DebriefScope = { uid: "a", groupId: "g", memberUids: ["a", "b"] };
    await seed("a", UUID, { groupId: "g", eventDate: "2026-11-20", coach: { limiter: "pacing", evidence: EVIDENCE } });
    await seed("b", UUID, { groupId: "g", eventDate: "2026-11-20", eventName: "Teammate", coach: { limiter: "fuelling", evidence: "Bonked at 30 km." } });
    const brief = await afterRaceBriefFor(db, scope, LAST_DAY, UUID);
    expect(brief).toContain(EVIDENCE);
    expect(brief).not.toContain("Bonked at 30 km.");
  });

  it("still sets the injury note from a teammate's answers", async () => {
    const scope: DebriefScope = { uid: "a", groupId: "g", memberUids: ["a", "b"] };
    await seed("a", UUID, { groupId: "g", eventDate: "2026-11-20" });
    await seed("b", UUID, { groupId: "g", eventDate: "2026-11-20", answers: { ...answers, body: "hurts" }, coach: null });
    const brief = await afterRaceBriefFor(db, scope, LAST_DAY, UUID);
    expect(brief).toContain(EVIDENCE);
    expect(brief).toContain(INJURY_NOTE);
  });

  it.each([["skipped", { status: "skipped", answers: null, coach: null }], ["missing", null]])(
    "has no coach finding and uses the teammate's event name when the athlete's own debrief is %s",
    async (_, own) => {
      const scope: DebriefScope = { uid: "a", groupId: "g", memberUids: ["a", "b"] };
      if (own) await seed("a", UUID, { groupId: "g", eventDate: "2026-11-20", ...own });
      await seed("b", UUID, { groupId: "g", eventDate: "2026-11-20", eventName: "Teammate Half", answers: { ...answers, body: "hurts" } });
      const brief = await afterRaceBriefFor(db, scope, LAST_DAY, UUID);
      expect(brief).toContain("Teammate Half");
      expect(brief).toContain(INJURY_NOTE);
      expect(brief).not.toContain("Main limiter");
    }
  );

  it("ignores a teammate's doc under the same key that belongs to another group, and uses the athlete's own", async () => {
    const scope: DebriefScope = { uid: "a", groupId: "g", memberUids: ["a", "b"] };
    await seed("a", UUID, { groupId: "g", eventDate: "2026-11-20", eventName: "Own Half" });
    await seed("b", UUID, { groupId: "other", eventDate: "2026-11-20", eventName: "Other Group Half", answers: { ...answers, body: "hurts" } });
    const brief = await afterRaceBriefFor(db, scope, LAST_DAY, UUID);
    expect(brief).toContain("Own Half");
    expect(brief).toContain(EVIDENCE);
    expect(brief).not.toContain(INJURY_NOTE);
  });

  it("ignores a debrief that belongs to another group", async () => {
    const scope: DebriefScope = { uid: "a", groupId: "g", memberUids: ["a"] };
    await seed("a", UUID, { groupId: "other", eventDate: "2026-11-20" });
    expect(await afterRaceBriefFor(db, scope, LAST_DAY, UUID)).toBeNull();
  });

  it("is null for a scope with no members, without reading any debrief", async () => {
    const getAll = vi.spyOn(db, "getAll");
    try {
      expect(await afterRaceBriefFor(db, { uid: "a", groupId: "g", memberUids: [] }, LAST_DAY, UUID)).toBeNull();
      expect(getAll).not.toHaveBeenCalled();
    } finally {
      getAll.mockRestore();
    }
  });

  it("treats an invalid id as absent and looks up by date", async () => {
    await seed("u", UUID);
    expect(await afterRaceBriefFor(db, soloScope("u"), LAST_DAY, "../x")).toContain(EVIDENCE);
    expect(await afterRaceBriefFor(db, soloScope("u"), LAST_DAY, "a/b/c")).toContain(EVIDENCE);
    expect(await afterRaceBriefFor(db, soloScope("u"), "2026-11-20", "a/b/c")).toBeNull();
  });
});

describe("afterRaceBriefFor with no event id", () => {
  it("looks up by the event date, as before", async () => {
    await seed("u", UUID);
    expect(await afterRaceBriefFor(db, soloScope("u"), LAST_DAY)).toContain(EVIDENCE);
    expect(await afterRaceBriefFor(db, soloScope("u"), LAST_DAY, undefined)).toContain(EVIDENCE);
    expect(await afterRaceBriefFor(db, soloScope("u"), "2026-11-20")).toBeNull();
  });
});

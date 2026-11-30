import { describe, it, expect } from "vitest";
// @ts-expect-error: a browser module with no types
import { isPastEvent, splitEvents, collectEvents, shiftEndDate } from "../../public/js/events-editor.js";
import { reconcileEvents } from "../src/lib/eventReconciliation";

const TODAY = "2026-11-30";

describe("isPastEvent", () => {
  it.each([
    ["a single-day event before today", { name: "Race", date: "2026-11-29" }, true],
    ["a single-day event today", { name: "Race", date: "2026-11-30" }, false],
    ["a multi-day event before its endDate", { name: "Stage race", date: "2026-11-28", endDate: "2026-12-01" }, false],
    ["a multi-day event on its endDate", { name: "Stage race", date: "2026-11-28", endDate: "2026-11-30" }, false],
    ["a multi-day event the day after its endDate", { name: "Stage race", date: "2026-11-27", endDate: "2026-11-29" }, true],
    ["an undated event", { name: "Someday", date: null }, false],
  ])("%s: past is %s", (_, event, past) => {
    expect(isPastEvent(event, TODAY)).toBe(past);
  });
});

describe("splitEvents", () => {
  it("tags past events and keeps a running multi-day event upcoming, in order", () => {
    const done = { name: "Done", date: "2026-11-01" };
    const running = { name: "Stage race", date: "2026-11-29", endDate: "2026-12-01" };
    const later = { name: "Later", date: "2027-02-01" };
    const undated = { name: "Someday", date: null };
    expect(splitEvents([done, running, later, undated], TODAY)).toEqual({ upcoming: [running, later, undated], past: [done] });
  });

  it("is empty for no events", () => {
    expect(splitEvents(null, TODAY)).toEqual({ upcoming: [], past: [] });
  });
});

describe("collectEvents", () => {
  const row = (name: string, date: string, keptFields: Record<string, unknown> = {}) => ({
    keptFields,
    querySelector: (selector: string) => ({ ".event-name": { value: name }, ".event-date": { value: date } } as Record<string, { value: string }>)[selector],
  });
  const container = (rows: ReturnType<typeof row>[]) => ({
    querySelectorAll: (selector: string) => (selector === ".event-row" ? rows : []),
  });

  it("keeps every named row, past ones too, with their endDate and finish time", () => {
    const rows = [
      row(" Upcoming ", "2027-02-01"),
      row("Undated", ""),
      row("", "2027-03-01"),
      row("Stage race", "2026-11-01", { endDate: "2026-11-03", finishTimeMinutes: 600 }),
      row("Hyrox", "2026-10-01", { finishTimeMinutes: 85 }),
    ];
    expect(collectEvents(container(rows))).toEqual([
      { name: "Upcoming", date: "2027-02-01" },
      { name: "Undated", date: null },
      { name: "Stage race", date: "2026-11-01", endDate: "2026-11-03", finishTimeMinutes: 600 },
      { name: "Hyrox", date: "2026-10-01", finishTimeMinutes: 85 },
    ]);
  });

  it("never saves an endDate before the date", () => {
    const rows = [row("Stage race", "2026-12-10", { endDate: "2026-11-03", finishTimeMinutes: 600 })];
    expect(collectEvents(container(rows))).toEqual([{ name: "Stage race", date: "2026-12-10", finishTimeMinutes: 600 }]);
  });
});

describe("shiftEndDate", () => {
  it("moves the end date with a changed date, keeping the span", () => {
    expect(shiftEndDate("2026-11-03", "2026-11-01", "2026-12-30")).toBe("2027-01-01");
    expect(shiftEndDate("2026-11-03", "2026-11-01", "2026-10-30")).toBe("2026-11-01");
  });

  it("has nothing to shift without an end date, or once the date is cleared", () => {
    expect(shiftEndDate(undefined, "2026-11-01", "2026-12-01")).toBeNull();
    expect(shiftEndDate("2026-11-03", "2026-11-01", "")).toBeNull();
  });
});

describe("a reconciled multi-day event on the Program page", () => {
  it("stays upcoming while it is running", () => {
    const [stageRace] = reconcileEvents([], [{ name: "Stage race", date: "2026-11-20", endDate: "2026-11-22" }], new Date("2026-11-21T00:00:00Z"));
    expect(stageRace.endDate).toBe("2026-11-22");
    expect(splitEvents([stageRace], "2026-11-21").upcoming).toEqual([stageRace]);
  });
});

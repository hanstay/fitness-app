import { describe, it, expect } from "vitest";
// @ts-expect-error: a browser module with no types
import { isPastEvent, splitEvents, collectEvents } from "../../public/js/events-editor.js";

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
});

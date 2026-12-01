import { describe, it, expect } from "vitest";
import { formatActivityLine } from "../src/generate/groundingData";

const run = { date: "2026-10-10", type: "Run", name: "Track", duration_s: 1800, distance_km: 6 };

describe("formatActivityLine", () => {
  it("adds a laps line under the activity when there are laps to show", () => {
    expect(formatActivityLine({ ...run, laps: [{ durationS: 270, distanceM: 1000, avgHr: 165, maxHr: 172 }] }))
      .toBe(`- 2026-10-10 · Run · "Track" · 30 min · 6km\n  laps: 1) 4:30 1000m HR 165/172`);
  });

  it("adds no laps line when there are no laps or none with anything to show", () => {
    const line = `- 2026-10-10 · Run · "Track" · 30 min · 6km`;
    expect(formatActivityLine(run)).toBe(line);
    expect(formatActivityLine({ ...run, laps: null })).toBe(line);
    expect(formatActivityLine({ ...run, laps: [] })).toBe(line);
    expect(formatActivityLine({ ...run, laps: [{ durationS: null, distanceM: 0, avgHr: null, maxHr: null }] })).toBe(line);
  });
});

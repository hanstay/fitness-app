import { describe, it, expect } from "vitest";
import { formatLaps, ActivityLap } from "../src/lib/trainingLog";

const lap = (durationS: number | null, distanceM: number | null, avgHr: number | null, maxHr: number | null): ActivityLap =>
  ({ durationS, distanceM, avgHr, maxHr });

describe("formatLaps", () => {
  it("lists each lap's duration, distance and HR", () => {
    expect(formatLaps([lap(270, 1000, 165, 172), lap(130, null, 170, 178)]))
      .toBe("laps: 1) 4:30 1000m HR 165/172; 2) 2:10 HR 170/178");
  });

  it("shows distance only when it is above zero", () => {
    expect(formatLaps([lap(60, 0, null, null), lap(65, 400, null, null)])).toBe("laps: 1) 1:00; 2) 1:05 400m");
  });

  it("shows avg alone as HR a and max alone as HR max m", () => {
    expect(formatLaps([lap(60, null, 150, null), lap(61, null, null, 180)])).toBe("laps: 1) 1:00 HR 150; 2) 1:01 HR max 180");
  });

  it("skips laps with nothing to show and keeps the original lap numbers", () => {
    const out = formatLaps([lap(60, null, null, null), lap(null, null, null, null), lap(0, 0, null, null), lap(90, null, 140, null)]);
    expect(out).toBe("laps: 1) 1:00; 4) 1:30 HR 140");
    expect(out).not.toMatch(/(^|; |: )[23]\)/);
  });

  it("prints at most 30 laps and counts the rest", () => {
    const laps = Array.from({ length: 52 }, (_, i) => lap(60 + i, null, null, null));
    const out = formatLaps(laps);
    expect(out).toContain("30) 1:29");
    expect(out).not.toContain("31)");
    expect(out).toMatch(/\+22 more$/);
    expect(out.match(/\d+\)/g)).toHaveLength(30);
  });

  it("prints no '+N more' when 30 laps or fewer", () => {
    const out = formatLaps(Array.from({ length: 30 }, () => lap(60, null, null, null)));
    expect(out).toContain("30) 1:00");
    expect(out).not.toContain("more");
  });

  it("is empty when there are no laps to show", () => {
    expect(formatLaps([])).toBe("");
    expect(formatLaps([lap(null, null, null, null)])).toBe("");
    expect(formatLaps(null as unknown as ActivityLap[])).toBe("");
  });
});

import { describe, it, expect } from "vitest";
import { localDate, validTimeZone } from "../src/lib/timeZone";

describe("validTimeZone", () => {
  it("keeps a real IANA zone, in its canonical spelling", () => {
    expect(validTimeZone("Asia/Singapore")).toBe("Asia/Singapore");
    expect(validTimeZone("asia/singapore")).toBe("Asia/Singapore");
  });

  it("rejects anything else", () => {
    for (const raw of ["Mars/Olympus", "", 8, null, undefined, {}, "x".repeat(65)]) {
      expect(validTimeZone(raw)).toBeUndefined();
    }
  });
});

describe("localDate", () => {
  const instant = new Date("2026-11-29T16:26:00Z");

  it("is the date in the given zone", () => {
    expect(localDate(instant, "Asia/Singapore")).toBe("2026-11-30");
    expect(localDate(instant, "America/Los_Angeles")).toBe("2026-11-29");
  });

  it("is the UTC date without a zone", () => {
    expect(localDate(instant)).toBe("2026-11-29");
  });

  it("follows daylight saving", () => {
    expect(localDate(new Date("2026-07-01T04:30:00Z"), "America/New_York")).toBe("2026-07-01");
    expect(localDate(new Date("2026-01-01T04:30:00Z"), "America/New_York")).toBe("2025-12-31");
  });
});

import { describe, it, expect } from "vitest";
import { localDate, validTimeZone } from "../src/lib/timeZone";

describe("validTimeZone", () => {
  it.each(["Asia/Singapore", "Pacific/Kiritimati", "Etc/GMT+12", "Etc/GMT-14", "America/New_York", "Europe/London"])(
    "keeps %s as given",
    (zone) => {
      expect(validTimeZone(zone)).toBe(zone);
    }
  );

  it.each([
    ["utc", "UTC"],
    ["asia/singapore", "Asia/Singapore"],
    ["PACIFIC/KIRITIMATI", "Pacific/Kiritimati"],
  ])("canonicalises the spelling of %s", (raw, canonical) => {
    expect(validTimeZone(raw)).toBe(canonical);
  });

  it.each([
    ["US/Eastern", "America/New_York"],
    ["Asia/Calcutta", "Asia/Kolkata"],
    ["Etc/UTC", "UTC"],
    ["GMT", "UTC"],
  ])("keeps the alias %s as a zone that dates like %s", (alias, target) => {
    const zone = validTimeZone(alias);
    expect(zone).toBeDefined();
    expect(validTimeZone(zone)).toBe(zone);
    for (const instant of ["2026-01-15T04:59:00Z", "2026-07-15T03:59:00Z", "2026-11-29T18:45:00Z"]) {
      expect(localDate(new Date(instant), zone)).toBe(localDate(new Date(instant), target));
    }
  });

  it.each([
    ["a made-up zone", "Mars/Olympus"],
    ["a made-up name", "local"],
    ["an empty string", ""],
    ["leading whitespace", " Asia/Singapore"],
    ["trailing whitespace", "Asia/Singapore "],
    ["an embedded NUL", "Europe/London\u0000"],
    ["a number", 8],
    ["a boolean", true],
    ["null", null],
    ["undefined", undefined],
    ["an array", ["Asia/Singapore"]],
    ["an object", { timeZone: "Asia/Singapore" }],
  ])("rejects %s", (_, raw) => {
    expect(validTimeZone(raw)).toBeUndefined();
  });
});

describe("localDate", () => {
  it("is the UTC date without a zone", () => {
    expect(localDate(new Date("2026-11-29T16:26:00Z"))).toBe("2026-11-29");
  });

  it.each([
    ["Asia/Singapore", "2026-11-29T16:26:00Z", "2026-11-30"],
    ["America/Los_Angeles", "2026-11-29T16:26:00Z", "2026-11-29"],
    ["America/New_York", "2026-03-08T04:59:59Z", "2026-03-07"],
    ["America/New_York", "2026-03-08T05:00:00Z", "2026-03-08"],
    ["America/New_York", "2026-03-09T03:59:59Z", "2026-03-08"],
    ["America/New_York", "2026-03-09T04:00:00Z", "2026-03-09"],
    ["America/New_York", "2026-11-01T03:59:59Z", "2026-10-31"],
    ["America/New_York", "2026-11-01T04:00:00Z", "2026-11-01"],
    ["America/New_York", "2026-11-02T04:59:59Z", "2026-11-01"],
    ["America/New_York", "2026-11-02T05:00:00Z", "2026-11-02"],
    ["Europe/London", "2026-03-28T23:59:59Z", "2026-03-28"],
    ["Europe/London", "2026-03-29T00:00:00Z", "2026-03-29"],
    ["Europe/London", "2026-03-29T22:59:59Z", "2026-03-29"],
    ["Europe/London", "2026-03-29T23:00:00Z", "2026-03-30"],
    ["Europe/London", "2026-10-24T22:59:59Z", "2026-10-24"],
    ["Europe/London", "2026-10-24T23:00:00Z", "2026-10-25"],
    ["Europe/London", "2026-10-25T23:59:59Z", "2026-10-25"],
    ["Europe/London", "2026-10-26T00:00:00Z", "2026-10-26"],
    ["Pacific/Kiritimati", "2026-11-29T09:59:59Z", "2026-11-29"],
    ["Pacific/Kiritimati", "2026-11-29T10:00:00Z", "2026-11-30"],
    ["Pacific/Kiritimati", "2026-12-31T10:00:00Z", "2027-01-01"],
    ["Etc/GMT+12", "2026-11-30T11:59:59Z", "2026-11-29"],
    ["Etc/GMT+12", "2026-11-30T12:00:00Z", "2026-11-30"],
    ["Etc/GMT+12", "2027-01-01T11:00:00Z", "2026-12-31"],
  ])("in %s at %s is %s", (zone, instant, date) => {
    expect(localDate(new Date(instant), zone)).toBe(date);
  });

  it("puts the two extreme offsets two dates apart at the same instant", () => {
    const instant = new Date("2026-11-29T11:30:00Z");
    expect([localDate(instant, "Etc/GMT+12"), localDate(instant), localDate(instant, "Pacific/Kiritimati")])
      .toEqual(["2026-11-28", "2026-11-29", "2026-11-30"]);
  });
});

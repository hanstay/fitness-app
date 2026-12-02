import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join, normalize, relative, resolve } from "node:path";

const PUBLIC = resolve(__dirname, "../../public");

const assets = (): string[] => {
  const source = readFileSync(join(PUBLIC, "sw.js"), "utf8");
  const list = source.match(/const ASSETS = \[([\s\S]*?)\];/)?.[1] ?? "";
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]).filter((a) => a !== "./");
};

const localReferences = (file: string): string[] => {
  const source = readFileSync(join(PUBLIC, file), "utf8");
  const found = [
    ...source.matchAll(/(?:from\s+|import\s+)["'](\.{1,2}\/[^"':]+\.js)["']/g),
    ...(file.endsWith(".html") ? source.matchAll(/<script[^>]*\ssrc=["']([^"':]+\.js)["']/g) : []),
  ].map((m) => m[1]);
  return found.map((ref) => relative(PUBLIC, normalize(join(PUBLIC, dirname(file), ref))));
};

describe("service worker offline assets", () => {
  const listed = assets();

  it("lists only files that exist", () => {
    expect(listed.filter((a) => !existsSync(join(PUBLIC, a)))).toEqual([]);
  });

  it("lists every local script that a listed page or script loads", () => {
    const missing = listed
      .filter((a) => a.endsWith(".html") || a.endsWith(".js"))
      .flatMap((file) => localReferences(file).filter((ref) => !listed.includes(ref)).map((ref) => `${file} -> ${ref}`));
    expect(missing).toEqual([]);
  });

  it("lists the check-in page", () => {
    expect(listed).toContain("checkin.html");
  });
});

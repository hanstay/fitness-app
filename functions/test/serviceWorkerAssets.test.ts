import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

const PUBLIC = join(__dirname, "..", "..", "public");
const read = (path: string) => readFileSync(join(PUBLIC, path), "utf8");

const assets = (): string[] => {
  const list = read("sw.js").match(/const ASSETS = \[([\s\S]*?)\];/)?.[1] ?? "";
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);
};

const localRefs = (path: string): string[] => {
  const source = read(path);
  const refs = [
    ...(path.endsWith(".html") ? [...source.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]) : []),
    ...[...source.matchAll(/(?:from|import)\s*"(\.{1,2}\/[^"]+)"/g)].map((m) => m[1]),
  ].filter((ref) => !/^[a-z]+:/i.test(ref));
  return refs.map((ref) => posix.normalize(posix.join(posix.dirname(path), ref)));
};

const needed = (pages: string[]): Set<string> => {
  const seen = new Set<string>();
  const visit = (path: string) => {
    if (seen.has(path)) return;
    seen.add(path);
    localRefs(path).forEach(visit);
  };
  pages.forEach(visit);
  return seen;
};

describe("offline cache", () => {
  it("caches the check-in page", () => {
    expect(assets()).toContain("checkin.html");
  });

  it("lists only files that exist, since one missing file fails the whole install", () => {
    expect(assets().filter((a) => a !== "./" && !existsSync(join(PUBLIC, a)))).toEqual([]);
  });

  it("caches every script a cached page loads, and everything those scripts import", () => {
    const cached = new Set(assets());
    const pages = [...cached].filter((a) => a.endsWith(".html"));
    expect([...needed(pages)].filter((f) => !cached.has(f)).sort()).toEqual([]);
  });
});

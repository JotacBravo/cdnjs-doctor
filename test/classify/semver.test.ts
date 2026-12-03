import { describe, expect, it } from "vitest";
import { compare, comparePrefix, isStable, isValid, max, numericPrefix, parse } from "../../src/classify/semver";

describe("parse", () => {
  it("parses core, prerelease and ignores build metadata", () => {
    expect(parse("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, prerelease: [] });
    expect(parse("7.0.0-alpha.111+sha.1")).toEqual({ major: 7, minor: 0, patch: 0, prerelease: ["alpha", 111] });
  });

  it.each(["67.5", "67.5.zenodo", "v1.2.3", "01.2.3", "1.2", "1.2.3.4", "", "4.9.2-"])("rejects %j", (v) => {
    expect(parse(v)).toBeNull();
    expect(isValid(v)).toBe(false);
  });

  it("accepts non-standard but valid prereleases", () => {
    expect(isValid("4.9.2-caf1")).toBe(true);
    expect(isStable("4.9.2-caf1")).toBe(false);
  });
});

describe("compare", () => {
  // Each version is lower than the next one (semver.org §11 plus our own rules).
  const ordered = [
    "67.5", // not semver: below every valid version
    "0.0.1",
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.10.0",
    "2.0.0",
  ];

  const pairs = ordered.flatMap((a, i) => {
    const b = ordered[i + 1];
    return b === undefined ? [] : [[a, b] as const];
  });

  it.each(pairs)("%s < %s", (a, b) => {
    expect(compare(a, b)).toBe(-1);
    expect(compare(b, a)).toBe(1);
  });

  it("treats build metadata as equal precedence", () => {
    expect(compare("1.0.0+a", "1.0.0+b")).toBe(0);
  });

  it("sorts 3-part semver above newer-looking non-semver versions (canvasXpress)", () => {
    expect(max(["24.8.1", "67.0", "67.5", "67.5.zenodo"])).toBe("24.8.1");
  });

  it("returns undefined for an empty list", () => {
    expect(max([])).toBeUndefined();
  });
});

describe("numericPrefix", () => {
  it("extracts leading numbers", () => {
    expect(numericPrefix("67.5.zenodo")).toEqual([67, 5]);
    expect(numericPrefix("v2.1")).toEqual([2, 1]);
    expect(numericPrefix("latest")).toEqual([]);
  });

  it("compares prefixes of different lengths", () => {
    expect(comparePrefix([67, 5], [24, 8, 1])).toBe(1);
    expect(comparePrefix([24, 8], [24, 8, 0])).toBe(0);
    expect(comparePrefix([1], [1, 0, 1])).toBe(-1);
  });
});

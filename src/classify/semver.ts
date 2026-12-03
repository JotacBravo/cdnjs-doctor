// Version ordering as cdnjs applies it: strict semver 2.0 precedence, and
// anything that isn't valid 3-part semver sorts below every valid version
// (https://github.com/cdnjs/packages/pull/2198#issuecomment-5525726704).

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: (string | number)[];
}

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

export function parse(version: string): SemVer | null {
  const m = SEMVER.exec(version);
  if (!m) return null;
  const [, major, minor, patch, pre] = m;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: pre === undefined ? [] : pre.split(".").map((id) => (/^\d+$/.test(id) ? Number(id) : id)),
  };
}

export function isValid(version: string): boolean {
  return parse(version) !== null;
}

export function isStable(version: string): boolean {
  const v = parse(version);
  return v !== null && v.prerelease.length === 0;
}

function compareIdentifiers(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  // Numeric identifiers have lower precedence than alphanumeric ones.
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareParsed(a: SemVer, b: SemVer): number {
  const core = a.major - b.major || a.minor - b.minor || a.patch - b.patch;
  if (core !== 0) return core;
  // A version without prerelease ranks above the same version with one.
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return b.prerelease.length - a.prerelease.length;
  }
  const len = Math.max(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < len; i++) {
    const x = a.prerelease[i];
    const y = b.prerelease[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const c = compareIdentifiers(x, y);
    if (c !== 0) return c;
  }
  return 0;
}

/** Negative if a < b, positive if a > b, 0 if equal precedence. */
export function compare(a: string, b: string): number {
  const pa = parse(a);
  const pb = parse(b);
  if (pa && pb) return Math.sign(compareParsed(pa, pb));
  if (pa) return 1;
  if (pb) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function max(versions: Iterable<string>): string | undefined {
  let best: string | undefined;
  for (const v of versions) {
    if (best === undefined || compare(v, best) > 0) best = v;
  }
  return best;
}

/**
 * Leading numbers of a version that isn't valid semver, e.g. "67.5" -> [67, 5],
 * "67.5.zenodo" -> [67, 5]. Used to tell when such a version looks newer than
 * a valid one even though it sorts below it.
 */
export function numericPrefix(version: string): number[] {
  const m = /^v?(\d+(?:\.\d+)*)/.exec(version);
  return m?.[1] === undefined ? [] : m[1].split(".").map(Number);
}

export function comparePrefix(a: number[], b: number[]): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

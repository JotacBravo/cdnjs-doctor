import { compare, comparePrefix, isStable, isValid, max, numericPrefix } from "./semver";
import type { AutoupdateConfig, CdnjsLibrary, Diagnosis, Upstream, UpstreamVersion } from "./types";

/** Releases younger than this are assumed to still be in the bot's queue. */
export const QUEUE_WINDOW_MS = 72 * 60 * 60 * 1000;

/** Missing releases older than this, and below cdnjs latest, are not counted. */
export const OLD_GAP_MS = 365 * 24 * 60 * 60 * 1000;

const MAX_LISTED = 5;

/**
 * Pure: everything it needs comes in as arguments, `now` included.
 * Rules run in order and the first match wins; see docs/decisions.md for why
 * this order.
 */
export function classify(
  config: AutoupdateConfig,
  cdnjs: CdnjsLibrary,
  upstream: Upstream,
  now: number,
): Diagnosis {
  const diagnosis = classifyRules(config, cdnjs, upstream, now);
  // A deprecated package isn't stuck by itself: most deprecated packages are
  // fully on cdnjs. It's context for whatever the rules found.
  if (upstream.found && upstream.deprecated !== undefined) {
    return { ...diagnosis, evidence: [...diagnosis.evidence, `npm package is deprecated: "${upstream.deprecated}"`] };
  }
  return diagnosis;
}

function classifyRules(config: AutoupdateConfig, cdnjs: CdnjsLibrary, upstream: Upstream, now: number): Diagnosis {
  if (!upstream.found) {
    const why =
      upstream.unpublishedAt === undefined
        ? `${config.source} target "${config.target}" was not found upstream`
        : `npm package "${config.target}" was unpublished on ${day(upstream.unpublishedAt)}`;
    return result("SOURCE_BROKEN", "high", [why]);
  }
  if (cdnjs.versions.length === 0) {
    return result("UNKNOWN", "low", ["cdnjs lists no versions for this library"]);
  }

  const byVersion = new Map(upstream.versions.map((v) => [v.version, v]));
  const onCdnjs = new Set(cdnjs.versions);
  const cdnjsLatest = cdnjs.latest ?? max(cdnjs.versions);
  const expectedLatest = latestStable(upstream);

  // FILEMAP_NO_MATCH: cdnjs created newer versions but found no files for
  // them, so it keeps serving an older one (PKI.js, modernizr, pnp-config-store).
  if (cdnjsLatest !== undefined) {
    const empty = (cdnjs.emptyVersions ?? []).filter((v) => isStable(v) && compare(v, cdnjsLatest) > 0);
    const newest = max(empty);
    if (newest !== undefined) {
      return result(
        "FILEMAP_NO_MATCH",
        "high",
        [
          `cdnjs lists ${newest} with no files and keeps serving ${cdnjsLatest}`,
          "the config's fileMap matches nothing in the newer releases",
        ],
        empty.sort((a, b) => compare(b, a)),
      );
    }
  }

  // MISTAGGED_VERSION: a release deprecated upstream that ranks above npm's
  // own latest (codemirror 6.65.7). A deprecation on an older version is
  // usually a rename notice, not a mistake (nlp_compromise).
  if (
    cdnjsLatest !== undefined &&
    upstream.deprecated === undefined &&
    upstream.latest !== undefined &&
    isValid(upstream.latest) &&
    isValid(cdnjsLatest) &&
    compare(cdnjsLatest, upstream.latest) > 0
  ) {
    const deprecated = byVersion.get(cdnjsLatest)?.deprecated;
    if (deprecated !== undefined) {
      return result("MISTAGGED_VERSION", "high", [
        `cdnjs latest is ${cdnjsLatest}, which is deprecated upstream: "${deprecated}"`,
        ...(expectedLatest ? [`upstream latest stable is ${expectedLatest}`] : []),
      ]);
    }
  }

  // AHEAD_OF_UPSTREAM_LATEST: cdnjs serves a line npm doesn't call latest
  // (a stub major, a "next" line never promoted, a pre-npm version).
  if (
    cdnjsLatest !== undefined &&
    upstream.latest !== undefined &&
    isStable(upstream.latest) &&
    isStable(cdnjsLatest) &&
    compare(cdnjsLatest, upstream.latest) > 0
  ) {
    return result("AHEAD_OF_UPSTREAM_LATEST", "medium", [
      `cdnjs serves ${cdnjsLatest}, above npm's latest tag ${upstream.latest}`,
      byVersion.has(cdnjsLatest)
        ? `npm has ${cdnjsLatest} but doesn't tag it latest`
        : `${cdnjsLatest} isn't on npm`,
    ]);
  }

  // NON_SEMVER_UPSTREAM: releases named without three numbers (canvasXpress
  // "67.5") rank below any valid version on cdnjs. Tags that only look like
  // versions don't count, nor ones older than what cdnjs serves.
  if (cdnjsLatest !== undefined && isValid(cdnjsLatest)) {
    const latestPrefix = numericPrefix(cdnjsLatest);
    const servedAt = byVersion.get(cdnjsLatest)?.publishedAt;
    const looksNewer = upstream.versions
      .filter(
        (v) =>
          !isValid(v.version) &&
          looksLikeRelease(v.version) &&
          comparePrefix(numericPrefix(v.version), latestPrefix) > 0 &&
          (servedAt === undefined || v.publishedAt === undefined || v.publishedAt > servedAt),
      )
      .map((v) => v.version);
    if (looksNewer.length > 0) {
      return result(
        "NON_SEMVER_UPSTREAM",
        "high",
        [
          `upstream has releases that are not 3-part semver and look newer than ${cdnjsLatest}: ${list(looksNewer)}`,
          `cdnjs sorts these below every valid semver version, so ${cdnjsLatest} stays the latest`,
        ],
        looksNewer.filter((v) => !onCdnjs.has(v)),
      );
    }
  }

  // PRERELEASE_BLOCKING
  if (
    cdnjsLatest !== undefined &&
    isValid(cdnjsLatest) &&
    !isStable(cdnjsLatest) &&
    // When npm's own latest tag is this prerelease, cdnjs is just following it.
    cdnjsLatest !== upstream.latest &&
    expectedLatest !== undefined &&
    cdnjsLatest !== expectedLatest
  ) {
    return result(
      "PRERELEASE_BLOCKING",
      "high",
      [`cdnjs latest is the prerelease ${cdnjsLatest}, upstream latest stable is ${expectedLatest}`],
      onCdnjs.has(expectedLatest) ? [] : [expectedLatest],
    );
  }

  // Which stable releases should be on cdnjs but aren't. Only releases above
  // the oldest version cdnjs has count, so pre-cdnjs history is not "missing".
  const oldest = oldestValid(cdnjs.versions);
  const missingAll = upstream.versions.filter(
    (v) =>
      isStable(v.version) &&
      v.deprecated === undefined &&
      !onCdnjs.has(v.version) &&
      (oldest === undefined || compare(v.version, oldest) > 0),
  );
  const ignored = missingAll.filter((v) => isIgnored(v.version, config.ignoreVersions));
  // Old gaps below the latest (mermaid 8.4.5, from 2020) are reported but
  // don't make a library count as stuck.
  const stale = missingAll.filter(
    (v) =>
      !ignored.includes(v) &&
      v.publishedAt !== undefined &&
      now - v.publishedAt > OLD_GAP_MS &&
      cdnjsLatest !== undefined &&
      compare(v.version, cdnjsLatest) < 0,
  );
  const missing = missingAll
    .filter((v) => !ignored.includes(v) && !stale.includes(v))
    .sort((a, b) => compare(b.version, a.version));
  const missingNames = missing.map((v) => v.version);
  const staleNote =
    stale.length > 0 ? [`older releases missing, not counted: ${list(stale.map((v) => v.version))}`] : [];

  // IGNORED_BY_CONFIG: only when the config is what holds the latest back.
  if (expectedLatest !== undefined && ignored.some((v) => v.version === expectedLatest)) {
    return result(
      "IGNORED_BY_CONFIG",
      "high",
      [`upstream latest stable ${expectedLatest} matches autoupdate.ignoreVersions`],
      missingNames,
    );
  }

  // UP_TO_DATE
  if (missing.length === 0) {
    return result("UP_TO_DATE", "high", [
      `cdnjs has upstream latest stable ${expectedLatest ?? cdnjsLatest ?? "(none)"}`,
      ...(ignored.length > 0 ? [`ignored by config: ${list(ignored.map((v) => v.version))}`] : []),
      ...staleNote,
    ]);
  }

  // FILEMAP_NO_MATCH, second form: the newest missing release exists upstream
  // but none of its files match the fileMap, so the bot has nothing to publish.
  const check = upstream.fileCheck;
  if (check !== undefined && !check.truncated && check.matching === 0 && missingNames.includes(check.version)) {
    return result(
      "FILEMAP_NO_MATCH",
      "high",
      [
        check.files === 0
          ? `upstream ${check.version} has no files`
          : `upstream ${check.version} has ${String(check.files)} files, none matching the config's fileMap`,
        `fileMap: ${describeFileMap(config.fileMap ?? [])}`,
        ...staleNote,
      ],
      missingNames,
    );
  }

  // QUEUE_LAG
  const old = missing.filter((v) => v.publishedAt === undefined || now - v.publishedAt >= QUEUE_WINDOW_MS);
  if (old.length === 0) {
    return result(
      "QUEUE_LAG",
      "high",
      [...missing.map((v) => `${v.version} was published ${String(hoursAgo(v, now))} h ago`), ...staleNote],
      missingNames,
    );
  }

  // SKIPPED_OLDER_RELEASE: the bot skips releases published before the newest
  // version it already has (cdnjs/cdnjs#14263, comment of 2026-11-03).
  const skipped = old.map((v) => ({ v, newer: firstCdnjsVersionPublishedAfter(v, cdnjs.versions, byVersion) }));
  const explained = skipped.filter((s) => s.newer !== undefined);
  const evidence = explained.map(
    ({ v, newer }) =>
      `${v.version} (published ${day(v.publishedAt)}) is missing, but cdnjs has ${newer?.version ?? ""}, published later on ${day(newer?.publishedAt)}`,
  );
  if (explained.length === old.length) {
    return result("SKIPPED_OLDER_RELEASE", "medium", [...capped(evidence), ...staleNote], missingNames);
  }

  const unexplained = skipped.filter((s) => s.newer === undefined).map((s) => s.v);
  return result(
    "UNKNOWN",
    "low",
    [
      `missing with no rule that explains it: ${list(unexplained.map((v) => v.version))}`,
      ...(unexplained.some((v) => v.publishedAt === undefined) ? ["some missing releases have no publish time"] : []),
      ...capped(evidence),
      ...staleNote,
    ],
    missingNames,
  );
}

/**
 * A non-semver tag that could be a real release: not a bare number ("4",
 * "895091"), not a date ("2014-12-13"), not a prerelease written without a
 * hyphen ("0.5.0rc1").
 */
export function looksLikeRelease(tag: string): boolean {
  if (/^v?\d+$/.test(tag)) return false;
  if (/^\d{4}[-.]\d{1,2}[-.]\d{1,2}$/.test(tag)) return false;
  if (/(alpha|beta|rc|pre|dev|snapshot|canary|nightly|next)/i.test(tag)) return false;
  return /^v?\d+\.\d+/.test(tag);
}

function describeFileMap(fileMap: { basePath: string; files: string[] }[]): string {
  const globs = fileMap.flatMap((e) => e.files.map((f) => (e.basePath === "" ? f : `${e.basePath.replace(/\/+$/, "")}/${f}`)));
  return globs.length === 0 ? "(empty)" : list(globs);
}

function result(
  category: Diagnosis["category"],
  confidence: Diagnosis["confidence"],
  evidence: string[],
  missing: string[] = [],
): Diagnosis {
  return { category, confidence, evidence, missing };
}

function latestStable(upstream: Extract<Upstream, { found: true }>): string | undefined {
  if (upstream.latest !== undefined && isStable(upstream.latest)) return upstream.latest;
  return max(upstream.versions.filter((v) => isStable(v.version) && v.deprecated === undefined).map((v) => v.version));
}

function oldestValid(versions: string[]): string | undefined {
  let oldest: string | undefined;
  for (const v of versions) {
    if (isValid(v) && (oldest === undefined || compare(v, oldest) < 0)) oldest = v;
  }
  return oldest;
}

/**
 * `ignoreVersions` entries are globs (`*-alpha*`, `0.[0-7].*`), matched
 * against the whole version. Which glob library the bot uses is not confirmed
 * (docs/decisions.md); this covers `*`, `?`, `[...]` and `[!...]`.
 */
export function isIgnored(version: string, patterns: string[] = []): boolean {
  return patterns.some((p) => globToRegExp(p)?.test(version) ?? p === version);
}

/** Returns null when the pattern can't become a valid regex (e.g. `[z-a]`). */
export function globToRegExp(glob: string): RegExp | null {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob.charAt(i);
    const classEnd = c === "[" ? glob.indexOf("]", i + 1) : -1;
    if (c === "*") {
      source += ".*";
    } else if (c === "?") {
      source += ".";
    } else if (classEnd > i + 1) {
      const body = glob.slice(i + 1, classEnd).replace(/\\/g, "\\\\");
      source += body.startsWith("!") ? `[^${body.slice(1)}]` : `[${body}]`;
      i = classEnd;
    } else {
      source += c.replace(/[.+^${}()|[\]\\/]/g, "\\$&");
    }
  }
  try {
    return new RegExp(`^${source}$`);
  } catch {
    return null;
  }
}

function firstCdnjsVersionPublishedAfter(
  missing: UpstreamVersion,
  cdnjsVersions: string[],
  byVersion: Map<string, UpstreamVersion>,
): UpstreamVersion | undefined {
  if (missing.publishedAt === undefined) return undefined;
  const after = missing.publishedAt;
  let first: UpstreamVersion | undefined;
  for (const name of cdnjsVersions) {
    const v = byVersion.get(name);
    if (v?.publishedAt === undefined || v.publishedAt <= after) continue;
    if (first?.publishedAt === undefined || v.publishedAt < first.publishedAt) first = v;
  }
  return first;
}

function hoursAgo(v: UpstreamVersion, now: number): number {
  return v.publishedAt === undefined ? NaN : Math.floor((now - v.publishedAt) / 3_600_000);
}

function day(ms: number | undefined): string {
  return ms === undefined ? "unknown date" : new Date(ms).toISOString().slice(0, 10);
}

function list(items: string[]): string {
  return items.length <= MAX_LISTED
    ? items.join(", ")
    : `${items.slice(0, MAX_LISTED).join(", ")} and ${String(items.length - MAX_LISTED)} more`;
}

function capped(lines: string[]): string[] {
  return lines.length <= MAX_LISTED
    ? lines
    : [...lines.slice(0, MAX_LISTED), `... and ${String(lines.length - MAX_LISTED)} more`];
}

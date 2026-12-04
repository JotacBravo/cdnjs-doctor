import { classify } from "../classify/classify";
import { compare, isStable, max } from "../classify/semver";
import type { CdnjsLibrary, Upstream } from "../classify/types";
import type { LibraryConfig } from "../packages/parse";
import { fetchCdnjsLibrary, fetchCdnjsVersionFiles } from "../sources/cdnjs";
import { matchFileMap } from "../packages/filemap";
import { fetchGitFiles, fetchGitTags, type FileList, UnsupportedSourceError } from "../sources/github";
import { BodyTooLargeError, BudgetExceededError, HttpError, InvalidResponseError } from "../sources/http";
import { fetchNpmFiles, fetchNpmLatest, fetchNpmPackage, MAX_NPM_BYTES, successorCandidates } from "../sources/npm";
import type { CachedUpstream, CheckError, CheckResult, RunDeps, Source } from "./types";

/**
 * Subrequests a library needs at the least: cdnjs plus one upstream. The
 * optional lookups (a cdnjs version's files, upstream files, a successor) only
 * run when the budget still covers the required ones, so they never cause a
 * library to be deferred.
 */
export const MIN_SUBREQUESTS_PER_LIBRARY = 2;

/**
 * Fetches both sides for one library and classifies it. Never throws: a
 * failure becomes an error result with a class, and running out of budget
 * defers the library to the next batch.
 */
export async function checkLibrary(library: LibraryConfig, deps: RunDeps): Promise<CheckResult> {
  const { name, autoupdate } = library;
  if (deps.http.budget.remaining < MIN_SUBREQUESTS_PER_LIBRARY) return { name, status: "deferred" };

  let source: Source = "cdnjs";
  try {
    const cdnjs: CdnjsLibrary = (await fetchCdnjsLibrary(deps.http, name)) ?? { latest: null, versions: [] };
    // cdnjs serving something below a stable version it lists usually means
    // that version has no files. One extra request checks the highest one.
    const above = cdnjs.latest === null ? undefined : newestStableAbove(cdnjs.versions, cdnjs.latest);
    // Keep one request for the upstream, which isn't optional.
    if (above !== undefined && deps.http.budget.remaining >= 2) {
      const files = await fetchCdnjsVersionFiles(deps.http, name, above);
      if (files !== null && files.length === 0) cdnjs.emptyVersions = [above];
    }

    let upstream: Upstream;
    let cacheUpdate: { key: string; value: CachedUpstream } | undefined;
    const notes: string[] = [];
    if (autoupdate.source === "npm") {
      source = "npm";
      const key = `npm:${autoupdate.target}`;
      const cached = deps.cache.get(key);
      const maxBytes = deps.maxNpmBytes ?? MAX_NPM_BYTES;
      const result = await fetchNpmPackage(deps.http, autoupdate.target, cached?.etag, maxBytes);
      if (result.status === "not_modified") {
        if (cached === undefined) throw new InvalidResponseError(autoupdate.target, "304 without a cached copy");
        upstream = cached.upstream;
      } else {
        upstream = result.upstream;
        if (result.etag !== null) cacheUpdate = { key, value: { etag: result.etag, upstream } };
        if (result.abbreviated === true) {
          notes.push(`npm document is over ${String(maxBytes)} bytes; read the abbreviated one, which has no publish times`);
        }
      }
    } else {
      source = "github";
      if (deps.githubToken === undefined || deps.githubToken === "") {
        return { name, status: "error", error: { source, errorClass: "no_token", message: "GITHUB_TOKEN is not set" } };
      }
      upstream = await fetchGitTags(deps.http, deps.githubToken, autoupdate.target);
    }

    // An npm package that's gone may live on under a scoped name
    // (tsparticles-path-polygon -> @tsparticles/path-polygon).
    if (!upstream.found && autoupdate.source === "npm") {
      const successor = await findNpmSuccessor(autoupdate.target, deps);
      if (successor !== null) upstream = { ...upstream, successor };
    }

    let diagnosis = classify(autoupdate, cdnjs, upstream, deps.now);

    // A missing release the rules can't explain: see whether the fileMap finds
    // anything in it upstream. Optional: any failure leaves the diagnosis as is.
    const newestMissing = diagnosis.missing[0];
    if (
      upstream.found &&
      newestMissing !== undefined &&
      (diagnosis.category === "UNKNOWN" || diagnosis.category === "SKIPPED_OLDER_RELEASE")
    ) {
      const files = await listUpstreamFiles(autoupdate.source, autoupdate.target, newestMissing, deps);
      if (files !== null) {
        const matching = matchFileMap(autoupdate.fileMap ?? [], files.paths).length;
        const checked: Upstream = {
          ...upstream,
          fileCheck: { version: newestMissing, files: files.paths.length, matching, truncated: files.truncated },
        };
        diagnosis = classify(autoupdate, cdnjs, checked, deps.now);
      }
    }

    return {
      name,
      status: "ok",
      diagnosis: { ...diagnosis, evidence: [...diagnosis.evidence, ...notes] },
      cdnjsLatest: cdnjs.latest,
      upstreamLatest: upstreamLatest(upstream),
      ...(cacheUpdate === undefined ? {} : { cacheUpdate }),
    };
  } catch (error) {
    if (error instanceof BudgetExceededError) return { name, status: "deferred" };
    return { name, status: "error", error: toCheckError(error, source) };
  }
}

/** The first likely new name that exists on npm, or null (never throws). */
async function findNpmSuccessor(name: string, deps: RunDeps): Promise<{ name: string; latest: string } | null> {
  for (const candidate of successorCandidates(name)) {
    try {
      const latest = await fetchNpmLatest(deps.http, candidate);
      if (latest !== null) return { name: candidate, latest };
    } catch {
      return null;
    }
  }
  return null;
}

/** File list of one upstream release, or null if it can't be had (never throws). */
async function listUpstreamFiles(
  source: "npm" | "git",
  target: string,
  version: string,
  deps: RunDeps,
): Promise<FileList | null> {
  try {
    if (source === "npm") return await fetchNpmFiles(deps.http, target, version);
    if (deps.githubToken === undefined || deps.githubToken === "") return null;
    return await fetchGitFiles(deps.http, deps.githubToken, target, version);
  } catch {
    // Out of budget, too large, network: the check is a bonus, not a must.
    return null;
  }
}

function newestStableAbove(versions: string[], latest: string): string | undefined {
  return max(versions.filter((v) => isStable(v) && compare(v, latest) > 0));
}

function upstreamLatest(upstream: Upstream): string | null {
  if (!upstream.found) return null;
  return upstream.latest ?? max(upstream.versions.map((v) => v.version)) ?? null;
}

export function toCheckError(error: unknown, source: Source): CheckError {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof HttpError) {
    if (error.status === null) {
      const cause = error.cause;
      const timedOut = cause instanceof Error && cause.name === "AbortError";
      return { source, errorClass: timedOut ? "timeout" : "network", message };
    }
    if (error.status === 429 || error.status === 403) return { source, errorClass: "rate_limited", message };
    return { source, errorClass: error.status >= 500 ? "http_5xx" : "http_4xx", message };
  }
  if (error instanceof InvalidResponseError) return { source, errorClass: "invalid_response", message };
  if (error instanceof BodyTooLargeError) return { source, errorClass: "too_large", message };
  if (error instanceof UnsupportedSourceError) return { source, errorClass: "unsupported_source", message };
  // A JSON body that doesn't parse surfaces as a SyntaxError from response.json().
  if (error instanceof SyntaxError) return { source, errorClass: "invalid_response", message };
  return { source, errorClass: "internal", message };
}

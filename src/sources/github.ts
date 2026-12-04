import type { Upstream, UpstreamVersion } from "../classify/types";
import { HttpError, InvalidResponseError, MAX_JSON_BYTES, readJsonCapped, request, type HttpClient } from "./http";

export const GITHUB_GRAPHQL = "https://api.github.com/graphql";

/**
 * The REST tags API has no dates, so tags come from GraphQL: one query per
 * repo, about 1 point of the 5,000/hour a token gets. Only the 100 most
 * recent tags by commit date; older ones only matter for old gaps, which the
 * classifier doesn't count anyway.
 */
export const TAGS_QUERY = `query Tags($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    refs(refPrefix: "refs/tags/", first: 100, orderBy: {field: TAG_COMMIT_DATE, direction: DESC}) {
      nodes {
        name
        target {
          ... on Commit { committedDate }
          ... on Tag { tagger { date } target { ... on Commit { committedDate } } }
        }
      }
    }
  }
}`;

export class UnsupportedSourceError extends Error {
  constructor(readonly target: string) {
    super(`git target is not a GitHub repository: ${target}`);
    this.name = "UnsupportedSourceError";
  }
}

export interface GitHubRepo {
  owner: string;
  name: string;
}

/**
 * Accepts the forms used in cdnjs/packages: git://github.com/o/r.git,
 * https://github.com/o/r, git+https://..., git@github.com:o/r.git.
 */
export function parseGitHubRepo(target: string): GitHubRepo | null {
  const m =
    /^(?:git\+)?(?:https?|git|ssh):\/\/(?:git@)?(?:www\.)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(target) ??
    /^git@github\.com:([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i.exec(target);
  return m?.[1] !== undefined && m[2] !== undefined ? { owner: m[1], name: m[2] } : null;
}

export async function fetchGitTags(
  client: HttpClient,
  token: string,
  target: string,
  maxBytes = MAX_JSON_BYTES,
): Promise<Upstream> {
  const repo = parseGitHubRepo(target);
  if (repo === null) throw new UnsupportedSourceError(target);

  const response = await request(client, GITHUB_GRAPHQL, {
    method: "POST",
    headers: { authorization: `bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ query: TAGS_QUERY, variables: repo }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(GITHUB_GRAPHQL, response.status, 1);
  }
  return toUpstream(await readJsonCapped(response, maxBytes, GITHUB_GRAPHQL), `${GITHUB_GRAPHQL} (${repo.owner}/${repo.name})`);
}

export function toUpstream(body: unknown, label: string): Upstream {
  if (!isRecord(body)) throw new InvalidResponseError(label, "not a JSON object");

  const errors = Array.isArray(body.errors) ? body.errors.filter(isRecord) : [];
  if (errors.some((e) => e.type === "NOT_FOUND")) return { found: false };
  if (errors.length > 0) {
    const message = errors.map((e) => (typeof e.message === "string" ? e.message : "unknown error")).join("; ");
    throw new InvalidResponseError(label, `GraphQL error: ${message}`);
  }

  const data = isRecord(body.data) ? body.data : null;
  if (data === null) throw new InvalidResponseError(label, "no data");
  if (data.repository === null) return { found: false };
  const refs = isRecord(data.repository) && isRecord(data.repository.refs) ? data.repository.refs : null;
  if (refs === null || !Array.isArray(refs.nodes)) throw new InvalidResponseError(label, "no refs.nodes");

  const byVersion = new Map<string, UpstreamVersion>();
  for (const node of refs.nodes) {
    if (!isRecord(node) || typeof node.name !== "string") continue;
    const version = node.name.replace(/^v(?=\d)/, "");
    const publishedAt = tagDate(node.target);
    // "v1.2.0" and "1.2.0" can both exist; keep the first (most recent commit).
    if (!byVersion.has(version)) {
      byVersion.set(version, { version, ...(publishedAt === undefined ? {} : { publishedAt }) });
    }
  }
  return { found: true, versions: [...byVersion.values()] };
}

/** Tagger date for annotated tags, else the commit date. */
function tagDate(target: unknown): number | undefined {
  if (!isRecord(target)) return undefined;
  const tagger = isRecord(target.tagger) ? target.tagger.date : undefined;
  const inner = isRecord(target.target) ? target.target.committedDate : undefined;
  for (const value of [tagger, target.committedDate, inner]) {
    if (typeof value === "string") {
      const ms = Date.parse(value);
      if (!Number.isNaN(ms)) return ms;
    }
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface FileList {
  paths: string[];
  /** GitHub cuts very large trees short; a missing match then proves nothing. */
  truncated: boolean;
}

/**
 * Every file path in a tagged release, from the REST trees API (one request,
 * or two when the tag has a "v" prefix that was dropped from the version).
 * Null when neither tag exists.
 */
export async function fetchGitFiles(
  client: HttpClient,
  token: string,
  target: string,
  version: string,
  maxBytes = MAX_JSON_BYTES,
): Promise<FileList | null> {
  const repo = parseGitHubRepo(target);
  if (repo === null) throw new UnsupportedSourceError(target);

  for (const tag of [`v${version}`, version]) {
    const url = `https://api.github.com/repos/${repo.owner}/${repo.name}/git/trees/${encodeURIComponent(tag)}?recursive=1`;
    const response = await request(client, url, {
      accept: "application/vnd.github+json",
      headers: { authorization: `bearer ${token}` },
    });
    if (response.status === 404 || response.status === 422) {
      await response.body?.cancel();
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new HttpError(url, response.status, 1);
    }
    const body = await readJsonCapped(response, maxBytes, url);
    if (!isRecord(body) || !Array.isArray(body.tree)) throw new InvalidResponseError(url, "no tree");
    const paths = body.tree
      .filter((e): e is Record<string, unknown> => isRecord(e) && e.type === "blob" && typeof e.path === "string")
      .map((e) => String(e.path));
    return { paths, truncated: body.truncated === true };
  }
  return null;
}

import type { Upstream, UpstreamVersion } from "../classify/types";
import { readTar } from "../packages/tar";
import { BodyTooLargeError, HttpError, InvalidResponseError, readCapped, readJsonCapped, request, type HttpClient } from "./http";

export const NPM_REGISTRY = "https://registry.npmjs.org";

/**
 * Largest npm document read into memory. Nearly all are well under 1 MB; the
 * largest seen, handsontable, is 69 MB and doesn't fit in a 128 MB isolate.
 */
export const MAX_NPM_BYTES = 8 * 1024 * 1024;

export type NpmResult =
  | { status: "not_modified" }
  | {
      status: "ok";
      etag: string | null;
      upstream: Upstream;
      /** True when the full document was too large and the abbreviated one (no publish times) was used. */
      abbreviated?: boolean;
    };

/**
 * Versions, publish times and deprecations of an npm package. Needs the full
 * document: the abbreviated one has no `time`. With the ETag from the last
 * fetch, an unchanged package is a 304 with no body. A full document over
 * `maxBytes` falls back to the abbreviated one.
 */
export async function fetchNpmPackage(
  client: HttpClient,
  name: string,
  etag?: string,
  maxBytes = MAX_NPM_BYTES,
): Promise<NpmResult> {
  const url = `${NPM_REGISTRY}/${encodePackageName(name)}`;
  const response = await request(client, url, {
    accept: "application/json",
    ...(etag === undefined ? {} : { etag }),
  });

  if (response.status === 304) {
    await response.body?.cancel();
    return { status: "not_modified" };
  }
  if (response.status === 404) {
    await response.body?.cancel();
    return { status: "ok", etag: null, upstream: { found: false } };
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(url, response.status, 1);
  }

  try {
    const upstream = toUpstream(await readJsonCapped(response, maxBytes, url), url);
    return { status: "ok", etag: response.headers.get("etag"), upstream, abbreviated: false };
  } catch (error) {
    if (!(error instanceof BodyTooLargeError)) throw error;
  }

  // The full document is too large: the abbreviated one has the versions and
  // deprecations, not the times. Its ETag isn't kept, so tomorrow tries the
  // full document again.
  const short = await request(client, url, { accept: "application/vnd.npm.install-v1+json" });
  if (!short.ok) {
    await short.body?.cancel();
    throw new HttpError(url, short.status, 1);
  }
  const upstream = toUpstream(await readJsonCapped(short, maxBytes, url), url);
  return { status: "ok", etag: null, upstream, abbreviated: true };
}

/** "@scope/name" -> "@scope%2Fname", the form the registry expects. */
export function encodePackageName(name: string): string {
  return name.startsWith("@") ? `@${encodeURIComponent(name.slice(1))}` : encodeURIComponent(name);
}

/**
 * Keeps only what the classifier reads. A package counts as deprecated when
 * its `latest` version is: npm has no package-level field for it.
 */
export function toUpstream(body: unknown, url: string): Upstream {
  if (!isRecord(body)) throw new InvalidResponseError(url, "not a JSON object");
  const versions = isRecord(body.versions) ? body.versions : {};
  const time = isRecord(body.time) ? body.time : {};
  const distTags = isRecord(body["dist-tags"]) ? body["dist-tags"] : {};

  // A fully unpublished package keeps a `time.unpublished` entry and no versions.
  if (Object.keys(versions).length === 0) {
    const unpublished = isRecord(time.unpublished) ? time.unpublished.time : undefined;
    const at = typeof unpublished === "string" ? Date.parse(unpublished) : NaN;
    return Number.isNaN(at) ? { found: false } : { found: false, unpublishedAt: at };
  }

  const list: UpstreamVersion[] = Object.entries(versions).map(([version, meta]) => {
    const published = typeof time[version] === "string" ? Date.parse(time[version]) : NaN;
    const deprecated = isRecord(meta) && typeof meta.deprecated === "string" && meta.deprecated !== "" ? meta.deprecated : undefined;
    return {
      version,
      ...(Number.isNaN(published) ? {} : { publishedAt: published }),
      ...(deprecated === undefined ? {} : { deprecated }),
    };
  });

  const latest = typeof distTags.latest === "string" ? distTags.latest : undefined;
  const latestDeprecated = list.find((v) => v.version === latest)?.deprecated;
  return {
    found: true,
    versions: list,
    ...(latest === undefined ? {} : { latest }),
    ...(latestDeprecated === undefined ? {} : { deprecated: latestDeprecated }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Largest package tarball read, once decompressed. */
export const MAX_TARBALL_BYTES = 32 * 1024 * 1024;

/**
 * Every file path in one published version, read from its tarball, relative
 * to the package root (the tarball's top folder, usually "package/", is
 * dropped). Null when the tarball doesn't exist.
 */
export async function fetchNpmFiles(
  client: HttpClient,
  name: string,
  version: string,
  maxBytes = MAX_TARBALL_BYTES,
): Promise<{ paths: string[]; truncated: false } | null> {
  const base = name.startsWith("@") ? name.slice(name.indexOf("/") + 1) : name;
  const url = `${NPM_REGISTRY}/${name}/-/${base}-${version}.tgz`;
  const response = await request(client, url);
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok || response.body === null) {
    await response.body?.cancel();
    throw new HttpError(url, response.status, 1);
  }
  const body = response.body as ReadableStream<Uint8Array>;
  const tar = await readCapped(body.pipeThrough(new DecompressionStream("gzip")), maxBytes, url);
  const paths: string[] = [];
  for (const entry of readTar(tar)) {
    if (entry.type !== "file") continue;
    const slash = entry.path.indexOf("/");
    if (slash > 0) paths.push(entry.path.slice(slash + 1));
  }
  return { paths, truncated: false };
}

/**
 * npm's latest tag for a package, from the small abbreviated document, or
 * null if the package doesn't exist (or has no versions left).
 */
export async function fetchNpmLatest(client: HttpClient, name: string): Promise<string | null> {
  const url = `${NPM_REGISTRY}/${encodePackageName(name)}`;
  const response = await request(client, url, { accept: "application/vnd.npm.install-v1+json" });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(url, response.status, 1);
  }
  const body = await readJsonCapped(response, MAX_NPM_BYTES, url);
  const tags = isRecord(body) && isRecord(body["dist-tags"]) ? body["dist-tags"] : {};
  return typeof tags.latest === "string" ? tags.latest : null;
}

/** Likely new names for an unscoped package that disappeared: "a-b" -> "@a/b". */
export function successorCandidates(name: string): string[] {
  if (name.startsWith("@")) return [];
  const dash = name.indexOf("-");
  return dash > 0 && dash < name.length - 1 ? [`@${name.slice(0, dash)}/${name.slice(dash + 1)}`] : [];
}

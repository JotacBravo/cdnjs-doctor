import type { Upstream, UpstreamVersion } from "../classify/types";
import { HttpError, InvalidResponseError, readJson, request, type HttpClient } from "./http";

export const NPM_REGISTRY = "https://registry.npmjs.org";

export type NpmResult =
  | { status: "not_modified" }
  | { status: "ok"; etag: string | null; upstream: Upstream };

/**
 * Versions, publish times and deprecations of an npm package. Needs the full
 * packument: the abbreviated one has no `time`. With the ETag from the last
 * fetch, an unchanged package is a 304 with no body.
 */
export async function fetchNpmPackage(client: HttpClient, name: string, etag?: string): Promise<NpmResult> {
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

  const upstream = toUpstream(await readJson(response), url);
  return { status: "ok", etag: response.headers.get("etag"), upstream };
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
  if (Object.keys(versions).length === 0) return { found: false };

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

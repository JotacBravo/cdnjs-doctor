import type { CdnjsLibrary } from "../classify/types";
import { HttpError, InvalidResponseError, MAX_JSON_BYTES, readJsonCapped, request, type HttpClient } from "./http";

export const CDNJS_API = "https://api.cdnjs.com";

/**
 * Versions cdnjs serves for one library, or null if cdnjs doesn't know it
 * (a config can exist before its first version is published). The API has
 * no ETag; responses are a few KB and cached by Cloudflare for 6 h.
 */
export async function fetchCdnjsLibrary(
  client: HttpClient,
  name: string,
  maxBytes = MAX_JSON_BYTES,
): Promise<CdnjsLibrary | null> {
  const url = `${CDNJS_API}/libraries/${encodeURIComponent(name)}?fields=name,version,versions`;
  const response = await request(client, url, { accept: "application/json" });

  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(url, response.status, 1);
  }

  const body = await readJsonCapped(response, maxBytes, url);
  if (typeof body !== "object" || body === null) throw new InvalidResponseError(url, "not a JSON object");
  const { version, versions } = body as Record<string, unknown>;
  if (!Array.isArray(versions) || !versions.every((v) => typeof v === "string")) {
    throw new InvalidResponseError(url, "versions is not a list of strings");
  }
  return { latest: typeof version === "string" ? version : null, versions };
}

/**
 * Files cdnjs has for one version, or null if the version isn't there. An
 * empty list means cdnjs created the version but its fileMap matched nothing.
 */
export async function fetchCdnjsVersionFiles(
  client: HttpClient,
  name: string,
  version: string,
  maxBytes = MAX_JSON_BYTES,
): Promise<string[] | null> {
  const url = `${CDNJS_API}/libraries/${encodeURIComponent(name)}/${encodeURIComponent(version)}?fields=files`;
  const response = await request(client, url, { accept: "application/json" });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(url, response.status, 1);
  }
  const body = await readJsonCapped(response, maxBytes, url);
  const files = typeof body === "object" && body !== null ? (body as Record<string, unknown>).files : undefined;
  if (!Array.isArray(files) || !files.every((f) => typeof f === "string")) {
    throw new InvalidResponseError(url, "files is not a list of strings");
  }
  return files;
}

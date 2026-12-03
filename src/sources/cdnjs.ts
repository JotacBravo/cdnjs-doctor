import type { CdnjsLibrary } from "../classify/types";
import { HttpError, InvalidResponseError, readJson, request, type HttpClient } from "./http";

export const CDNJS_API = "https://api.cdnjs.com";

/**
 * Versions cdnjs serves for one library, or null if cdnjs doesn't know it
 * (a config can exist before its first version is published). The API has
 * no ETag; responses are a few KB and cached by Cloudflare for 6 h.
 */
export async function fetchCdnjsLibrary(client: HttpClient, name: string): Promise<CdnjsLibrary | null> {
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

  const body = await readJson(response);
  if (typeof body !== "object" || body === null) throw new InvalidResponseError(url, "not a JSON object");
  const { version, versions } = body as Record<string, unknown>;
  if (!Array.isArray(versions) || !versions.every((v) => typeof v === "string")) {
    throw new InvalidResponseError(url, "versions is not a list of strings");
  }
  return { latest: typeof version === "string" ? version : null, versions };
}

import { BodyTooLargeError, HttpError, readCapped, request, type HttpClient } from "./http";

export const PACKAGES_TARBALL_URL = "https://codeload.github.com/cdnjs/packages/tar.gz/refs/heads/master";

/**
 * Decompressed size we refuse to go past. The tarball was 9.7 MB in December
 * 2026; Workers have 128 MB of memory per isolate.
 */
export const MAX_TARBALL_BYTES = 64 * 1024 * 1024;

export type TarballResult =
  | { status: "not_modified" }
  | { status: "ok"; etag: string | null; tar: Uint8Array };

export class TarballTooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`packages tarball is larger than ${String(limit)} bytes once decompressed`);
    this.name = "TarballTooLargeError";
  }
}

/**
 * Downloads the cdnjs/packages tarball and gunzips it. With the ETag from the
 * last download, an unchanged repo costs one request and no body.
 */
export async function fetchPackagesTarball(
  client: HttpClient,
  etag?: string,
  maxBytes = MAX_TARBALL_BYTES,
): Promise<TarballResult> {
  const response = await request(client, PACKAGES_TARBALL_URL, {
    ...(etag === undefined ? {} : { etag }),
  });

  if (response.status === 304) {
    await response.body?.cancel();
    return { status: "not_modified" };
  }
  if (!response.ok || response.body === null) {
    await response.body?.cancel();
    throw new HttpError(PACKAGES_TARBALL_URL, response.status, 1);
  }

  try {
    const tar = await readCapped(response.body.pipeThrough(new DecompressionStream("gzip")), maxBytes, PACKAGES_TARBALL_URL);
    return { status: "ok", etag: response.headers.get("etag"), tar };
  } catch (error) {
    if (error instanceof BodyTooLargeError) throw new TarballTooLargeError(maxBytes);
    throw error;
  }
}

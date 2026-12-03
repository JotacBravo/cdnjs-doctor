import { getWithRetry, HttpError, type HttpClient } from "./http";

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
  const response = await getWithRetry(client, PACKAGES_TARBALL_URL, {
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

  const tar = await readCapped(response.body.pipeThrough(new DecompressionStream("gzip")), maxBytes);
  return { status: "ok", etag: response.headers.get("etag"), tar };
}

async function readCapped(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new TarballTooLargeError(maxBytes);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

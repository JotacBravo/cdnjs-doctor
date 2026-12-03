import type { Diagnosis, Upstream } from "../classify/types";
import type { HttpClient } from "../sources/http";

export type Source = "cdnjs" | "npm" | "github";

export type ErrorClass =
  | "http_4xx"
  | "http_5xx"
  | "rate_limited"
  | "timeout"
  | "network"
  | "invalid_response"
  | "too_large"
  | "crashed"
  | "unsupported_source"
  | "no_token"
  | "internal";

export interface CheckError {
  source: Source;
  errorClass: ErrorClass;
  message: string;
}

/** Last npm answer for a package, so a 304 can reuse it. */
export interface CachedUpstream {
  etag: string;
  upstream: Upstream;
}

export interface UpstreamCache {
  /** Keyed by `npm:<package>`: several cdnjs libraries can share one package. */
  get(key: string): CachedUpstream | undefined;
}

export interface RunDeps {
  http: HttpClient;
  /** Epoch ms used as the classifier's "now" for the whole batch. */
  now: number;
  githubToken: string | undefined;
  cache: UpstreamCache;
  /** Cap on an npm document; see MAX_NPM_BYTES. */
  maxNpmBytes?: number;
}

export type CheckResult =
  | {
      name: string;
      status: "ok";
      diagnosis: Diagnosis;
      cdnjsLatest: string | null;
      upstreamLatest: string | null;
      /** New cache entry to store, when npm sent a fresh body with an ETag. */
      cacheUpdate?: { key: string; value: CachedUpstream };
    }
  | { name: string; status: "error"; error: CheckError }
  /** Not checked: the batch ran out of subrequests. Goes back in the queue. */
  | { name: string; status: "deferred" };

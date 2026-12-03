// Every outbound request goes through request(): it sends a User-Agent,
// times out, retries 429/5xx with backoff, and counts attempts against a
// budget so a run can't make more subrequests than it was given (SPEC §10).

export const USER_AGENT = "cdnjs-doctor (+https://github.com/JotacBravo/cdnjs-doctor)";

export interface HttpClient {
  fetch: typeof fetch;
  budget: SubrequestBudget;
  userAgent?: string;
  timeoutMs?: number;
  /** Retries after the first attempt. */
  retries?: number;
  baseDelayMs?: number;
  /** Longest wait between attempts. A Retry-After above this ends the request. */
  maxDelayMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RequestOptions {
  method?: "GET" | "POST";
  body?: string;
  headers?: Record<string, string>;
  etag?: string;
  accept?: string;
}

export class HttpError extends Error {
  constructor(
    readonly url: string,
    /** Last HTTP status, or null for a network error or timeout. */
    readonly status: number | null,
    readonly attempts: number,
    options?: ErrorOptions,
  ) {
    super(`${url} failed after ${String(attempts)} attempt(s)${status === null ? "" : `, last status ${String(status)}`}`, options);
    this.name = "HttpError";
  }
}

/** A response that arrived fine but doesn't have the expected shape. */
export class InvalidResponseError extends Error {
  constructor(readonly url: string, reason: string) {
    super(`${url}: ${reason}`);
    this.name = "InvalidResponseError";
  }
}

export class BudgetExceededError extends Error {
  constructor(readonly limit: number) {
    super(`subrequest budget of ${String(limit)} used up`);
    this.name = "BudgetExceededError";
  }
}

/** A hard cap on subrequests. Each attempt, retries included, takes one. */
export class SubrequestBudget {
  private used = 0;

  constructor(readonly limit: number) {}

  take(): void {
    if (this.used >= this.limit) throw new BudgetExceededError(this.limit);
    this.used++;
  }

  get remaining(): number {
    return this.limit - this.used;
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Returns the response for any status except the retryable ones: 429, 5xx,
 * and 403 with a Retry-After (GitHub's secondary rate limit). 304, 404 and
 * other 4xx are for the caller to handle.
 */
export async function request(client: HttpClient, url: string, options: RequestOptions = {}): Promise<Response> {
  const retries = client.retries ?? 3;
  const timeoutMs = client.timeoutMs ?? 15_000;
  const baseDelayMs = client.baseDelayMs ?? 500;
  const maxDelayMs = client.maxDelayMs ?? 30_000;
  const sleep = client.sleep ?? defaultSleep;

  const headers = new Headers(options.headers);
  headers.set("user-agent", client.userAgent ?? USER_AGENT);
  if (options.accept !== undefined) headers.set("accept", options.accept);
  if (options.etag !== undefined) headers.set("if-none-match", options.etag);

  let lastStatus: number | null = null;
  let lastError: unknown;

  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    client.budget.take();

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    let response: Response | undefined;
    try {
      response = await client.fetch(url, {
        method: options.method ?? "GET",
        headers,
        ...(options.body === undefined ? {} : { body: options.body }),
        signal: controller.signal,
      });
    } catch (error) {
      lastError = error;
      lastStatus = null;
    } finally {
      clearTimeout(timer);
    }

    let delay = baseDelayMs * 2 ** (attempt - 1);
    if (response !== undefined) {
      const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
      const retryable =
        response.status === 429 || response.status >= 500 || (response.status === 403 && retryAfter !== null);
      if (!retryable) return response;

      lastStatus = response.status;
      await response.body?.cancel();
      if (retryAfter !== null) {
        if (retryAfter > maxDelayMs) throw new HttpError(url, lastStatus, attempt);
        delay = retryAfter;
      }
    }

    if (attempt <= retries) await sleep(Math.min(delay, maxDelayMs));
  }

  throw new HttpError(url, lastStatus, retries + 1, { cause: lastError });
}

/** Only the delay-seconds form; an HTTP date would need the clock. */
function parseRetryAfter(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value.trim())) return null;
  return Number(value.trim()) * 1000;
}

/** Reads a JSON body. Typed as unknown: every caller validates the shape. */
export function readJson(response: Response): Promise<unknown> {
  return response.json<unknown>();
}

import { SubrequestBudget } from "../../src/sources/http";
import type { RunDeps, UpstreamCache, CachedUpstream } from "../../src/run/types";
import { toResponse, type Recorded } from "./recorded";

export type Handler = (request: { url: string; init: RequestInit | undefined }) => Recorded | Response | Promise<Response>;

/**
 * A fetch that answers by URL prefix, counts calls, and tracks how many
 * requests were in flight at once.
 */
export function router(routes: Record<string, Handler | Recorded>, delayMs = 0) {
  const calls: string[] = [];
  const stats = { inFlight: 0, maxInFlight: 0 };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input.toString();
    calls.push(url);
    stats.inFlight++;
    stats.maxInFlight = Math.max(stats.maxInFlight, stats.inFlight);
    try {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      const key = Object.keys(routes)
        .filter((prefix) => url.startsWith(prefix))
        .sort((a, b) => b.length - a.length)[0];
      const route = key === undefined ? undefined : routes[key];
      if (route === undefined) return new Response("no route", { status: 599 });
      const answer = typeof route === "function" ? await route({ url, init }) : route;
      return answer instanceof Response ? answer : toResponse(answer);
    } finally {
      stats.inFlight--;
    }
  };
  return { fetch, calls, stats };
}

export function memoryCache(entries: Record<string, CachedUpstream> = {}): UpstreamCache {
  return { get: (key) => entries[key] };
}

export function deps(fetch: typeof globalThis.fetch, overrides: Partial<RunDeps> & { budget?: number } = {}): RunDeps {
  const { budget, ...rest } = overrides;
  return {
    http: { fetch, budget: new SubrequestBudget(budget ?? 100), sleep: () => Promise.resolve(), timeoutMs: 1000 },
    now: Date.parse("2026-12-03T18:00:00Z"),
    githubToken: "TOKEN",
    cache: memoryCache(),
    ...rest,
  };
}

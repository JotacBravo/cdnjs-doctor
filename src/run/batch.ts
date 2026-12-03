import type { LibraryConfig } from "../packages/parse";
import { checkLibrary } from "./check";
import type { CheckResult, RunDeps, Source } from "./types";

/** Workers allow 6 simultaneous outgoing connections per invocation. */
export const MAX_CONNECTIONS = 6;

export interface BatchMetrics {
  checked: number;
  lagging: number;
  deferred: number;
  errorsBySource: Record<Source, number>;
  subrequests: number;
}

export interface BatchOutcome {
  results: CheckResult[];
  metrics: BatchMetrics;
}

/**
 * Checks a batch of libraries, at most MAX_CONNECTIONS requests in flight.
 * Libraries left over when the budget runs out come back as "deferred".
 */
export async function runBatch(libraries: LibraryConfig[], deps: RunDeps): Promise<BatchOutcome> {
  const startBudget = deps.http.budget.remaining;
  const limited: RunDeps = { ...deps, http: { ...deps.http, fetch: limitConcurrency(deps.http.fetch, MAX_CONNECTIONS) } };

  const results: CheckResult[] = new Array<CheckResult>(libraries.length);
  let next = 0;
  const worker = async () => {
    while (next < libraries.length) {
      const index = next++;
      const library = libraries[index];
      if (library !== undefined) results[index] = await checkLibrary(library, limited);
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_CONNECTIONS, libraries.length) }, worker));

  const metrics: BatchMetrics = {
    checked: 0,
    lagging: 0,
    deferred: 0,
    errorsBySource: { cdnjs: 0, npm: 0, github: 0 },
    subrequests: startBudget - deps.http.budget.remaining,
  };
  for (const r of results) {
    if (r.status === "deferred") metrics.deferred++;
    else metrics.checked++;
    if (r.status === "error") metrics.errorsBySource[r.error.source]++;
    if (r.status === "ok" && r.diagnosis.category !== "UP_TO_DATE") metrics.lagging++;
  }
  return { results, metrics };
}

/** Wraps fetch so that no more than `limit` calls are in flight at once. */
export function limitConcurrency(fetcher: typeof fetch, limit: number): typeof fetch {
  let active = 0;
  const waiting: (() => void)[] = [];
  const acquire = async () => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active++;
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };
  return async (input, init) => {
    await acquire();
    try {
      return await fetcher(input, init);
    } finally {
      release();
    }
  };
}

import { describe, expect, it } from "vitest";
import type { LibraryConfig } from "../../src/packages/parse";
import { limitConcurrency, MAX_CONNECTIONS, runBatch } from "../../src/run/batch";
import { deps, router } from "../helpers/router";

const CDNJS = "https://api.cdnjs.com/libraries/";
const NPM = "https://registry.npmjs.org/";

function npmLibrary(name: string): LibraryConfig {
  return { name, path: `packages/${name[0] ?? "x"}/${name}.json`, autoupdate: { source: "npm", target: name, fileMap: [] } };
}

/** cdnjs has 1.0.0; npm has 1.0.0, plus 1.1.0 for names starting with "lag". */
const routes = {
  [CDNJS]: () => ({ status: 200, body: { version: "1.0.0", versions: ["1.0.0"] } }),
  [NPM]: ({ url }: { url: string }) => {
    const name = url.slice(NPM.length);
    if (name.startsWith("broken")) return { status: 400, body: { error: "bad" } };
    const lag = name.startsWith("lag");
    return {
      status: 200,
      body: {
        "dist-tags": { latest: lag ? "1.1.0" : "1.0.0" },
        versions: { "1.0.0": {}, ...(lag ? { "1.1.0": {} } : {}) },
        time: { "1.0.0": "2026-01-01T00:00:00Z", "1.1.0": "2026-06-01T00:00:00Z" },
      },
    };
  },
};

describe("runBatch", () => {
  it("keeps results in input order and counts them", async () => {
    const { fetch } = router(routes);
    const libraries = ["ok-a", "lag-b", "broken-c", "ok-d"].map(npmLibrary);
    const { results, metrics } = await runBatch(libraries, deps(fetch));

    expect(results.map((r) => [r.name, r.status])).toEqual([
      ["ok-a", "ok"],
      ["lag-b", "ok"],
      ["broken-c", "error"],
      ["ok-d", "ok"],
    ]);
    expect(metrics).toEqual({
      checked: 4,
      lagging: 1,
      deferred: 0,
      errorsBySource: { cdnjs: 0, npm: 1, github: 0 },
      // 2 per library, plus lag-b's lookup of its missing 1.1.0 tarball.
      subrequests: 9,
    });
  });

  it(`never has more than ${String(MAX_CONNECTIONS)} requests in flight`, async () => {
    const { fetch, stats, calls } = router(routes, 5);
    const libraries = Array.from({ length: 20 }, (_, i) => npmLibrary(`ok-${String(i)}`));
    await runBatch(libraries, deps(fetch));

    expect(calls).toHaveLength(40);
    expect(stats.maxInFlight).toBe(MAX_CONNECTIONS);
  });

  it("defers what the budget can't cover and never goes over it", async () => {
    const { fetch, calls } = router(routes);
    const libraries = Array.from({ length: 10 }, (_, i) => npmLibrary(`ok-${String(i)}`));
    const { results, metrics } = await runBatch(libraries, deps(fetch, { budget: 9 }));

    expect(calls.length).toBeLessThanOrEqual(9);
    expect(metrics.subrequests).toBe(calls.length);
    expect(metrics.checked + metrics.deferred).toBe(10);
    expect(metrics.deferred).toBeGreaterThanOrEqual(6);
    expect(results.filter((r) => r.status === "deferred").map((r) => r.name)).toHaveLength(metrics.deferred);
  });

  it("handles an empty batch", async () => {
    const { fetch } = router(routes);
    expect((await runBatch([], deps(fetch))).metrics.checked).toBe(0);
  });
});

describe("limitConcurrency", () => {
  it("queues calls beyond the limit and releases slots on failure", async () => {
    let active = 0;
    let peak = 0;
    const slow = (async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      throw new Error("boom");
    }) as typeof fetch;

    const limited = limitConcurrency(slow, 2);
    const outcomes = await Promise.allSettled(Array.from({ length: 7 }, () => limited("https://x")));

    expect(outcomes.every((o) => o.status === "rejected")).toBe(true);
    expect(peak).toBe(2);
  });
});

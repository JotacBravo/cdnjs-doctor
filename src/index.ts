import { renderReport } from "./report/html";

export { RunCoordinator } from "./coordinator/coordinator";

/** There is one coordinator for the whole service. */
export const COORDINATOR_NAME = "main";

const CATEGORIES = new Set([
  "UP_TO_DATE",
  "QUEUE_LAG",
  "NON_SEMVER_UPSTREAM",
  "PRERELEASE_BLOCKING",
  "MISTAGGED_VERSION",
  "IGNORED_BY_CONFIG",
  "SOURCE_BROKEN",
  "SKIPPED_OLDER_RELEASE",
  "FILEMAP_NO_MATCH",
  "AHEAD_OF_UPSTREAM_LATEST",
  "UNKNOWN",
  "ERROR",
]);
const MAX_LIMIT = 500;
const REPORT_ROWS = 200;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      // Results change once a day; let browsers and caches reuse them.
      "cache-control": "public, max-age=300",
    },
  });
}

/** Public routes only read stored results; none starts work (SPEC §10). */
async function route(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
  const url = new URL(request.url);
  const path = url.pathname;

  if (path === "/api/health") return json({ name: "cdnjs-doctor", status: "ok" });

  const coordinator = env.COORDINATOR.getByName(COORDINATOR_NAME);

  if (path === "/") {
    return new Response(renderReport(await coordinator.report(REPORT_ROWS)), {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=300",
        // No scripts, no external resources: a second line of defence behind escaping.
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
      },
    });
  }

  if (path === "/api/runs/latest") {
    const run = await coordinator.latestRun();
    return run === null ? json({ error: "no_runs_yet" }, 404) : json(run);
  }

  if (path === "/api/libraries") {
    // SPEC §5 names the filter `status`; `category` is the same thing.
    const category = url.searchParams.get("category") ?? url.searchParams.get("status");
    if (category !== null && !CATEGORIES.has(category)) return json({ error: "unknown_category" }, 400);
    const limit = clamp(url.searchParams.get("limit"), 50, 1, MAX_LIMIT);
    const offset = clamp(url.searchParams.get("offset"), 0, 0, Number.MAX_SAFE_INTEGER);
    const page = await coordinator.results(category, limit, offset);
    if (page.run === null) return json({ error: "no_runs_yet" }, 404);
    return json({ date: page.run.date, partial: page.partial, total: page.total, limit, offset, items: page.items });
  }

  const one = /^\/api\/libraries\/(.+)$/.exec(path);
  if (one?.[1] !== undefined) {
    let name: string;
    try {
      name = decodeURIComponent(one[1]);
    } catch {
      return json({ error: "bad_name" }, 400);
    }
    const { run, item } = await coordinator.result(name);
    if (run === null) return json({ error: "no_runs_yet" }, 404);
    if (item === null) return json({ error: "not_found", date: run.date }, 404);
    return json({ date: run.date, partial: run.status !== "done", ...item });
  }

  return json({ error: "not_found" }, 404);
}

function clamp(value: string | null, fallback: number, min: number, max: number): number {
  if (value === null || !/^\d+$/.test(value)) return fallback;
  return Math.min(max, Math.max(min, Number(value)));
}

export default {
  fetch(request, env) {
    return route(request, env);
  },

  async scheduled(controller, env) {
    // The run is named after the day the cron was due, not when it ran.
    const date = new Date(controller.scheduledTime).toISOString().slice(0, 10);
    const outcome = await env.COORDINATOR.getByName(COORDINATOR_NAME).startRun(date);
    if (!outcome.started) console.log(JSON.stringify({ event: "run_not_started", date, reason: outcome.reason }));
  },
} satisfies ExportedHandler<Env>;

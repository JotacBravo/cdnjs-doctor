import { createScheduledController, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, type Limits, type RunCoordinator } from "../../src/coordinator/coordinator";
import worker, { COORDINATOR_NAME } from "../../src/index";
import { realPackagesTar } from "../helpers/packages";
import { router, type Handler } from "../helpers/router";
import { gzip } from "../helpers/tar";

const TARBALL = "https://codeload.github.com/";
const CDNJS = "https://api.cdnjs.com/libraries/";
const NPM = "https://registry.npmjs.org/";
const GRAPHQL = "https://api.github.com/graphql";

// Far in the future so the platform never fires an alarm on its own during a
// test: every alarm runs through runDurableObjectAlarm.
const NOW = Date.parse("2099-01-01T00:00:00Z");

const TARBALL_ETAG = '"tarball-v1"';

/**
 * cdnjs has 1.0.0 of everything. npm and GitHub (tag v1.0.0) agree, except
 * mermaid, whose npm latest is 2.0.0: the one lagging library.
 */
function defaultRoutes(): Record<string, Handler> {
  return {
    [TARBALL]: async ({ init }) => {
      if (new Headers(init?.headers).get("if-none-match") === TARBALL_ETAG) return new Response(null, { status: 304 });
      return new Response(await gzip(realPackagesTar()), { headers: { etag: TARBALL_ETAG } });
    },
    [CDNJS]: () => ({ status: 200, body: { version: "1.0.0", versions: ["1.0.0"] } }),
    [NPM]: ({ url, init }) => {
      if (new Headers(init?.headers).get("if-none-match") === '"npm-v1"') return new Response(null, { status: 304 });
      const lag = url.endsWith("/mermaid");
      return {
        status: 200,
        headers: { etag: '"npm-v1"' },
        body: {
          "dist-tags": { latest: lag ? "2.0.0" : "1.0.0" },
          versions: { "1.0.0": {}, ...(lag ? { "2.0.0": {} } : {}) },
          time: { "1.0.0": "2026-01-01T00:00:00Z", "2.0.0": "2026-06-01T00:00:00Z" },
        },
      };
    },
    [GRAPHQL]: () => ({
      status: 200,
      body: { data: { repository: { refs: { nodes: [{ name: "v1.0.0", target: { committedDate: "2026-01-01T00:00:00Z" } }] } } } },
    }),
  };
}

async function setup(name: string, options: { routes?: Record<string, Handler>; limits?: Partial<Limits>; token?: string } = {}) {
  const stub = env.COORDINATOR.getByName(name);
  const fake = router(options.routes ?? defaultRoutes());
  await runInDurableObject(stub, (instance: RunCoordinator) => {
    instance.fetcher = fake.fetch;
    instance.clock = () => NOW;
    instance.sleep = () => Promise.resolve();
    instance.githubToken = () => options.token ?? "TOKEN";
    instance.limits = { ...DEFAULT_LIMITS, ...options.limits };
  });
  return { stub, fake };
}

/** Runs alarms until none is left. Returns how many ran. */
async function drain(stub: DurableObjectStub<RunCoordinator>, max = 50): Promise<number> {
  let ran = 0;
  while (ran < max && (await runDurableObjectAlarm(stub))) ran++;
  return ran;
}

function query<T>(stub: DurableObjectStub<RunCoordinator>, sql: string, ...bindings: SqlStorageValue[]): Promise<T[]> {
  return runInDurableObject(stub, (_: RunCoordinator, state) => state.storage.sql.exec(sql, ...bindings).toArray() as T[]);
}

describe("RunCoordinator", () => {
  it("runs a whole day: loads the tarball, checks every library in batches, then stops", async () => {
    const { stub, fake } = await setup("full-run", { limits: { batchSize: 3 } });

    expect(await stub.startRun("2026-12-04")).toEqual({ started: true });
    const alarms = await drain(stub);

    // 1 load + 3 batches (7 libraries, 3 per batch) + 1 that finds nothing left.
    expect(alarms).toBe(5);
    const run = await stub.latestRun();
    expect(run).toMatchObject({
      date: "2026-12-04",
      status: "done",
      total: 7,
      checked: 7,
      lagging: 1,
      alarms: 5,
      errors_cdnjs: 0,
      errors_npm: 0,
      errors_github: 0,
      packages_commit: "4a213a38a20b28bd9dcc9d61a65ed82ee44e1023",
    });
    expect(run?.subrequests).toBe(fake.calls.length);

    const results = await query<{ name: string; category: string }>(
      stub,
      "SELECT name, category FROM results WHERE date = ? ORDER BY name",
      "2026-12-04",
    );
    expect(results.map((r) => r.name)).toEqual(["Halfmoon", "Sortable", "Turf.js", "canvasXpress", "codemirror", "mermaid", "sortable"]);
    expect(results.find((r) => r.name === "mermaid")?.category).toBe("UNKNOWN");
  });

  it("refuses a second run for the same date, and any run while one is going", async () => {
    const { stub } = await setup("one-per-day");

    expect(await stub.startRun("2026-12-04")).toEqual({ started: true });
    expect(await stub.startRun("2026-12-05")).toMatchObject({ started: false, reason: expect.stringContaining("still running") as unknown });
    await drain(stub);
    expect(await stub.startRun("2026-12-04")).toMatchObject({ started: false, reason: expect.stringContaining("already exists") as unknown });
    expect(await stub.startRun("not-a-date")).toMatchObject({ started: false });
  });

  it("lets a failed run start again on the same date, but never a finished one", async () => {
    const routes = defaultRoutes();
    let tarballUp = false;
    const { stub } = await setup("restart-failed", {
      routes: { ...routes, [TARBALL]: (req) => (tarballUp ? routes[TARBALL]?.(req) ?? { status: 599, body: null } : { status: 404, body: null }) },
    });
    await stub.startRun("2026-12-04");
    await drain(stub);
    expect(await stub.latestRun()).toMatchObject({ status: "failed" });

    tarballUp = true;
    expect(await stub.startRun("2026-12-04")).toEqual({ started: true });
    await drain(stub);
    expect(await stub.latestRun()).toMatchObject({ date: "2026-12-04", status: "done", checked: 7, alarms: 3, note: null });
    expect(await stub.startRun("2026-12-04")).toMatchObject({ started: false });
  });

  it("reuses the library list and npm copies the next day (ETag 304s)", async () => {
    const { stub, fake } = await setup("next-day");
    await stub.startRun("2026-12-04");
    await drain(stub);
    const firstDayCalls = fake.calls.length;

    await stub.startRun("2026-12-05");
    await drain(stub);
    const second = await stub.latestRun();

    expect(second).toMatchObject({ status: "done", total: 7, checked: 7, lagging: 1 });
    // Same number of requests, but the tarball and npm answered 304 with no body.
    expect(fake.calls.length - firstDayCalls).toBe(firstDayCalls);
  });

  it("keeps libraries whose names differ only in case apart", async () => {
    const { stub } = await setup("case");
    await stub.startRun("2026-12-04");
    await drain(stub);

    const rows = await query<{ name: string }>(stub, "SELECT name FROM libraries WHERE lower(name) = 'sortable' ORDER BY name");
    expect(rows.map((r) => r.name)).toEqual(["Sortable", "sortable"]);
  });

  // Regression: the first real run failed with "UNIQUE constraint failed: libraries.name"
  // because cdnjs/packages has configs that share a name.
  it("loads a tarball where two configs share a name", async () => {
    const duplicate = JSON.stringify({ name: "codemirror", autoupdate: { source: "npm", target: "codemirror", fileMap: [] } });
    const routes = defaultRoutes();
    const { stub } = await setup("duplicate-names", {
      routes: {
        ...routes,
        [TARBALL]: async ({ init }) => {
          if (new Headers(init?.headers).get("if-none-match") === TARBALL_ETAG) return new Response(null, { status: 304 });
          const tar = realPackagesTar([{ path: "packages-master/packages/c/codemirror-copy.json", content: duplicate }]);
          return new Response(await gzip(tar), { headers: { etag: TARBALL_ETAG } });
        },
      },
    });
    await stub.startRun("2026-12-04");
    await drain(stub);
    expect(await stub.latestRun()).toMatchObject({ status: "done", total: 7, checked: 7, note: "1 duplicate config skipped" });

    // Next day the tarball is unchanged (304): the note must not get lost.
    await stub.startRun("2026-12-05");
    await drain(stub);
    expect(await stub.latestRun()).toMatchObject({ date: "2026-12-05", status: "done", note: "1 duplicate config skipped" });
  });

  it("records per-library errors and keeps going", async () => {
    const routes = defaultRoutes();
    const { stub } = await setup("errors", { routes: { ...routes, [GRAPHQL]: () => ({ status: 400, body: { message: "bad" } }) } });
    await stub.startRun("2026-12-04");
    await drain(stub);

    expect(await stub.latestRun()).toMatchObject({ status: "done", checked: 7, errors_github: 4 });
    const errors = await query<{ error_class: string }>(stub, "SELECT error_class FROM results WHERE status = 'error'");
    expect(errors.map((e) => e.error_class)).toEqual(["http_4xx", "http_4xx", "http_4xx", "http_4xx"]);
  });

  it("fails the run and stops when the tarball can't be fetched", async () => {
    const { stub } = await setup("tarball-down", { routes: { ...defaultRoutes(), [TARBALL]: () => ({ status: 404, body: null }) } });
    await stub.startRun("2026-12-04");

    expect(await drain(stub)).toBe(1);
    expect(await stub.latestRun()).toMatchObject({ status: "failed", note: expect.stringContaining("internal error") as unknown });
  });

  it("stops at the alarm cap and schedules nothing more", async () => {
    const { stub } = await setup("alarm-cap", { limits: { batchSize: 1, maxAlarmsPerRun: 3 } });
    await stub.startRun("2026-12-04");

    expect(await drain(stub)).toBe(4);
    expect(await stub.latestRun()).toMatchObject({ status: "failed", alarms: 3, note: "alarm cap reached (3)" });
    expect(await runInDurableObject(stub, (_: RunCoordinator, state) => state.storage.getAlarm())).toBeNull();
  });

  it("never spends more subrequests than the run cap", async () => {
    const { stub, fake } = await setup("subrequest-cap", { limits: { batchSize: 2, maxRunSubrequests: 6 } });
    await stub.startRun("2026-12-04");
    await drain(stub);

    const run = await stub.latestRun();
    expect(fake.calls.length).toBeLessThanOrEqual(6);
    expect(run).toMatchObject({ status: "failed", subrequests: fake.calls.length });
    expect(run?.note).toMatch(/subrequest cap|no progress/);
  });

  it("fails after batches that make no progress", async () => {
    const { stub } = await setup("stalled", { limits: { batchSubrequests: 1, maxStalledBatches: 2 } });
    await stub.startRun("2026-12-04");
    await drain(stub);

    expect(await stub.latestRun()).toMatchObject({ status: "failed", checked: 0, note: "no progress in 2 batches in a row" });
  });

  it("deletes results older than the retention window", async () => {
    const { stub } = await setup("retention", { limits: { retentionDays: 1 } });
    await stub.startRun("2026-12-01");
    await drain(stub);
    await stub.startRun("2026-12-04");
    await drain(stub);

    const dates = await query<{ date: string }>(stub, "SELECT DISTINCT date FROM results ORDER BY date");
    expect(dates.map((d) => d.date)).toEqual(["2026-12-04"]);
  });
});

// Regression: on the first full run, one library (handsontable, 69 MB of npm
// JSON) killed every attempt at its batch; the platform gave up retrying and
// the run stayed "running" for good. The tests below set up that state by
// hand, since a test can't kill the isolate.
describe("RunCoordinator recovery", () => {
  it("adds new columns to a runs table created by an older version", async () => {
    const stub = env.COORDINATOR.getByName("migration");
    const columns = await runInDurableObject(stub, (instance: RunCoordinator, state) => {
      const sql = state.storage.sql;
      sql.exec("DROP TABLE runs");
      sql.exec("CREATE TABLE runs (date TEXT PRIMARY KEY, status TEXT NOT NULL, phase TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, packages_commit TEXT, total INTEGER NOT NULL DEFAULT 0, checked INTEGER NOT NULL DEFAULT 0, lagging INTEGER NOT NULL DEFAULT 0, alarms INTEGER NOT NULL DEFAULT 0, subrequests INTEGER NOT NULL DEFAULT 0, stalled INTEGER NOT NULL DEFAULT 0, errors_cdnjs INTEGER NOT NULL DEFAULT 0, errors_npm INTEGER NOT NULL DEFAULT 0, errors_github INTEGER NOT NULL DEFAULT 0, note TEXT)");
      sql.exec("INSERT INTO runs (date, status, phase, started_at) VALUES ('2026-12-03', 'running', 'check', 1)");
      sql.exec("DROP TABLE results");
      sql.exec("CREATE TABLE results (date TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL, category TEXT, confidence TEXT, evidence TEXT, missing TEXT, cdnjs_latest TEXT, upstream_latest TEXT, error_source TEXT, error_class TEXT, error_message TEXT, PRIMARY KEY (date, name))");
      instance.migrate();
      instance.migrate(); // a second start must not fail
      const runs = sql.exec("SELECT name FROM pragma_table_info('runs')").toArray().map((r) => r.name);
      const results = sql.exec("SELECT name FROM pragma_table_info('results')").toArray().map((r) => r.name);
      return [...runs, ...results];
    });
    expect(columns).toEqual(expect.arrayContaining(["inflight", "suspects", "updated_at", "suggestion"]));
    expect(await stub.latestRun()).toMatchObject({ date: "2026-12-03", status: "running" });
  });

  it("after a batch died, checks its libraries one at a time", async () => {
    const { stub } = await setup("crash-batch");
    await stub.startRun("2026-12-04");
    await runDurableObjectAlarm(stub); // load
    await runInDurableObject(stub, (_: RunCoordinator, state) => {
      state.storage.sql.exec(`UPDATE runs SET inflight = '["Halfmoon","Sortable","Turf.js"]'`);
    });

    await runDurableObjectAlarm(stub);
    const afterOne = await query<{ name: string }>(stub, "SELECT name FROM results");
    expect(afterOne.map((r) => r.name)).toEqual(["Halfmoon"]);
    expect(await stub.latestRun()).toMatchObject({ suspects: '["Sortable","Turf.js"]' });

    await drain(stub);
    expect(await stub.latestRun()).toMatchObject({ status: "done", checked: 7, suspects: null, inflight: null });
  });

  it("records a library that died on its own as crashed and moves on", async () => {
    const { stub } = await setup("crash-one");
    await stub.startRun("2026-12-04");
    await runDurableObjectAlarm(stub); // load
    await runInDurableObject(stub, (_: RunCoordinator, state) => {
      state.storage.sql.exec(`UPDATE runs SET inflight = '["Halfmoon"]', suspects = '["Halfmoon"]'`);
    });
    await drain(stub);

    expect(await stub.latestRun()).toMatchObject({ status: "done", checked: 7, errors_github: 1 });
    const halfmoon = await query<{ status: string; error_class: string; error_source: string }>(
      stub,
      "SELECT status, error_class, error_source FROM results WHERE name = 'Halfmoon'",
    );
    expect(halfmoon).toEqual([{ status: "error", error_class: "crashed", error_source: "github" }]);
  });

  it("marks a run with no progress for 3 hours as failed when the next one starts", async () => {
    const { stub } = await setup("stale");
    await stub.startRun("2026-12-03");
    await runDurableObjectAlarm(stub); // load, then nothing: its alarms ran out

    expect(await stub.startRun("2026-12-04")).toMatchObject({ started: false });
    await runInDurableObject(stub, (instance: RunCoordinator) => {
      instance.clock = () => NOW + 3 * 60 * 60 * 1000 + 1;
    });
    expect(await stub.startRun("2026-12-04")).toEqual({ started: true });
    const stale = await query<{ status: string; note: string }>(stub, "SELECT status, note FROM runs WHERE date = '2026-12-03'");
    expect(stale).toEqual([{ status: "failed", note: "stalled: no progress for 3 hours" }]);
  });
});

describe("RunCoordinator report", () => {
  it("reports a failed run when there is no other, instead of nothing", async () => {
    const { stub } = await setup("report-only-failed", { routes: { ...defaultRoutes(), [TARBALL]: () => ({ status: 404, body: null }) } });
    await stub.startRun("2026-12-04");
    await drain(stub);

    const report = await stub.report(10);
    expect(report.run).toMatchObject({ date: "2026-12-04", status: "failed" });
    expect(report.partial).toBe(true);
    expect(report.failed).toBeNull();
  });

  it("keeps showing the last finished run and points at a newer failure", async () => {
    let tarballUp = true;
    const routes = defaultRoutes();
    const { stub } = await setup("report-after-failure", {
      routes: { ...routes, [TARBALL]: (req) => (tarballUp ? routes[TARBALL]?.(req) ?? { status: 599, body: null } : { status: 404, body: null }) },
    });
    await stub.startRun("2026-12-04");
    await drain(stub);
    tarballUp = false;
    await runInDurableObject(stub, (_: RunCoordinator, state) => {
      state.storage.sql.exec("DELETE FROM meta WHERE key = 'packages_etag'");
      state.storage.sql.exec("DELETE FROM libraries");
    });
    await stub.startRun("2026-12-05");
    await drain(stub);

    const report = await stub.report(10);
    expect(report.run).toMatchObject({ date: "2026-12-04", status: "done" });
    expect(report.failed).toMatchObject({ date: "2026-12-05", status: "failed" });
  });
});

describe("scheduled()", () => {
  it("starts the run named after the day the cron was due", async () => {
    const { stub } = await setup(COORDINATOR_NAME);
    const controller = createScheduledController({ scheduledTime: Date.parse("2026-12-04T06:00:00Z"), cron: "0 6 * * *" });
    await worker.scheduled(controller, env);

    expect(await stub.latestRun()).toMatchObject({ date: "2026-12-04", status: "running" });
    await drain(stub);
  });
});

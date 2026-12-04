import { DurableObject } from "cloudflare:workers";
import type { Upstream } from "../classify/types";
import { parsePackages, toLibraryConfig, type LibraryConfig } from "../packages/parse";
import { readTar } from "../packages/tar";
import { runBatch } from "../run/batch";
import type { CachedUpstream, CheckResult } from "../run/types";
import { SubrequestBudget, type HttpClient } from "../sources/http";
import { fetchPackagesTarball } from "../sources/packages";
import { MIGRATIONS, SCHEMA, type RunRow } from "./schema";

/** Hard caps for one run (SPEC §10). Hitting one fails the run; nothing is rescheduled. */
export interface Limits {
  batchSize: number;
  batchSubrequests: number;
  maxAlarmsPerRun: number;
  maxRunSubrequests: number;
  maxStalledBatches: number;
  retentionDays: number;
  batchDelayMs: number;
}

export const DEFAULT_LIMITS: Limits = {
  batchSize: 50,
  batchSubrequests: 400,
  maxAlarmsPerRun: 300,
  maxRunSubrequests: 25_000,
  maxStalledBatches: 3,
  retentionDays: 30,
  batchDelayMs: 1_000,
};

const TARBALL_SUBREQUESTS = 5;
/** A running run with no progress for this long is treated as dead. */
export const STALE_RUN_MS = 3 * 60 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Runs the daily check: one run per date, in batches driven by alarms.
 * alarm() never throws, so the platform's automatic alarm retries never kick
 * in; every failure ends the run with a reason instead.
 */
export class RunCoordinator extends DurableObject<Env> {
  // Seams, replaced in tests through runInDurableObject.
  fetcher: typeof fetch = (input, init) => fetch(input, init);
  clock: () => number = () => Date.now();
  githubToken: () => string | undefined = () => this.env.GITHUB_TOKEN;
  sleep: ((ms: number) => Promise<void>) | undefined = undefined;
  limits: Limits = DEFAULT_LIMITS;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(SCHEMA);
    this.migrate();
  }

  /** Adds columns that older databases lack. Safe to run on every start. */
  migrate(): void {
    for (const [table, column, type] of MIGRATIONS) {
      try {
        this.ctx.storage.sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      } catch (error) {
        // Already there. Anything else is a real problem and must surface.
        if (!(error instanceof Error && error.message.includes("duplicate column"))) throw error;
      }
    }
  }

  /** Starts the run for `date` (YYYY-MM-DD) unless that date already has one. */
  /**
   * Starts the run for `date` (YYYY-MM-DD). A date that already has a run is
   * refused, unless that run failed: then it starts over from scratch. Only
   * the cron calls this, so a failed run is never retried on its own.
   */
  async startRun(date: string): Promise<{ started: boolean; reason?: string }> {
    if (!DATE.test(date)) return { started: false, reason: `invalid date ${date}` };
    const running = this.sql<RunRow>("SELECT * FROM runs WHERE status = 'running'")[0];
    if (running !== undefined) {
      const lastProgress = running.updated_at ?? running.started_at;
      if (this.clock() - lastProgress <= STALE_RUN_MS) {
        return { started: false, reason: `run for ${running.date} is still running` };
      }
      // Its alarm chain broke (e.g. the platform gave up retrying a batch).
      this.ctx.storage.sql.exec(
        "UPDATE runs SET status = 'failed', finished_at = ?, note = 'stalled: no progress for 3 hours' WHERE date = ?",
        this.clock(),
        running.date,
      );
    }
    const existing = this.sql<{ status: string }>("SELECT status FROM runs WHERE date = ?", date)[0];
    if (existing !== undefined && existing.status !== "failed") {
      return { started: false, reason: `run for ${date} already exists (${existing.status})` };
    }

    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM results WHERE date = ?", date);
      this.ctx.storage.sql.exec("DELETE FROM runs WHERE date = ?", date);
      this.ctx.storage.sql.exec(
        "INSERT INTO runs (date, status, phase, started_at, updated_at) VALUES (?, 'running', 'load', ?, ?)",
        date,
        this.clock(),
        this.clock(),
      );
    });
    await this.ctx.storage.setAlarm(this.clock());
    return { started: true };
  }

  latestRun(): RunRow | null {
    return this.sql<RunRow>("SELECT * FROM runs ORDER BY date DESC LIMIT 1")[0] ?? null;
  }

  /**
   * Results of the latest finished run, or of the one in progress if none has
   * finished yet (`partial: true`). `category` is a diagnosis category or "ERROR".
   */
  results(category: string | null, limit: number, offset: number): ResultsPage {
    const run = this.reportRun();
    if (run === null) return { run: null, partial: false, total: 0, items: [] };

    const filter = category === null ? "" : category === "ERROR" ? "AND status = 'error'" : "AND category = ?";
    const args: SqlStorageValue[] = category === null || category === "ERROR" ? [run.date] : [run.date, category];
    const total = this.sql<{ n: number }>(`SELECT COUNT(*) AS n FROM results WHERE date = ? ${filter}`, ...args)[0]?.n ?? 0;
    const rows = this.sql<ResultRow>(
      `SELECT * FROM results WHERE date = ? ${filter} ORDER BY name LIMIT ? OFFSET ?`,
      ...args,
      limit,
      offset,
    );
    return { run, partial: run.status !== "done", total, items: rows.map(toResultItem) };
  }

  /** What the HTML report shows: counts per category and the libraries that need a look. */
  report(limit: number): ReportData {
    const run = this.reportRun();
    const latest = this.latestRun();
    // A newer run that failed is worth a warning above the last good results.
    const failed = latest !== null && run !== null && latest.status === "failed" && latest.date !== run.date ? latest : null;
    if (run === null) return { run: null, partial: false, counts: {}, lagging: [], laggingTotal: 0, failed: null };

    const counts: Record<string, number> = {};
    for (const row of this.sql<{ key: string; n: number }>(
      `SELECT CASE WHEN status = 'error' THEN 'ERROR' ELSE category END AS key, COUNT(*) AS n
       FROM results WHERE date = ? GROUP BY key`,
      run.date,
    )) {
      counts[row.key] = row.n;
    }
    const lagging = this.sql<ResultRow>(
      `SELECT * FROM results WHERE date = ? AND status = 'ok' AND category != 'UP_TO_DATE'
       ORDER BY category, name LIMIT ?`,
      run.date,
      limit,
    );
    const laggingTotal = Object.entries(counts)
      .filter(([key]) => key !== "UP_TO_DATE" && key !== "ERROR")
      .reduce((sum, [, n]) => sum + n, 0);
    return { run, partial: run.status !== "done", counts, lagging: lagging.map(toResultItem), laggingTotal, failed };
  }

  result(name: string): { run: RunRow | null; item: ResultItem | null } {
    const run = this.reportRun();
    if (run === null) return { run: null, item: null };
    const row = this.sql<ResultRow>("SELECT * FROM results WHERE date = ? AND name = ?", run.date, name)[0];
    return { run, item: row === undefined ? null : toResultItem(row) };
  }

  /** The run whose results to show: the last finished one, else one in progress, else a failed one. */
  private reportRun(): RunRow | null {
    for (const status of ["done", "running", "failed"]) {
      const run = this.sql<RunRow>("SELECT * FROM runs WHERE status = ? ORDER BY date DESC LIMIT 1", status)[0];
      if (run !== undefined) return run;
    }
    return null;
  }

  override async alarm(): Promise<void> {
    const run = this.sql<RunRow>("SELECT * FROM runs WHERE status = 'running' ORDER BY date LIMIT 1")[0];
    if (run === undefined) return;
    try {
      await this.step(run);
    } catch (error) {
      await this.fail(run.date, `internal error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async step(run: RunRow): Promise<void> {
    if (run.alarms >= this.limits.maxAlarmsPerRun) {
      await this.fail(run.date, `alarm cap reached (${String(this.limits.maxAlarmsPerRun)})`);
      return;
    }
    if (run.subrequests >= this.limits.maxRunSubrequests) {
      await this.fail(run.date, `subrequest cap reached (${String(this.limits.maxRunSubrequests)})`);
      return;
    }
    this.ctx.storage.sql.exec("UPDATE runs SET alarms = alarms + 1, updated_at = ? WHERE date = ?", this.clock(), run.date);

    if (run.phase === "load") await this.load(run);
    else await this.check(run);
  }

  /** Phase 1: refresh the library list from the packages tarball. */
  private async load(run: RunRow): Promise<void> {
    const http = this.client(run, TARBALL_SUBREQUESTS);
    const known = this.sql<{ n: number }>("SELECT COUNT(*) AS n FROM libraries")[0]?.n ?? 0;
    const etag = known > 0 ? this.meta("packages_etag") : undefined;

    try {
      const tarball = await fetchPackagesTarball(http, etag);
      if (tarball.status === "ok") {
        const parsed = parsePackages(readTar(tarball.tar));
        if (parsed.libraries.length === 0) throw new Error("no libraries in the packages tarball");
        const notes: string[] = [];
        if (parsed.errors.length > 0) notes.push(`${String(parsed.errors.length)} configs could not be read`);
        const dropped = parsed.duplicates.reduce((n, d) => n + d.dropped.length, 0);
        if (dropped > 0) notes.push(`${String(dropped)} duplicate config${dropped === 1 ? "" : "s"} skipped`);
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.sql.exec("DELETE FROM libraries");
          for (const lib of parsed.libraries) {
            this.ctx.storage.sql.exec(
              "INSERT INTO libraries (name, path, config) VALUES (?, ?, ?)",
              lib.name,
              lib.path,
              JSON.stringify(lib.autoupdate),
            );
          }
          this.setMeta("packages_etag", tarball.etag);
          this.setMeta("packages_commit", parsed.commit);
          // Kept with the library list, so a day with an unchanged tarball (304) reports it too.
          this.setMeta("packages_note", notes.length > 0 ? notes.join("; ") : null);
        });
      }
    } finally {
      this.addSubrequests(run.date, http);
    }

    const total = this.sql<{ n: number }>("SELECT COUNT(*) AS n FROM libraries")[0]?.n ?? 0;
    this.ctx.storage.sql.exec(
      "UPDATE runs SET phase = 'check', total = ?, packages_commit = ?, note = ? WHERE date = ?",
      total,
      this.meta("packages_commit") ?? null,
      this.meta("packages_note") ?? null,
      run.date,
    );
    await this.ctx.storage.setAlarm(this.clock());
  }

  /** Phase 2: check the next batch of libraries that have no result yet. */
  private async check(run: RunRow): Promise<void> {
    let suspects = parseNames(run.suspects);
    const inflight = parseNames(run.inflight);
    if (inflight.length > 0) {
      // The last batch never saved: the invocation died (out of memory, CPU).
      // Check those libraries one at a time; one that dies alone is recorded.
      const [only] = inflight;
      if (inflight.length === 1 && only !== undefined) {
        this.recordCrash(run.date, only);
        suspects = suspects.filter((n) => n !== only);
      } else {
        suspects = [...new Set([...suspects, ...inflight])];
      }
      this.ctx.storage.sql.exec(
        "UPDATE runs SET inflight = NULL, suspects = ? WHERE date = ?",
        suspects.length > 0 ? JSON.stringify(suspects) : null,
        run.date,
      );
    }

    const pending = `SELECT name, path, config FROM libraries
       WHERE name NOT IN (SELECT name FROM results WHERE date = ?)`;
    let rows: { name: string; path: string; config: string }[] = [];
    while (suspects.length > 0 && rows.length === 0) {
      rows = this.sql(`${pending} AND name = ?`, run.date, suspects[0] ?? "");
      if (rows.length === 0) suspects = suspects.slice(1);
    }
    if (rows.length === 0) rows = this.sql(`${pending} ORDER BY name LIMIT ?`, run.date, this.limits.batchSize);
    if (rows.length === 0) {
      await this.finish(run.date);
      return;
    }
    // Saved before any request, so a batch that dies is known to the next alarm.
    this.ctx.storage.sql.exec(
      "UPDATE runs SET inflight = ? WHERE date = ?",
      JSON.stringify(rows.map((r) => r.name)),
      run.date,
    );

    const libraries = rows.map(toConfig).filter((l): l is LibraryConfig => l !== null);
    const http = this.client(run, this.limits.batchSubrequests);
    const { results, metrics } = await runBatch(libraries, {
      http,
      now: this.clock(),
      githubToken: this.githubToken(),
      cache: { get: (key) => this.cached(key) },
    });

    const done = results.filter((r) => r.status !== "deferred");
    const stalled = done.length === 0 ? run.stalled + 1 : 0;
    const doneNames = new Set(done.map((r) => r.name));
    const leftSuspects = suspects.filter((n) => !doneNames.has(n));
    this.ctx.storage.transactionSync(() => {
      for (const result of done) this.saveResult(run.date, result);
      this.ctx.storage.sql.exec(
        "UPDATE runs SET inflight = NULL, suspects = ? WHERE date = ?",
        leftSuspects.length > 0 ? JSON.stringify(leftSuspects) : null,
        run.date,
      );
      this.ctx.storage.sql.exec(
        `UPDATE runs SET checked = checked + ?, lagging = lagging + ?, subrequests = subrequests + ?, stalled = ?,
           errors_cdnjs = errors_cdnjs + ?, errors_npm = errors_npm + ?, errors_github = errors_github + ?
         WHERE date = ?`,
        metrics.checked,
        metrics.lagging,
        metrics.subrequests,
        stalled,
        metrics.errorsBySource.cdnjs,
        metrics.errorsBySource.npm,
        metrics.errorsBySource.github,
        run.date,
      );
    });

    if (stalled >= this.limits.maxStalledBatches) {
      await this.fail(run.date, `no progress in ${String(stalled)} batches in a row`);
      return;
    }
    await this.ctx.storage.setAlarm(this.clock() + this.limits.batchDelayMs);
  }

  private saveResult(date: string, result: CheckResult): void {
    if (result.status === "ok") {
      const d = result.diagnosis;
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO results
           (date, name, status, category, confidence, evidence, missing, cdnjs_latest, upstream_latest, suggestion)
         VALUES (?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?)`,
        date,
        result.name,
        d.category,
        d.confidence,
        JSON.stringify(d.evidence),
        JSON.stringify(d.missing),
        result.cdnjsLatest,
        result.upstreamLatest,
        d.suggestion ?? null,
      );
      if (result.cacheUpdate !== undefined) {
        const { key, value } = result.cacheUpdate;
        this.ctx.storage.sql.exec(
          "INSERT OR REPLACE INTO upstream_cache (key, etag, data, updated_at) VALUES (?, ?, ?, ?)",
          key,
          value.etag,
          JSON.stringify(value.upstream),
          this.clock(),
        );
      }
    } else if (result.status === "error") {
      this.ctx.storage.sql.exec(
        `INSERT OR REPLACE INTO results (date, name, status, error_source, error_class, error_message)
         VALUES (?, ?, 'error', ?, ?, ?)`,
        date,
        result.name,
        result.error.source,
        result.error.errorClass,
        result.error.message.slice(0, 500),
      );
    }
  }

  /** A library whose check died twice: an error result, then the run moves on. */
  private recordCrash(date: string, name: string): void {
    const row = this.sql<{ config: string }>("SELECT config FROM libraries WHERE name = ?", name)[0];
    const config = row === undefined ? null : toConfig({ name, path: "", config: row.config });
    const source = config?.autoupdate.source === "git" ? "github" : "npm";
    this.saveResult(date, {
      name,
      status: "error",
      error: { source, errorClass: "crashed", message: "checking this library stopped the worker (likely out of memory)" },
    });
    this.ctx.storage.sql.exec(
      `UPDATE runs SET checked = checked + 1, errors_${source} = errors_${source} + 1 WHERE date = ?`,
      date,
    );
  }

  private async finish(date: string): Promise<void> {
    const cutoff = new Date(Date.parse(`${date}T00:00:00Z`) - this.limits.retentionDays * DAY_MS).toISOString().slice(0, 10);
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("UPDATE runs SET status = 'done', finished_at = ? WHERE date = ?", this.clock(), date);
      this.ctx.storage.sql.exec("DELETE FROM results WHERE date < ?", cutoff);
    });
    await this.ctx.storage.deleteAlarm();
    console.log(JSON.stringify({ event: "run_finished", ...this.summary(date) }));
  }

  private async fail(date: string, reason: string): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE runs SET status = 'failed', finished_at = ?, note = ? WHERE date = ?",
      this.clock(),
      reason,
      date,
    );
    await this.ctx.storage.deleteAlarm();
    console.error(JSON.stringify({ event: "run_failed", reason, ...this.summary(date) }));
  }

  /** One log line per run (SPEC §10): counters plus up to 20 example errors. */
  private summary(date: string): Record<string, unknown> {
    const run = this.sql<RunRow>("SELECT * FROM runs WHERE date = ?", date)[0];
    const errors = this.sql<Record<string, SqlStorageValue>>(
      `SELECT name, error_source AS source, error_class AS class, error_message AS message
       FROM results WHERE date = ? AND status = 'error' ORDER BY name LIMIT 20`,
      date,
    );
    return { run, error_samples: errors };
  }

  private client(run: RunRow, budget: number): HttpClient {
    const left = Math.max(0, this.limits.maxRunSubrequests - run.subrequests);
    return {
      fetch: this.fetcher,
      budget: new SubrequestBudget(Math.min(budget, left)),
      ...(this.sleep === undefined ? {} : { sleep: this.sleep }),
    };
  }

  private addSubrequests(date: string, http: HttpClient): void {
    const used = http.budget.limit - http.budget.remaining;
    this.ctx.storage.sql.exec("UPDATE runs SET subrequests = subrequests + ? WHERE date = ?", used, date);
  }

  private cached(key: string): CachedUpstream | undefined {
    const row = this.sql<{ etag: string; data: string }>("SELECT etag, data FROM upstream_cache WHERE key = ?", key)[0];
    if (row === undefined) return undefined;
    // Written by saveResult from an Upstream this class produced.
    const upstream = JSON.parse(row.data) as Upstream;
    return { etag: row.etag, upstream };
  }

  private meta(key: string): string | undefined {
    return this.sql<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)[0]?.value;
  }

  private setMeta(key: string, value: string | null): void {
    if (value === null) this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = ?", key);
    else this.ctx.storage.sql.exec("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", key, value);
  }

  private sql<T extends Record<string, SqlStorageValue>>(query: string, ...bindings: SqlStorageValue[]): T[] {
    return this.ctx.storage.sql.exec<T>(query, ...bindings).toArray();
  }
}

interface ResultRow extends Record<string, SqlStorageValue> {
  date: string;
  name: string;
  status: string;
  category: string | null;
  confidence: string | null;
  evidence: string | null;
  missing: string | null;
  cdnjs_latest: string | null;
  upstream_latest: string | null;
  error_source: string | null;
  error_class: string | null;
  error_message: string | null;
  suggestion: string | null;
}

export interface ResultItem {
  name: string;
  status: string;
  category: string | null;
  confidence: string | null;
  evidence: string[];
  missing: string[];
  cdnjsLatest: string | null;
  upstreamLatest: string | null;
  /** One config change a maintainer could make, when there is one. */
  suggestion: string | null;
  error: { source: string | null; class: string | null; message: string | null } | null;
}

export interface ResultsPage {
  run: RunRow | null;
  partial: boolean;
  total: number;
  items: ResultItem[];
}

export interface ReportData {
  run: RunRow | null;
  partial: boolean;
  /** Results per category, with errors under "ERROR". */
  counts: Record<string, number>;
  lagging: ResultItem[];
  laggingTotal: number;
  /** A run newer than `run` that failed, if any. */
  failed?: RunRow | null;
}

function toResultItem(row: ResultRow): ResultItem {
  return {
    name: row.name,
    status: row.status,
    category: row.category,
    confidence: row.confidence,
    evidence: parseStringList(row.evidence),
    missing: parseStringList(row.missing),
    cdnjsLatest: row.cdnjs_latest,
    upstreamLatest: row.upstream_latest,
    suggestion: row.suggestion,
    error:
      row.status === "error" ? { source: row.error_source, class: row.error_class, message: row.error_message } : null,
  };
}

function parseStringList(text: string | null): string[] {
  if (text === null) return [];
  const value: unknown = JSON.parse(text);
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function parseNames(text: string | null): string[] {
  return parseStringList(text);
}

function toConfig(row: { name: string; path: string; config: string }): LibraryConfig | null {
  const autoupdate: unknown = JSON.parse(row.config);
  const config = toLibraryConfig({ name: row.name, autoupdate }, row.path);
  return typeof config === "object" ? config : null;
}

// Tables of the RunCoordinator's SQLite database. TEXT keys use SQLite's
// default BINARY collation, so "Sortable" and "sortable" stay apart.

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  date TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  phase TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  packages_commit TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  checked INTEGER NOT NULL DEFAULT 0,
  lagging INTEGER NOT NULL DEFAULT 0,
  alarms INTEGER NOT NULL DEFAULT 0,
  subrequests INTEGER NOT NULL DEFAULT 0,
  stalled INTEGER NOT NULL DEFAULT 0,
  errors_cdnjs INTEGER NOT NULL DEFAULT 0,
  errors_npm INTEGER NOT NULL DEFAULT 0,
  errors_github INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  inflight TEXT,
  suspects TEXT,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS libraries (
  name TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  config TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS results (
  date TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  category TEXT,
  confidence TEXT,
  evidence TEXT,
  missing TEXT,
  cdnjs_latest TEXT,
  upstream_latest TEXT,
  error_source TEXT,
  error_class TEXT,
  error_message TEXT,
  suggestion TEXT,
  PRIMARY KEY (date, name)
);
CREATE TABLE IF NOT EXISTS upstream_cache (
  key TEXT PRIMARY KEY,
  etag TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export type RunStatus = "running" | "done" | "failed";

export interface RunRow extends Record<string, SqlStorageValue> {
  date: string;
  status: RunStatus;
  phase: "load" | "check";
  started_at: number;
  finished_at: number | null;
  packages_commit: string | null;
  total: number;
  checked: number;
  lagging: number;
  alarms: number;
  subrequests: number;
  stalled: number;
  errors_cdnjs: number;
  errors_npm: number;
  errors_github: number;
  note: string | null;
  /** JSON list of the libraries the current batch is checking; cleared when it saves. */
  inflight: string | null;
  /** JSON list of libraries from a batch that died, checked one at a time. */
  suspects: string | null;
  /** Last time an alarm made progress (epoch ms). */
  updated_at: number | null;
}

/** Columns added after the first deploy, for databases created before them. */
export const MIGRATIONS: [table: string, column: string, type: string][] = [
  ["runs", "inflight", "TEXT"],
  ["runs", "suspects", "TEXT"],
  ["runs", "updated_at", "INTEGER"],
  ["results", "suggestion", "TEXT"],
];

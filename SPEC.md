# cdnjs-doctor: design

## 1. Problem

cdnjs keeps ~4,600 libraries up to date through an auto-update bot driven by the
JSON configs in `cdnjs/packages` (`packages/<first-letter>/<name>.json`).
When a library stops updating, nobody notices until a user opens an
"Update Request" issue, sometimes months later. Causes seen in real issues:

| Case | What happened |
|---|---|
| canvasXpress (packages#2198) | Upstream versions are not 3-part semver, so new releases sort as older |
| shaka-player (packages#1890) | A non-standard version (`4.9.2-caf1`) is suspected to have halted later releases |
| codemirror (packages#2302) | A mis-tagged `6.65.7` (really 5.65.7) ranks as the latest version |
| Turf.js (packages#1943) | Stuck on a prerelease (`7.0.0-alpha.111`) |
| mermaid (cdnjs#14263) | Several releases skipped while an older patch line was picked up |
| alpinejs (packages#2115) | Files under a version path contain a different version |

Maintainers currently triage these one issue at a time, after a user reports them.

## 2. Goal

A Cloudflare Worker that, once a day:

1. Detects libraries whose cdnjs version lags behind their upstream (npm or git).
2. Diagnoses the most likely cause with deterministic rules, and shows the evidence.
3. Reports the result as JSON, a simple HTML page, and MCP tools that an
   agent or a maintainer can query ("which libraries are stuck, and why?").

Success means that on a manually checked sample, the "stuck" list and its
diagnoses are right often enough to be useful (see §7), and every diagnosis
shows the evidence it is based on.

## 3. Non-goals

- Fixing cdnjs automatically. The tool never opens issues or PRs on cdnjs
  repositories. A human reviews every finding and contributes by hand.
- Replacing the cdnjs bot or its checker.
- Authentication, multi-tenant use, a polished UI.

## 4. Data sources

| Source | Used for | Open questions |
|---|---|---|
| `cdnjs/packages` repo tarball (codeload.github.com) | autoupdate config: `source`, `target`, `fileMap`, `ignoreVersions` | size, download time inside a Worker |
| `api.cdnjs.com/libraries/<name>?fields=...` | versions currently published on cdnjs | exact field names, cache headers, polite rate |
| `registry.npmjs.org/<pkg>` | upstream versions, `dist-tags`, `deprecated`, publish `time` | abbreviated vs full packument (`time` is only in the full one) |
| GitHub tags API | upstream versions for `source: git` | rate limit (5,000 req/h with a token) |

Every outbound request sends a `User-Agent`, caps concurrency, caches
responses and backs off on 429/5xx.

## 5. Architecture

```
Cron Trigger (daily)
   └─► RunCoordinator (Durable Object, SQLite)
          • creates a run, loads the library list from the packages tarball
          • processes libraries in batches via alarms
            (each invocation stays under the Workers subrequest limit)
          • retries failed batches with backoff; records per-library errors
          • writes results to its SQLite tables
   └─► R2: daily snapshot `runs/<date>.json` (history, debugging)

Worker HTTP routes
   GET /api/runs/latest            summary of the last run
   GET /api/libraries?status=...   filtered list
   GET /api/libraries/:name        one library with full evidence
   GET /                           minimal HTML report
   /mcp                            MCP server (createMcpHandler, stateless)
        tools: list_stuck(category?, limit?), diagnose(library)
```

To justify in `docs/decisions.md`: a Durable Object (single coordinator,
consistent run state, alarms for retries) instead of Queues or D1, and
`createMcpHandler` instead of the deprecated `McpAgent`.

## 6. Diagnosis rules

The classifier is a pure function: `(config, cdnjsVersions, upstreamVersions, now) -> Diagnosis`,
with no I/O. A `Diagnosis` is `{ category, confidence, evidence: string[] }`.

| Category | Rule (first draft, to refine with real cases) |
|---|---|
| `UP_TO_DATE` | cdnjs has upstream's latest stable version |
| `QUEUE_LAG` | missing release is younger than 72 h |
| `NON_SEMVER_UPSTREAM` | upstream releases are not valid 3-part semver |
| `PRERELEASE_BLOCKING` | cdnjs latest is a prerelease, or a prerelease outranks the newest stable |
| `MISTAGGED_VERSION` | cdnjs highest version is deprecated upstream or far ahead of the real line |
| `IGNORED_BY_CONFIG` | missing version matches `ignoreVersions` |
| `SOURCE_BROKEN` | npm package / git repo in `target` not found, renamed or deprecated |
| `FILEMAP_NO_MATCH` *(optional)* | new release's files don't match `fileMap` globs |
| `UNKNOWN` | lagging but no rule matched; needs a human |

Rules run in order and the first match wins. The order and the reasons for it
go in `docs/decisions.md`.

## 7. Evaluation

1. Fixtures from real issues: for each case in §1 (and more from the
   "Update Request" label), a fixture of the versions and config at the time,
   plus the cause the maintainers confirmed. The classifier must agree.
2. Precision on live data: after a real run, check by hand a random sample
   of 30 libraries flagged as stuck. Report precision overall and per category
   in the README, with the sample listed.
3. List what the rules get wrong.

## 8. Operations

- Structured JSON logs: run id, library, source, duration, error class.
- Metrics stored with each run: libraries checked, lagging, errors per source.
- Freshness indicator: share of npm-sourced libraries whose latest stable
  upstream release reaches cdnjs within 72 h.
- Target: the daily run finishes with < 2% upstream errors. Alert (log-based
  alert or webhook) only when it doesn't.

## 9. Quality bar

- TypeScript `strict`, no `any` without a comment explaining why.
- Tests with Vitest + `@cloudflare/vitest-plugin`. No test touches the
  network; HTTP is mocked from recorded fixtures.
- GitHub Actions: typecheck, lint, test on every PR; deploy on `main`.
- README: problem, how it works, evaluation numbers, limitations, related
  work, and where AI tooling helped or failed.

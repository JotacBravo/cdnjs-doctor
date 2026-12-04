# cdnjs-doctor: design

## 1. Problem

cdnjs keeps about 5,900 libraries up to date through an auto-update bot driven by the
JSON configs in `cdnjs/packages` (`packages/<first-letter>/<name>.json`).
When a library stops updating, nobody notices until a user opens an
"Update Request" issue, sometimes months later. Causes confirmed in real issues:

| Case | Confirmed cause |
|---|---|
| canvasXpress ([packages#2198](https://github.com/cdnjs/packages/pull/2198#issuecomment-5525726704)) | Upstream versions are not 3-part semver, so new releases sort below `24.8.1` |
| codemirror ([packages#2302](https://github.com/cdnjs/packages/issues/2302)) | A mis-tagged `6.65.7` (really 5.65.7, deprecated on npm) is reported as the latest version |
| mermaid ([cdnjs#14263](https://github.com/cdnjs/cdnjs/issues/14263#issuecomment-6602207024)) | (a) a per-version file limit in the bot, since fixed; (b) the bot skips releases published before the newest version it already has, so `11.16.0`/`11.16.1` were skipped after `10.9.8` |

Cases looked at and left out: shaka-player (packages#1890) and Turf.js
(packages#1943) were closed once fixed, with no cause given; alpinejs
(packages#2115) was an upstream packaging mistake, not a cdnjs one.

From September 2024 to June 2026 the bot was stopped for every library while
Cloudflare rebuilt it (cdnjs#14263). The new bot is still catching up, and
maintainers diagnose stuck libraries by hand, one issue at a time.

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

| Source | Used for | What we found |
|---|---|---|
| `cdnjs/packages` repo tarball (codeload.github.com) | autoupdate config: `source`, `target`, `fileMap`, `ignoreVersions` | 0.8 MB gzipped, 9.7 MB of tar, supports ETag/304 (docs/decisions.md, 17) |
| `api.cdnjs.com/libraries/<name>?fields=name,version,versions` | versions currently published on cdnjs | a few KB, cached 6 h, no ETag; no published rate limit |
| `registry.npmjs.org/<pkg>` | upstream versions, `dist-tags`, `deprecated`, publish `time` | full packument needed (avg 445 KB, up to 69 MB for handsontable, so capped at 8 MB with the abbreviated one as fallback); ETag/304 |
| GitHub GraphQL (`refs/tags/`) | upstream versions and dates for `source: git` | 1 query per repo, ~1 point of 5,000/h; needs a token |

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

The classifier is a pure function: `(config, cdnjs, upstream, now) -> Diagnosis`,
with no I/O. `cdnjs` carries the version list and the latest version the cdnjs
API reports. A `Diagnosis` is `{ category, confidence, evidence: string[], missing: string[], suggestion? }`,
where `suggestion` is one config change a maintainer could make, when there is one.

Rules, in the order they run (first match wins; reasons in `docs/decisions.md`):

| Category | Rule |
|---|---|
| `SOURCE_BROKEN` | npm package / git repo in `target` not found or unpublished (a deprecated package is only noted in the evidence) |
| `FILEMAP_NO_MATCH` | cdnjs lists a stable version above the one it serves and that version has no files; or the newest missing release exists upstream but none of its files match the `fileMap` |
| `MISTAGGED_VERSION` | cdnjs latest is deprecated upstream and ranks above npm's `latest` tag |
| `AHEAD_OF_UPSTREAM_LATEST` | cdnjs latest is a stable version above npm's `latest` tag, with no deprecation |
| `NON_SEMVER_UPSTREAM` | upstream has non-semver releases newer than cdnjs latest (bare numbers, dates and hyphen-less prereleases don't count) |
| `PRERELEASE_BLOCKING` | cdnjs reports a prerelease as latest while a stable release exists, and npm's own `latest` tag isn't that prerelease |
| `IGNORED_BY_CONFIG` | upstream latest stable matches `ignoreVersions` |
| `UP_TO_DATE` | no stable release is missing (gaps over a year old, below cdnjs latest, are only listed) |
| `QUEUE_LAG` | every missing release is younger than 72 h |
| `SKIPPED_OLDER_RELEASE` | every missing release was published before a version cdnjs already has |
| `UNKNOWN` | lagging but no rule matched; needs a human |

## 7. Evaluation

1. Fixtures from real issues: for each case in §1 (and more from the
   "Update Request" label), a fixture of the versions and config at the time,
   plus the cause the maintainers confirmed. The classifier must agree, or
   return `UNKNOWN` when the cause can't be seen from outside (mermaid's file
   limit).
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

## 10. Cost limits

The Worker runs on Workers Paid, where usage above the included amounts is
billed. Normal use is far below those amounts; the risk is a bug or abuse.

- Per invocation: `limits.cpu_ms` = 10 s and `limits.subrequests` = 1,000 in
  `wrangler.jsonc`.
- Per run: a hard cap on alarms, batches and retries. Hitting a cap ends the
  run with an error; it never schedules more work. Each cap has a test.
- One run per day. The coordinator refuses to start a second run for a date
  that already has one, even if the cron fires twice.
- Public routes (`/`, `/api/*`, `/mcp`) only read stored results and are
  cached. No public route starts work or calls an upstream API.
- Logs: one summary line per run plus errors, not one line per library.
- Before deploying a step that adds work on Cloudflare, estimate its monthly
  usage against the included amounts.
- Account side: a spending limit on Workers and on Durable Objects
  (Billing > Spend Management), plus a budget alert.

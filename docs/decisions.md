# Decisions

## 1. `@cloudflare/vitest-plugin` instead of `@cloudflare/vitest-pool-workers`

The pool-workers package is deprecated on npm and was renamed to
`@cloudflare/vitest-plugin`, which is what the Cloudflare testing docs use now.
No reason to start on a package that won't get fixes.

## 2. Vitest 5

The plugin supports Vitest 4.1+ and 5. Installing Vitest 4 crashed npm 10.9's
peer resolver (`Cannot read properties of null (reading 'edgesOut')`), Vitest 5
installed cleanly, so I went with 5.

## 3. TypeScript 6.0 instead of 7.0

TypeScript 7 is the current release, but typescript-eslint 8.74 only supports
`<6.1`. I want type-aware linting, so TS stays on 6.0 until that changes.

## 4. `wrangler.jsonc` and `wrangler types`

Both are what the Cloudflare docs recommend for new Workers (some newer
Wrangler features are JSON-only). Generated types match the real bindings and
the compatibility date, which `@cloudflare/workers-types` can't do.
`worker-configuration.d.ts` is committed, and `npm run typecheck` runs
`wrangler types --check` so CI fails if the config changes and the types
aren't regenerated.

## 5. Lint: typescript-eslint `strictTypeChecked`

Catches things like floating promises and unsafe `any` access.
`no-explicit-any` is an error, so an `any` needs an
`eslint-disable-next-line ... -- reason` comment. Nothing enforces the reason
text itself (that would need another plugin); I check it in review.

## 6. Cron and compatibility date

`0 6 * * *`: once a day, at a fixed time so runs are easy to compare.
`compatibility_date` is 2026-11-29, the newest date the installed workerd
supports; a later date makes local dev and tests complain.

## 7. `npm audit` warning on `ws`

`npm audit` flags `ws` (GHSA-37g9-w4hg-h9qr) through miniflare, which wrangler
and the Vitest plugin use. It only runs in local tooling, not in the deployed
Worker, and the suggested fix downgrades the plugin to 0.0.0. Left as is until
wrangler ships an update.

## 8. Fixtures only from confirmed causes

Of the six issues first listed in the spec, three have a cause confirmed by a
maintainer or by npm itself (canvasXpress, codemirror, mermaid). The other
three were closed with no cause, or the problem was upstream. Testing against a
guessed cause would only test my guess, so those three aren't fixtures.

The codemirror and mermaid fixtures use real version lists fetched on
2026-12-03, cut back to the date of the issue. Mermaid's earlier state is
rebuilt by also removing the versions the thread says were missing then. The
canvasXpress fixture only has the versions named in the thread. Each fixture
says how it was built in its `notes` field.

## 9. "cdnjs latest" is what the API reports, not computed

api.cdnjs.com returns `version: "12.4.1"` for mermaid while `13.0.0-alpha.4`
is also on cdnjs, so the API's latest is the highest *stable* version. The
classifier takes that field as input instead of recomputing it. Side effect:
`PRERELEASE_BLOCKING` (cdnjs reporting a prerelease as latest) can only happen
for a library with no stable release on cdnjs. I kept the rule, with synthetic
tests, but have no real case for it.

## 10. Own semver comparison instead of the `semver` package

The rule that matters is cdnjs's: anything that isn't 3-part semver sorts below
every valid version (canvasXpress). `semver` would need options and wrappers to
behave like that, and it's an extra dependency. The comparison is ~90 lines in
`src/classify/semver.ts`, tested against the precedence examples in the semver
spec.

## 11. Rule order

1. `SOURCE_BROKEN`: with no upstream there's nothing to compare against.
2. `MISTAGGED_VERSION`: a bad latest makes cdnjs look ahead of upstream, which
   would otherwise read as up to date (codemirror).
3. `NON_SEMVER_UPSTREAM`: for git sources there's no `latest` tag, so the
   newest valid semver tag would also look up to date (canvasXpress).
4. `PRERELEASE_BLOCKING`: also about the reported latest being wrong.
5. `IGNORED_BY_CONFIG`, then `UP_TO_DATE`: the config is a deliberate choice,
   so it's reported before saying everything is fine.
6. `QUEUE_LAG`, then `SKIPPED_OLDER_RELEASE`: only for releases older than 72 h.
7. `UNKNOWN` otherwise.

Rules 1 to 4 look at what cdnjs reports as latest; rules 5 to 7 look at which
stable releases are missing. A release only counts as missing if it's above the
oldest version cdnjs has, so history from before the library was added isn't
flagged. Deprecated releases and prereleases don't count as missing.

`SKIPPED_OLDER_RELEASE` is medium confidence: it rests on one comment
describing the bot, and it says why a release was skipped, not that the bot
still behaves that way. When only some missing releases fit it, the result is
`UNKNOWN`, with the ones that fit listed as evidence (mermaid on 2026-09-26,
where the real cause was the file limit).

## 12. `ignoreVersions` read as full-string regex (replaced by 15)

Configs have entries like `"0.0.4[3-6]"` (Turf.js), which works as a regex or
a glob. I treat each entry as an anchored regex, and as a literal string if it
isn't a valid regex. Still to check against the bot's code or with the
maintainers before relying on `IGNORED_BY_CONFIG` results.

## 13. Old gaps don't count as stuck

Running the classifier on mermaid's real data from 2026-12-03 gave
`SKIPPED_OLDER_RELEASE`, even though cdnjs and npm both have 12.4.1 as latest.
The only missing release was 8.4.5, from January 2020. Over all of cdnjs, gaps
like that would fill the "stuck" list with libraries nobody needs to look at.

Options: (a) ignore every missing release below cdnjs latest; (b) ignore only
the old ones. (a) would also hide mermaid's 11.16.x, which users did ask for
(cdnjs#14263). So (b): a missing release below cdnjs latest and published more
than a year ago is listed in the evidence but doesn't affect the category.

The one-year cut-off is a guess. To revisit with the precision check on live
data (SPEC §7).

## 14. Workers Paid, with limits

Measured locally: unpacking the packages tarball and parsing its 6,269 configs
takes 22-37 ms of CPU. The Free plan allows 10 ms and 50 subrequests per
invocation, and a daily run needs about 12,000 requests. Fitting that into Free
would mean splitting the work into tiny pieces and storing state in between, so
the project runs on Workers Paid ($5/month).

Usage above the included amounts is billed, so the limits in SPEC §10 come
first. `cpu_ms` is 10 s (Paid default 30 s): enough for a batch, short enough
to cut off a runaway loop. `subrequests` is 1,000 (Paid default 10,000) for
the same reason. Preview URLs are off since nothing uses them. The account also
has a spending limit, which blocks Workers once reached; for a tool that runs
once a day, being down until the next month is better than an open-ended bill.

Not confirmed in the docs: whether `limits.cpu_ms` also applies to Durable
Object alarms. The per-run caps in code don't depend on it.

## 15. `ignoreVersions` entries are globs

Reading all 252 `ignoreVersions` entries in cdnjs/packages settled entry 12:
107 use glob syntax (`*-alpha*`, `0.[0-7].*`, `*-*`). As regexes most of them
were invalid and fell back to a literal match, so they never matched anything.
Now each entry is converted to an anchored regex: `*` and `?` as wildcards,
`[...]` and `[!...]` as character classes, everything else literal (so
`1.0.0+20131229` keeps its `+`). All 252 real entries convert. Still not
confirmed which glob library the bot uses; extglob or brace syntax would
behave differently, but no current entry uses it.

## 16. HTTP: injected fetch, a subrequest budget, no jitter

Every source takes an `HttpClient` with its own `fetch`, so tests pass a fake
one instead of adding a mocking library (the plugin docs point to
`@msw/cloudflare`). Each attempt, retries included, takes one unit from a
`SubrequestBudget` and throws once it's used up (SPEC §10).

Retries: 429 and 5xx, up to 3, waiting 0.5 s, 1 s, 2 s. `Retry-After` is
honoured in its seconds form only, since the date form needs the clock; a
`Retry-After` above 30 s ends the request instead of holding the invocation.
No jitter: there's a single coordinator, so no crowd of clients to spread out.

## 17. Packages tarball: own tar reader, ETag, size cap

`DecompressionStream("gzip")` handles the gzip layer. The tar format codeload
produces is simple (ustar headers, a pax global header with the commit id,
paths under 100 characters), so `src/packages/tar.ts` reads it in about 100
lines instead of adding a dependency. It checks header checksums and also
handles pax and GNU long names in case a long path ever appears.

codeload answers `If-None-Match` with 304, so the coordinator keeps the ETag
and an unchanged repo costs one request and no body. Decompression stops past
64 MB (the tar is 9.7 MB; Workers have 128 MB per isolate).

Measured against the real tarball: 5,925 configs with `autoupdate`, 347
without, no parse errors.

## 18. A library is keyed by its config's `name`, case-sensitive

The cdnjs API looks libraries up by the `name` field, not the file name
(`packages/h/halfmoon.json` is `Halfmoon`; `/libraries/halfmoon` is a 404).
11 configs have a name that differs from the file name, and three pairs differ
only in case and are different libraries: `Sortable` (rubaxa) and `sortable`
(HubSpot), `SimpleLightbox` and `simplelightbox`, `jquery-scrollTo` and
`jquery-scrollto`. Anything that stores libraries must compare names
case-sensitively.

This is also why a first count on macOS gave 5,922 instead of 5,925: extracting
the tarball on a case-insensitive filesystem overwrote one file of each pair.

## 19. Package fixtures as one JSON file, tars built in tests

The real configs used in tests live in `test/fixtures/packages/configs.json`
(path to config), since `Sortable.json` and `sortable.json` can't sit in the
same folder on macOS. Tests build the tar with a small writer in
`test/helpers/tar.ts` and gzip it with `CompressionStream`. The Vitest plugin
docs don't say how to load binary fixture files, and this avoids the question.

## 20. Git tags from GitHub GraphQL, with a token

The REST tags API returns names but no dates, and without dates `QUEUE_LAG`
and `SKIPPED_OLDER_RELEASE` can't work for the 1,561 git-sourced libraries
(26%). Getting the date per tag over REST would be one request per tag.
GraphQL returns the 100 most recent tags with their commit (or tagger) dates
in one query, about 1 point of the 5,000 points/hour a token gets.

It needs a token: a fine-grained one with no permissions, which can read
public repositories. Locally it lives in `.dev.vars` (ignored); in production
it will be a Worker secret. Types are generated from `.dev.vars.example`, so
the generated `Env` is the same with or without a local `.dev.vars` (CI has
none).

Recorded behaviour: GraphQL follows renamed repositories (`rubaxa/Sortable`
answers as `SortableJS/Sortable`), and a missing repo is a `NOT_FOUND` error
with HTTP 200. Of all git targets, one isn't on GitHub (Apache); it fails with
`UnsupportedSourceError` and shows up as an error, not a diagnosis.

Only the latest 100 tags are read. A missing release older than that would be
over a year old in almost every repo, and those gaps aren't counted (entry 13).

## 21. Tag names: drop a leading `v`

`v1.2.3` becomes `1.2.3`, only when the `v` is followed by a digit. If both
exist, the most recent one wins. Not confirmed that the cdnjs bot does the
same; to check on the first real run by comparing tag names with the versions
cdnjs has. None of the three recorded repos uses `v` tags.

## 22. npm: full packument with ETag; "deprecated" means latest is

The abbreviated packument has no `time`, so the full one is needed: 445 KB of
JSON on average over a random sample of 25 cdnjs packages, 5.4 MB at most.
The registry answers `If-None-Match` with 304, so after the first run only
packages that changed are downloaded. Only versions, publish times,
deprecations and `latest` are kept.

npm has no package-level deprecation field (deprecating a package deprecates
each version). A package counts as deprecated when its `latest` version is.
An empty `deprecated` string is npm's way of undeprecating and is ignored.

## 23. cdnjs API: one request per library

`/libraries?fields=...` lists only 4,685 libraries (configs with
`excludeFromSearch` are left out) and doesn't return version lists, so it
can't replace per-library requests. Each response is small and cached by
Cloudflare for 6 hours; the API has no ETag and publishes no rate limit.
A 404 means the config exists but cdnjs has no version of it yet.

## 24. A Durable Object coordinates the run, not Queues or D1

SPEC §5 asks for this one. The daily run is about 120 batches that must not
overlap, must stop at hard caps, and must know where they left off.

- **Queues** spread messages over many consumer invocations in parallel. That
  is what we don't want: every invocation is a new place where caps have to be
  enforced and counted, and the delivery order and retries are the queue's,
  not ours. It also bills per operation on top of the Workers that consume it.
- **D1** would hold the results fine, but something still has to schedule the
  batches and hold the run's state; with D1 that would be cron plus a table
  used as a lock.
- **One Durable Object** is a single place with strongly consistent state
  (its own SQLite), a single alarm at a time (so batches never overlap), and
  `alarm()` runs that are each a new invocation with fresh CPU and subrequest
  limits. Caps are plain counters in one table.

The cost is that the run is sequential, about 20 minutes a day, which is fine
for a daily report.

## 25. Run logic outside the Durable Object; check never throws

`src/run/` holds the work of one batch with its dependencies passed in (fetch,
budget, time, token, ETag cache). The Durable Object only adds storage and
scheduling, so the logic is tested without it.

`checkLibrary` never throws. Every failure becomes a result with a source and
an error class (`http_4xx`, `http_5xx`, `rate_limited`, `timeout`, `network`,
`invalid_response`, `unsupported_source`, `no_token`, `internal`), which is
what SPEC §8 asks to log and count. Running out of budget isn't an error: the
library is "deferred" and goes back in the queue for the next batch.

A library that cdnjs answers 404 for is classified with an empty version list
(`UNKNOWN`, "cdnjs lists no versions"): its config exists but nothing was ever
published, which is worth seeing in the report.

## 26. Six requests in flight, enforced in the fetch wrapper

Workers allow 6 simultaneous outgoing connections per invocation. A batch runs
6 workers, each checking one library at a time with up to two requests, so the
`fetch` given to the sources is wrapped in a small semaphore that never lets
more than 6 run. The test checks the peak, not just the result.

## 27. Coordinator storage: one SQLite database, results per date

The coordinator keeps `runs` (one row per date, with counters), `libraries`
(the configs from the last tarball), `results` (one row per library per date,
kept 30 days), `upstream_cache` (npm ETag plus the extracted data) and `meta`
(the tarball ETag and commit). Keys are TEXT with SQLite's default BINARY
collation, so names stay case-sensitive (entry 18); a test checks the
`Sortable`/`sortable` pair.

A batch picks the next libraries that have no result for the date yet, so a
deferred library is simply picked up again and nothing needs a cursor.

The class is declared with `exports` in `wrangler.jsonc` (the current docs'
recommendation) rather than `migrations`. Once deployed, a Worker can't go
back from `exports` to `migrations`.

## 28. alarm() never throws; caps end the run

The platform retries an alarm whose handler throws, up to 6 times with
backoff. That would be work the caps don't see, so `alarm()` catches
everything and marks the run `failed` with the reason. A run also fails, and
deletes its alarm, when it reaches 300 alarms, 25,000 subrequests, or 3
batches in a row with no progress. A normal run is about 120 alarms and 12,000
subrequests. Each batch gets at most 400 subrequests, never more than what's
left of the run's cap.

Only one run per date, and none while another is running. The run is named
after the day the cron was due (`scheduledTime`), not the day it ran.

## 29. Test seams on the Durable Object

`fetcher`, `clock`, `githubToken`, `sleep` and `limits` are plain properties
that tests replace through `runInDurableObject`. Tests set the clock to 2099
so alarms are always in the future and never fire on their own; each alarm is
run with `runDurableObjectAlarm`, which keeps the tests deterministic.

## 30. HTML report: server-rendered, escaped, no scripts

`GET /` is a plain HTML page built from the latest finished run (or the one in
progress, marked partial): counts per category, then the libraries that aren't
up to date with both versions and the first line of evidence, up to 200 rows.
The full lists stay in the JSON API. The health check moved to `/api/health`.

Library names come from cdnjs/packages and evidence quotes npm deprecation
messages, so everything is escaped, with a test that uses a `<script>` name.
The page sends `Content-Security-Policy: default-src 'none'` (inline styles
only) as a second line of defence. No JavaScript, no external assets.

Not used yet: the Cache API. The docs don't confirm it works on a
`workers.dev`-only Worker, so responses rely on `Cache-Control: max-age=300`
and the account spend limit for now. To revisit with a custom domain.

## 31. Configs that share a name: keep one, report the rest

The first real run (2026-12-03, 17:30 UTC) failed in the load phase after one
request: `UNIQUE constraint failed: libraries.name`. cdnjs/packages has four
names used by two configs each: `angular-morris`, `css-social-buttons`
(`c/css-social-buttons.json` and `z/zocial.json`), `file-uploader` and
`jquery.nicescroll`. Each pair has the same source and target; only one pair
differs, in `fileMap`, which the classifier doesn't read.

Since cdnjs identifies a library by name, each pair is one library. The parser
keeps the config whose file is named after the library (else the first by
path) and lists the others in `duplicates`; the run's note says how many were
skipped. The caps did their job: the failure cost one subrequest and nothing
was retried.

## 32. A failed run can start again on the same date

"One run per date" stays for finished runs. A failed run's date can be started
again, which clears its partial results. Only the cron calls `startRun`, so
this never loops on its own. Used once, with a temporary second cron at
18:30 UTC, to rerun 2026-12-03 after the fix above.

## 33. npm documents over 8 MB: use the abbreviated one

The rerun of 2026-12-03 stopped at 3,250 of 5,921 libraries. One library in
the next batch, handsontable, has a 69 MB npm document (5 MB gzipped); parsing
it doesn't fit in a 128 MB isolate, so every attempt at that batch died before
saving. The random sample in entry 22 had a maximum of 5.4 MB, which is why
this wasn't caught earlier.

Now a body is read with a cap (8 MB). Past it, the abbreviated document is
used instead (4 MB for handsontable): it has versions, deprecations and
`latest`, but no publish times, so only the time-based rules can't apply. The
evidence says so. If even that is over the cap, the library is an error with
class `too_large`. The ETag of an abbreviated read isn't cached, so the next
day tries the full document again.

## 34. A batch that kills the isolate is isolated, not retried blindly

An out-of-memory or CPU kill can't be caught: the platform retries the alarm
a few times and then gives up, which left the run "running" with no alarm.

Before any request, a batch saves the names it is about to check
(`runs.inflight`), and clears them when it saves its results. If an alarm finds
`inflight` still set, the previous attempt died: those libraries become
suspects and are checked one per alarm. A suspect that dies on its own is
saved as an error with class `crashed`, and the run moves on. One crash costs
at most one platform retry.

## 35. Stalled runs are recovered by the next cron

A run that is still `running` but made no progress for 3 hours is marked
`failed` ("stalled") when the next run starts, instead of blocking every run
after it. Progress is `runs.updated_at`, set by each alarm. New columns are
added to the existing production table by `migrate()`, which tries each
`ALTER TABLE` and ignores only "duplicate column".

## 36. What the first full run taught the rules

The first complete run (2026-12-03, 22:00 UTC, 12 minutes, 11,857
subrequests) flagged 372 of 5,921 libraries. Looking at the categories before
any manual check showed two rules with a design flaw:

- `SOURCE_BROKEN` included every deprecated npm package: 181 of its 233
  results, and 171 of those already had their last version on cdnjs. A
  deprecated package isn't stuck. Deprecation is now a line of evidence on
  whatever the other rules find, and the "a cdnjs latest that's deprecated
  upstream is mistagged" rule only applies when the package itself isn't
  deprecated (otherwise every version is).
- `PRERELEASE_BLOCKING` fired when npm's own `latest` tag points at a
  prerelease (awesome-qr, brain.js): cdnjs was following npm. Entry 9 also
  turns out to be wrong in practice: the cdnjs API does report a prerelease as
  latest in these cases.

Rechecking the 261 affected npm libraries live with the new rules: 178 moved
from `SOURCE_BROKEN` to `UP_TO_DATE`, 4 from `PRERELEASE_BLOCKING` to
`UP_TO_DATE`, 3 from `SOURCE_BROKEN` to `MISTAGGED_VERSION`; the rest kept
their category. Both cases are now fixtures (`6to5`, `awesome-qr`).

These fixes come from reading categories, not from the precision check in
SPEC §7, which is still to do on the run after this change.

## 37. Rule changes from the first evaluation

The evaluation (docs/evaluation.md) found 23 of 30 flagged libraries really
stuck, but the cause was right for only 10. Changes, each with tests built
from the evaluated rows:

- **`FILEMAP_NO_MATCH`, first form.** The most common real cause (10 of 23)
  was a `fileMap` that matches nothing in newer releases. One form is cheap to
  see: cdnjs lists a stable version above the one it serves, and that version
  has no files. When a library has a stable version above cdnjs latest, the
  check asks the cdnjs API for that version's files (one request; about 3% of
  libraries, roughly 180 requests a run). The classifier gets the result as
  `cdnjs.emptyVersions` and stays pure. It runs before the rules about what
  cdnjs serves as latest. The other form, versions that never reach cdnjs
  because the files aren't there, needs upstream file lists and is a separate
  step.
- **`MISTAGGED_VERSION` only with proof of a mistake**: a release deprecated
  upstream that ranks above npm's `latest`. A deprecation on an older version
  is usually a rename notice (nlp_compromise).
- **`AHEAD_OF_UPSTREAM_LATEST`** for cdnjs serving a stable line above npm's
  `latest` without a deprecation: a stub major (carbon-components), a `next`
  line never promoted (cosmicjs), a version npm never had (tablefilter). These
  were half-right as `MISTAGGED_VERSION`; they're real, but not mistakes.
- **`NON_SEMVER_UPSTREAM` ignores tags that only look like versions**: bare
  numbers (`4`, `895091`), dates (`2014-12-13`), prereleases without a hyphen
  (`0.5.0rc1`), and tags published before the version cdnjs serves (`1.05`).
  4 of its 5 evaluated rows were false positives for these reasons;
  canvasXpress (the original case) still matches.
- **`SOURCE_BROKEN` says "unpublished on <date>"** when npm records it, instead
  of "not found".

Not changed: `SOURCE_BROKEN` still flags projects that simply stopped (3 of 12
rows). Telling a renamed project from a dead one needs a successor to look for,
which the data doesn't give.

These rules were tuned on the evaluated sample, so their precision has to be
measured again on a new sample from a later run, not on the same 30.

## 38. Checking upstream files for unexplained gaps, with picomatch

The other form of `FILEMAP_NO_MATCH`: the new release never reaches cdnjs at
all because the files the config asks for aren't in it (all 6 `UNKNOWN` rows
in the evaluation: `dist/` gone in psd.js and unicorn.js, no built file in
hammer.js tags, a renamed project in font-linux...).

Only for libraries still `UNKNOWN` or `SKIPPED_OLDER_RELEASE` after the rules
(about 85 a day), the check lists the files of the newest missing release:
for git, the REST trees API on the tag (one request, two if the tag has no
`v`); for npm, the package tarball (capped at 32 MB decompressed, read with the
existing tar reader). If no file matches the fileMap, the result is
`FILEMAP_NO_MATCH` with the file count and the patterns as evidence. A
truncated tree (very large repos) proves nothing and is ignored. Any failure
in this lookup leaves the diagnosis as it was: it's extra evidence, not a
requirement. Cost: about 85 to 170 requests and a few MB of tarballs a run.

Matching needs real glob support: across the 9,586 fileMap patterns in
cdnjs/packages, 2,047 use `@(...)`, 377 `!(...)`, 366 `+(...)`, 209 `?(...)`,
some nested (`!(*+(demo|test)*).js`), plus brace sets. Writing that by hand
risks getting negation wrong, so this adds the first runtime dependency:
picomatch (MIT, no dependencies of its own; its one use of `process` is
guarded, and the `picomatch/posix` entry skips Windows handling). The bundle
grew from 63 to 127 KiB. Types are a small local declaration instead of
`@types/picomatch`. A test compiles all 3,680 distinct real patterns.

Unknown: which glob library the cdnjs bot uses. Rare patterns may be read
differently, so this is evidence for a human, as everything else here is.

## 39. A suggested fix per diagnosis, and successors for vanished packages

A diagnosis now carries at most one `suggestion`: a config change a
maintainer could copy into a cdnjs/packages PR. The tool still never opens
anything itself.

- `MISTAGGED_VERSION`: add the version to `autoupdate.ignoreVersions` (files
  already published stay). For codemirror this is exactly what the person who
  opened cdnjs/packages#2302 proposed.
- `FILEMAP_NO_MATCH`: update the fileMap for the files in the newest missing
  version, naming the patterns that match nothing; or, when a deprecation
  names a new package, point `autoupdate.target` at it.
- `SOURCE_BROKEN`: point `autoupdate.target` at the successor, when one is
  found.
- `NON_SEMVER_UPSTREAM`, `SKIPPED_OLDER_RELEASE`, `IGNORED_BY_CONFIG`: what to
  ask upstream or the maintainers. `AHEAD_OF_UPSTREAM_LATEST`: the new package,
  if a deprecation names one. Others: none, rather than a vague one.

Successors come from two places, both cheap:

- deprecation messages that name a package ("renamed to 'compromise'",
  "is now 'babel'", an npmjs.com/package link), parsed in the pure classifier;
- for an npm package that is gone, one request for the likely scoped name
  (`tsparticles-path-polygon` -> `@tsparticles/path-polygon`). This finds all 9
  tsparticles rows of the evaluation, which were the bulk of `SOURCE_BROKEN`.
  About 50 libraries a run, one request each.

The suggestion is stored in a new `results.suggestion` column (added to the
existing table by `migrate()`), returned by the API and shown under the
evidence on the HTML page, escaped like everything else.

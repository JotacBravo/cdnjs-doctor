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

## 12. `ignoreVersions` read as full-string regex (to confirm)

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

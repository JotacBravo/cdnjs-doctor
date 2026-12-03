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

# Evaluation

SPEC §7, step 2: check by hand a random sample of 30 libraries flagged as
stuck, and report precision overall and per category.

## Method

- Run: 2026-12-04 (06:00 UTC), after the rule fixes in decisions.md entry 36.
- Population: the 190 libraries that run flagged (every category except
  `UP_TO_DATE`; the 5 errors are not diagnoses and are left out).
- Sample: 30 drawn with `scripts/evaluation_sample.py` (seed 20261204, names
  sorted by byte order first), so the same run always gives the same sample.
  It is a plain random sample, so small categories get few or no rows:
  per-category numbers below are indicative only.
- Each library is checked by hand against npm or GitHub, the cdnjs page and
  its config in cdnjs/packages, on 2026-12-04.

## Two questions per library

1. **Stuck?** Does cdnjs lack a release it should have, or report a wrong
   latest version? `yes` / `no`. A project that moved to a new package or
   repository counts as stuck when its successor isn't on cdnjs (the config
   should follow it); a project that simply stopped doesn't. This rule was made
   explicit during the check (at row 13) and applied to every row, including
   row 3, which was changed from `no` to `yes`.
2. **Cause right?** Is the category the real reason? `yes` / `no` /
   `partly`. Only asked when the answer to 1 is `yes`.

Precision = libraries where 1 is `yes`, over 30. Cause accuracy = libraries
where 2 is `yes`, over those where 1 is `yes`.

## How to check each category

- `SOURCE_BROKEN`: open the npm or GitHub link. The cause is right if the
  package or repository really is gone (404, or unpublished). It is stuck only
  if the project continues somewhere else that cdnjs doesn't follow.
- `MISTAGGED_VERSION`: compare the version cdnjs calls latest with the npm
  versions tab. Right if that version is deprecated as a mistake, or is ahead
  of the real line (npm's `latest` tag) because of a bad publish.
- `NON_SEMVER_UPSTREAM`: in the tags list, are the newest releases named
  without three numbers (like `67.5`)? Right if those are the releases cdnjs
  ranks below an older one.
- `SKIPPED_OLDER_RELEASE`: is the missing version older (by publish date) than
  a version cdnjs already has? Right if so and it's still missing on cdnjs.
- `UNKNOWN`: only question 1 applies; note anything that hints at a cause
  (files not in `fileMap`, a renamed package, etc.).

## Sample

| # | Library | Category | cdnjs → upstream | Evidence (first line) | Links | Stuck? | Cause right? | Notes |
|---|---|---|---|---|---|---|---|---|
| 1 | carbon-components | `MISTAGGED_VERSION` | 11.66.1 → 10.58.15 | cdnjs latest is 11.66.1, above npm's latest tag 10.58.15 | [cdnjs](https://cdnjs.com/libraries/carbon-components) · [npm](https://www.npmjs.com/package/carbon-components?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/c/carbon-components.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/carbon-components) | yes | partly | v11 on npm is a stub (only postinstall.js); IBM keeps "latest" on 10.x on purpose. cdnjs shows 11.66.1 as latest with 2 useless files. |
| 2 | cosmicjs | `MISTAGGED_VERSION` | 5.0.5 → 4.3.7 | cdnjs latest is 5.0.5, above npm's latest tag 4.3.7 | [cdnjs](https://cdnjs.com/libraries/cosmicjs) · [npm](https://www.npmjs.com/package/cosmicjs?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/c/cosmicjs.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/cosmicjs) | yes | partly | 5.x was only ever tagged "next" (Jan 2023); 4.3.7 (Apr 2023) is npm's latest. Whole package deprecated in favour of @cosmicjs/sdk. |
| 3 | nlp_compromise | `MISTAGGED_VERSION` | 6.5.5 → 7.0.0 | cdnjs latest is 6.5.5, which is deprecated upstream: "nlp_compromise has been renamed to 'compromise', please update" | [cdnjs](https://cdnjs.com/libraries/nlp_compromise) · [npm](https://www.npmjs.com/package/nlp_compromise?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/n/nlp_compromise.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/nlp_compromise) | yes | no | Renamed to "compromise", which isn't on cdnjs, so the library is stuck; the real cause is the rename, not a mistag (6.5.5's deprecation is a rename notice). 7.0.0 is on cdnjs with 0 files (fileMap builds/** matches nothing). |
| 4 | tablefilter | `MISTAGGED_VERSION` | 2.5.0 → 0.7.17 | cdnjs latest is 2.5.0, above npm's latest tag 0.7.17 | [cdnjs](https://cdnjs.com/libraries/tablefilter) · [npm](https://www.npmjs.com/package/tablefilter?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tablefilter.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tablefilter) | yes | yes | 2.5.0 isn't on npm (legacy, pre-npm). It outranks the active 0.7.x line, which cdnjs has in full. |
| 5 | alertify.js | `NON_SEMVER_UPSTREAM` | 0.3.11 → 0.3.11 | upstream has releases that are not 3-part semver and look newer than 0.3.11: 0.5.0rc1, 0.4.0rc1 | [cdnjs](https://cdnjs.com/libraries/alertify.js) · [tags](https://github.com/fabien-d/alertify.js/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/a/alertify.js.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/alertify.js) | no |  | 0.5.0rc1/0.4.0rc1 are prereleases written without a hyphen. Last stable is 0.3.11, which cdnjs serves. Project inactive since 2014. |
| 6 | classlist | `NON_SEMVER_UPSTREAM` | 1.2.20180112 → 1.2.201711092 | upstream has releases that are not 3-part semver and look newer than 1.2.20180112: 2014-12-13, 2014-07-23 | [cdnjs](https://cdnjs.com/libraries/classlist) · [tags](https://github.com/eligrey/classList.js/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/c/classlist.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/classlist) | no |  | "2014-12-13"-style tags are old dates, not versions. cdnjs latest 1.2.20180112 matches upstream. (Tag 1.2.201711092 has a typo and sorts first in cdnjs's list, but isn't served as latest.) |
| 7 | PKI.js | `NON_SEMVER_UPSTREAM` | 1.2.1 → 4.0.1 | upstream has releases that are not 3-part semver and look newer than 1.2.1: 4, 3 | [cdnjs](https://cdnjs.com/libraries/PKI.js) · [tags](https://github.com/GlobalSign/PKI.js/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/p/PKI.js.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/PKI.js) | yes | no | Real cause: fileMap basePath "org/pkijs" matches nothing since v2, so cdnjs has 2.x/3.x with 0 files and serves 1.2.1. Also missing 3.3+ and 4.x. "v3"/"v4" tags are aliases, not new releases. |
| 8 | vtt.js | `NON_SEMVER_UPSTREAM` | 0.13.0 → 0.13.0 | upstream has releases that are not 3-part semver and look newer than 0.13.0: 895091 | [cdnjs](https://cdnjs.com/libraries/vtt.js) · [tags](https://github.com/mozilla/vtt.js/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/v/vtt.js.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/vtt.js) | no |  | Last release v0.13.0 (2016), served by cdnjs. "895091" is a stray tag, not a version. |
| 9 | zoomooz | `NON_SEMVER_UPSTREAM` | 1.1.6 → 1.1.6 | upstream has releases that are not 3-part semver and look newer than 1.1.6: 1.05 | [cdnjs](https://cdnjs.com/libraries/zoomooz) · [tags](https://github.com/jaukia/zoomooz/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/z/zoomooz.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/zoomooz) | no |  | "v1.05" (Feb 2013) predates 1.1.0. cdnjs latest 1.1.6 matches upstream. |
| 10 | modernizr | `SKIPPED_OLDER_RELEASE` | 2.8.3 → 4.0.0-alpha | 3.9.1 (published 2020-02-17) is missing, but cdnjs has 3.10.0, published later on 2020-04-07 | [cdnjs](https://cdnjs.com/libraries/modernizr) · [tags](https://github.com/Modernizr/Modernizr/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/m/modernizr.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/modernizr) | yes | no | cdnjs has 3.10.0–3.13.1 with 0 files and serves 2.8.3. fileMap "modernizr.js" matches nothing since v3 (no prebuilt file). Skipped 3.0–3.9.1 is secondary. |
| 11 | pnp-config-store | `SKIPPED_OLDER_RELEASE` | 1.3.11 → 2.15.0 | 2.0.3 (published 2020-02-14) is missing, but cdnjs has 1.3.10, published later on 2020-02-14 | [cdnjs](https://cdnjs.com/libraries/pnp-config-store) · [npm](https://www.npmjs.com/package/@pnp/config-store?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/p/pnp-config-store.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/pnp-config-store) | yes | no | cdnjs has 2.0.4–2.15.0 with 0 files and serves 1.3.11. 2.x build layout no longer matches the fileMap. Missing 2.0.0–2.0.3 is secondary. |
| 12 | tauCharts | `SKIPPED_OLDER_RELEASE` | 1.2.2 → 2.8.0 | 2.6.1 (published 2018-09-08) is missing, but cdnjs has 2.6.2, published later on 2018-09-20 | [cdnjs](https://cdnjs.com/libraries/tauCharts) · [tags](https://github.com/TargetProcess/tauCharts/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tauCharts.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tauCharts) | yes | no | cdnjs has 2.6.2–2.8.0 with 0 files and serves 1.2.2. Listed in cdnjs/packages#302 (no files matched). |
| 13 | flexiblegs-css | `SOURCE_BROKEN` | 5.6.0 → none | npm target "flexiblegs-css" was not found upstream | [cdnjs](https://cdnjs.com/libraries/flexiblegs-css) · [npm](https://www.npmjs.com/package/flexiblegs-css?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/f/flexiblegs-css.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/flexiblegs-css) | no |  | Unpublished from npm (Jan 2024); repo archived, last tag 5.6.0 = cdnjs. Source correctly detected as broken, nothing to update. |
| 14 | simple-gallery-js | `SOURCE_BROKEN` | 1.0.3 → none | npm target "simpleGallery.js" was not found upstream | [cdnjs](https://cdnjs.com/libraries/simple-gallery-js) · [npm](https://www.npmjs.com/package/simpleGallery.js?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/s/simple-gallery-js.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/simple-gallery-js) | no |  | npm package gone; repo inactive since 2016, no newer release. Source correctly detected as broken, nothing to update. |
| 15 | tsparticles-editor | `SOURCE_BROKEN` | 2.12.0 → none | npm target "tsparticles-editor" was not found upstream | [cdnjs](https://cdnjs.com/libraries/tsparticles-editor) · [npm](https://www.npmjs.com/package/tsparticles-editor?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tsparticles-editor.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tsparticles-editor) | yes | yes | Unpublished from npm; continues as @tsparticles/<name> (4.6.0; editor 3.1.1). cdnjs stuck at 2.12.0. Config needs the scoped package. |
| 16 | tsparticles-path-polygon | `SOURCE_BROKEN` | 2.12.0 → none | npm target "tsparticles-path-polygon" was not found upstream | [cdnjs](https://cdnjs.com/libraries/tsparticles-path-polygon) · [npm](https://www.npmjs.com/package/tsparticles-path-polygon?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tsparticles-path-polygon.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tsparticles-path-polygon) | yes | yes | Unpublished from npm; continues as @tsparticles/<name> (4.6.0; editor 3.1.1). cdnjs stuck at 2.12.0. Config needs the scoped package. |
| 17 | tsparticles-path-svg | `SOURCE_BROKEN` | 2.12.0 → none | npm target "tsparticles-path-svg" was not found upstream | [cdnjs](https://cdnjs.com/libraries/tsparticles-path-svg) · [npm](https://www.npmjs.com/package/tsparticles-path-svg?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tsparticles-path-svg.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tsparticles-path-svg) | yes | yes | Unpublished from npm; continues as @tsparticles/<name> (4.6.0; editor 3.1.1). cdnjs stuck at 2.12.0. Config needs the scoped package. |
| 18 | tsparticles-plugin-easing-quint | `SOURCE_BROKEN` | 2.12.0 → none | npm target "tsparticles-plugin-easing-quint" was not found upstream | [cdnjs](https://cdnjs.com/libraries/tsparticles-plugin-easing-quint) · [npm](https://www.npmjs.com/package/tsparticles-plugin-easing-quint?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tsparticles-plugin-easing-quint.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tsparticles-plugin-easing-quint) | yes | yes | Unpublished from npm; continues as @tsparticles/<name> (4.6.0; editor 3.1.1). cdnjs stuck at 2.12.0. Config needs the scoped package. |
| 19 | tsparticles-plugin-easing-sine | `SOURCE_BROKEN` | 2.12.0 → none | npm target "tsparticles-plugin-easing-sine" was not found upstream | [cdnjs](https://cdnjs.com/libraries/tsparticles-plugin-easing-sine) · [npm](https://www.npmjs.com/package/tsparticles-plugin-easing-sine?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tsparticles-plugin-easing-sine.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tsparticles-plugin-easing-sine) | yes | yes | Unpublished from npm; continues as @tsparticles/<name> (4.6.0; editor 3.1.1). cdnjs stuck at 2.12.0. Config needs the scoped package. |
| 20 | tsparticles-preset-firefly | `SOURCE_BROKEN` | 2.12.0 → none | npm target "tsparticles-preset-firefly" was not found upstream | [cdnjs](https://cdnjs.com/libraries/tsparticles-preset-firefly) · [npm](https://www.npmjs.com/package/tsparticles-preset-firefly?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tsparticles-preset-firefly.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tsparticles-preset-firefly) | yes | yes | Unpublished from npm; continues as @tsparticles/<name> (4.6.0; editor 3.1.1). cdnjs stuck at 2.12.0. Config needs the scoped package. |
| 21 | tsparticles-preset-sea-anemone | `SOURCE_BROKEN` | 2.12.0 → none | npm target "tsparticles-preset-sea-anemone" was not found upstream | [cdnjs](https://cdnjs.com/libraries/tsparticles-preset-sea-anemone) · [npm](https://www.npmjs.com/package/tsparticles-preset-sea-anemone?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tsparticles-preset-sea-anemone.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tsparticles-preset-sea-anemone) | yes | yes | Unpublished from npm; continues as @tsparticles/<name> (4.6.0; editor 3.1.1). cdnjs stuck at 2.12.0. Config needs the scoped package. |
| 22 | tsparticles-shape-rounded-polygon | `SOURCE_BROKEN` | 2.12.0 → none | npm target "tsparticles-shape-rounded-polygon" was not found upstream | [cdnjs](https://cdnjs.com/libraries/tsparticles-shape-rounded-polygon) · [npm](https://www.npmjs.com/package/tsparticles-shape-rounded-polygon?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tsparticles-shape-rounded-polygon.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tsparticles-shape-rounded-polygon) | yes | yes | Unpublished from npm; continues as @tsparticles/<name> (4.6.0; editor 3.1.1). cdnjs stuck at 2.12.0. Config needs the scoped package. |
| 23 | tsparticles-updater-orbit | `SOURCE_BROKEN` | 2.12.0 → none | npm target "tsparticles-updater-orbit" was not found upstream | [cdnjs](https://cdnjs.com/libraries/tsparticles-updater-orbit) · [npm](https://www.npmjs.com/package/tsparticles-updater-orbit?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/t/tsparticles-updater-orbit.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/tsparticles-updater-orbit) | yes | yes | Unpublished from npm; continues as @tsparticles/<name> (4.6.0; editor 3.1.1). cdnjs stuck at 2.12.0. Config needs the scoped package. |
| 24 | wewwitten-javascwipt | `SOURCE_BROKEN` | 0.1.4 → none | npm target "wewwitten-javascwipt" was not found upstream | [cdnjs](https://cdnjs.com/libraries/wewwitten-javascwipt) · [npm](https://www.npmjs.com/package/wewwitten-javascwipt?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/w/wewwitten-javascwipt.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/wewwitten-javascwipt) | no |  | Unpublished from npm (Dec 2021) and GitHub repo deleted; no successor. Source correctly detected as broken, nothing to update. |
| 25 | fingerprintjs2 | `UNKNOWN` | 2.1.5 → 5.3.0 | missing with no rule that explains it: 5.3.0, 5.2.0, 5.1.0, 5.0.1, 5.0.0 | [cdnjs](https://cdnjs.com/libraries/fingerprintjs2) · [tags](https://github.com/Valve/fingerprintjs2/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/f/fingerprintjs2.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/fingerprintjs2) | yes |  | fileMap matches nothing in v3+ (no dist/, no fingerprint2.js); repo moved to fingerprintjs/fingerprintjs. |
| 26 | font-linux | `UNKNOWN` | 0.9 → 1.4.0 | missing with no rule that explains it: 1.4.0 | [cdnjs](https://cdnjs.com/libraries/font-linux) · [tags](https://github.com/Lukas-W/font-linux/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/f/font-linux.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/font-linux) | yes |  | Project renamed to font-logos; assets/font-linux.* no longer exists. |
| 27 | hammer.js | `UNKNOWN` | 2.0.8 → 2.1.0-rc.4 | missing with no rule that explains it: 2.0.10, 2.0.9 | [cdnjs](https://cdnjs.com/libraries/hammer.js) · [tags](https://github.com/hammerjs/hammer.js/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/h/hammer.js.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/hammer.js) | yes |  | Tags 2.0.9/2.0.10 ship no built hammer*.js at the root, so the fileMap matches nothing. |
| 28 | pnp-graph | `UNKNOWN` | 1.3.11 → 4.23.0 | missing with no rule that explains it: 4.23.0, 4.22.0, 4.21.0, 4.20.0, 4.19.0 and 2 more | [cdnjs](https://cdnjs.com/libraries/pnp-graph) · [npm](https://www.npmjs.com/package/@pnp/graph?activeTab=versions) · [config](https://github.com/cdnjs/packages/blob/master/packages/p/pnp-graph.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/pnp-graph) | yes |  | @pnp/graph 2.x+ on npm has no dist/; fileMap matches nothing. Same family as pnp-config-store (row 11). |
| 29 | psd.js | `UNKNOWN` | 3.4.0 → 4.2.0 | missing with no rule that explains it: 4.2.0, 4.1.0, 4.0.0 | [cdnjs](https://cdnjs.com/libraries/psd.js) · [tags](https://github.com/meltingice/psd.js/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/p/psd.js.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/psd.js) | yes |  | v4 tags have no dist/; fileMap matches nothing. |
| 30 | unicorn.js | `UNKNOWN` | 1.0.3 → 2.1.4 | missing with no rule that explains it: 2.1.4 | [cdnjs](https://cdnjs.com/libraries/unicorn.js) · [tags](https://github.com/AlexAltea/unicorn.js/tags) · [config](https://github.com/cdnjs/packages/blob/master/packages/u/unicorn.js.json) · [result](https://cdnjs-doctor.jotacbravo.workers.dev/api/libraries/unicorn.js) | yes |  | v2.x tags have no dist/; fileMap matches nothing. |

## Results

| | Checked | Stuck | Cause (of the stuck ones) |
|---|---|---|---|
| `MISTAGGED_VERSION` | 4 | 4 | 1 yes, 2 partly, 1 no |
| `NON_SEMVER_UPSTREAM` | 5 | 1 | 0 yes, 0 partly, 1 no |
| `SKIPPED_OLDER_RELEASE` | 3 | 3 | 0 yes, 0 partly, 3 no |
| `SOURCE_BROKEN` | 12 | 9 | 9 yes, 0 partly, 0 no |
| `UNKNOWN` | 6 | 6 | no cause claimed |
| **All** | **30** | **23 (77%)** | 10 yes, 2 partly, 5 no, 6 none claimed |

- **Precision: 23 of 30 (77%).** The flagged libraries really were
  stuck in 23 cases.
- **Cause accuracy: 10 of 23** stuck libraries got the right cause, 2 partly;
  6 were `UNKNOWN` and claimed none.
- Per-category numbers come from a plain random sample and are small; read
  them as indicative.

## What the rules got wrong

- **The most common real cause isn't detected at all.** In 10 of the 23 stuck
  libraries the configured `fileMap` matches nothing in newer releases: either
  cdnjs lists those versions with 0 files and keeps serving the last version
  that had files (PKI.js, modernizr, pnp-config-store, tauCharts), or the
  versions never appear (all 6 `UNKNOWN` rows). The tool called these
  `NON_SEMVER_UPSTREAM`, `SKIPPED_OLDER_RELEASE` or `UNKNOWN`.
- **`NON_SEMVER_UPSTREAM` reads non-versions as new releases**: prereleases
  without a hyphen (`0.5.0rc1`), date tags (`2014-12-13`), aliases (`v4`),
  stray tags (`895091`), and old tags like `1.05`. 4 of its 5 rows were false
  positives.
- **`SKIPPED_OLDER_RELEASE` names a true but secondary fact.** The skipped
  versions are missing, but in all 3 rows the newer versions on cdnjs have no
  files, which matters more.
- **`MISTAGGED_VERSION` mixes two things**: real mistakes and lines that were
  abandoned or kept apart on purpose (carbon-components v11 is a stub,
  cosmicjs 5.x was only ever `next`). And a rename notice on old versions was
  read as a mistag (nlp_compromise).
- **`SOURCE_BROKEN` is right about the source every time**, but 3 of its 12
  rows were projects that simply stopped, so nothing is stuck. Separating "moved
  to a new package" from "gone" would make it more useful.

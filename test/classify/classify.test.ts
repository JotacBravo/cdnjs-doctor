import { describe, expect, it } from "vitest";
import { classify, isIgnored, QUEUE_WINDOW_MS } from "../../src/classify/classify";
import type { AutoupdateConfig, Category, CdnjsLibrary, Upstream } from "../../src/classify/types";
import canvasxpress from "../fixtures/cases/canvasxpress-non-semver.json";
import codemirror from "../fixtures/cases/codemirror-mistagged.json";
import mermaidFileLimit from "../fixtures/cases/mermaid-file-limit.json";
import mermaidSkipped from "../fixtures/cases/mermaid-skipped-older-release.json";
import mermaidUpToDate from "../fixtures/cases/mermaid-up-to-date.json";
import sixToFive from "../fixtures/cases/6to5-deprecated-up-to-date.json";
import awesomeQr from "../fixtures/cases/awesome-qr-prerelease-latest.json";
import carbon from "../fixtures/cases/carbon-components-ahead-of-npm-latest.json";
import nlpCompromise from "../fixtures/cases/nlp-compromise-renamed-empty.json";
import pnpConfigStore from "../fixtures/cases/pnp-config-store-filemap-empty.json";
import tablefilter from "../fixtures/cases/tablefilter-legacy-version.json";

/** Shape of test/fixtures/cases/*.json: dates as ISO strings, like the sources. */
interface Case {
  library: string;
  source: string;
  now: string;
  config: AutoupdateConfig;
  cdnjs: CdnjsLibrary;
  upstream: {
    found: boolean;
    latest?: string;
    deprecated?: string;
    versions?: { version: string; publishedAt?: string; deprecated?: string }[];
  };
  expected: string;
}

function run(c: Case) {
  const upstream: Upstream = c.upstream.found
    ? {
        found: true,
        ...(c.upstream.latest === undefined ? {} : { latest: c.upstream.latest }),
        ...(c.upstream.deprecated === undefined ? {} : { deprecated: c.upstream.deprecated }),
        versions: (c.upstream.versions ?? []).map((v) => ({
          version: v.version,
          ...(v.publishedAt === undefined ? {} : { publishedAt: Date.parse(v.publishedAt) }),
          ...(v.deprecated === undefined ? {} : { deprecated: v.deprecated }),
        })),
      }
    : { found: false };
  return classify(c.config, c.cdnjs, upstream, Date.parse(c.now));
}

describe("real cases", () => {
  const cases = [
    canvasxpress, codemirror, mermaidFileLimit, mermaidSkipped, mermaidUpToDate, sixToFive, awesomeQr,
    carbon, nlpCompromise, pnpConfigStore, tablefilter,
  ] as Case[];

  it.each(cases.map((c) => [`${c.library} -> ${c.expected}`, c] as const))("%s", (_, c) => {
    const d = run(c);
    expect(d.category).toBe(c.expected);
    expect(d.evidence.length).toBeGreaterThan(0);
  });

  it("canvasXpress: names the non-semver releases", () => {
    const d = run(canvasxpress as Case);
    expect(d.evidence[0]).toContain("67.0, 67.5");
    expect(d.missing).toEqual(["67.5"]);
  });

  it("codemirror: quotes the npm deprecation message", () => {
    const d = run(codemirror as Case);
    expect(d.evidence[0]).toContain("accidentally mis-tagged instance of 5.65.7");
  });

  it("mermaid on 2026-11-03: 11.16.x skipped because 10.9.8 was published later", () => {
    const d = run(mermaidSkipped as Case);
    expect(d.missing).toEqual(expect.arrayContaining(["11.16.1", "11.16.0"]));
    expect(d.evidence.join("\n")).toMatch(/11\.16\.1 .* cdnjs has 10\.9\.8/);
  });

  it("mermaid on 2026-12-03: a gap from 2020 doesn't make it stuck", () => {
    const d = run(mermaidUpToDate as Case);
    expect(d.missing).toEqual([]);
    expect(d.evidence.join("\n")).toContain("8.4.5");
  });

  // Regressions from the first full run (2026-12-03): 171 deprecated packages
  // that cdnjs already had in full were called SOURCE_BROKEN.
  it("6to5: a deprecated package with its last version on cdnjs is up to date", () => {
    const d = run(sixToFive as Case);
    expect(d.evidence.join("\n")).toContain("npm package is deprecated");
  });

  it("awesome-qr: a prerelease npm itself tags latest isn't PRERELEASE_BLOCKING", () => {
    expect(run(awesomeQr as Case).category).not.toBe("PRERELEASE_BLOCKING");
  });

  it("mermaid on 2026-09-26: the file-limit releases stay unexplained", () => {
    const d = run(mermaidFileLimit as Case);
    expect(d.missing.slice(0, 4)).toEqual(["12.0.0", "11.17.2", "11.17.1", "11.17.0"]);
    expect(d.evidence[0]).toContain("12.0.0");
  });
});

// Synthetic cases: one per rule, plus the edges of each. Not taken from real issues.
describe("rules", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = Date.parse("2026-12-01T00:00:00Z");
  const npm: AutoupdateConfig = { source: "npm", target: "lib" };

  function check(
    cdnjs: CdnjsLibrary,
    upstream: Upstream,
    expected: Category,
    config: AutoupdateConfig = npm,
  ) {
    const d = classify(config, cdnjs, upstream, NOW);
    expect(d.category, d.evidence.join("\n")).toBe(expected);
    return d;
  }

  const v = (version: string, daysAgo?: number, deprecated?: string) => ({
    version,
    ...(daysAgo === undefined ? {} : { publishedAt: NOW - daysAgo * DAY }),
    ...(deprecated === undefined ? {} : { deprecated }),
  });

  it("SOURCE_BROKEN when the package is gone", () => {
    check({ latest: "1.0.0", versions: ["1.0.0"] }, { found: false }, "SOURCE_BROKEN");
  });

  it("not SOURCE_BROKEN when a deprecated package is fully on cdnjs", () => {
    check(
      { latest: "1.0.0", versions: ["1.0.0"] },
      { found: true, latest: "1.0.0", deprecated: "moved to @scope/lib", versions: [v("1.0.0", 100, "moved to @scope/lib")] },
      "UP_TO_DATE",
    );
  });

  it("a deprecated package still lags when cdnjs misses its last versions", () => {
    const d = check(
      { latest: "1.0.0", versions: ["1.0.0"] },
      { found: true, latest: "1.1.0", deprecated: "use other", versions: [v("1.0.0", 100), v("1.1.0", 30)] },
      "UNKNOWN",
    );
    expect(d.evidence).toContain('npm package is deprecated: "use other"');
  });

  it("AHEAD_OF_UPSTREAM_LATEST when cdnjs latest is above npm's latest tag", () => {
    const d = check(
      { latest: "9.0.0", versions: ["1.0.0", "9.0.0"] },
      { found: true, latest: "1.0.0", versions: [v("1.0.0", 100), v("9.0.0", 50)] },
      "AHEAD_OF_UPSTREAM_LATEST",
    );
    expect(d.confidence).toBe("medium");
  });

  it("PRERELEASE_BLOCKING when cdnjs reports a prerelease as latest", () => {
    const d = check(
      { latest: "2.0.0-beta.1", versions: ["2.0.0-beta.1"] },
      { found: true, latest: "1.5.0", versions: [v("1.5.0", 30), v("2.0.0-beta.1", 20)] },
      "PRERELEASE_BLOCKING",
    );
    expect(d.missing).toEqual(["1.5.0"]);
  });

  it("not PRERELEASE_BLOCKING when npm's latest tag is that prerelease", () => {
    check(
      { latest: "2.0.0-rc.1", versions: ["1.0.0", "2.0.0-rc.1"] },
      { found: true, latest: "2.0.0-rc.1", versions: [v("1.0.0", 300), v("2.0.0-rc.1", 20)] },
      "UP_TO_DATE",
    );
  });

  it("UP_TO_DATE when every stable release is there", () => {
    check(
      { latest: "1.1.0", versions: ["1.0.0", "1.1.0"] },
      { found: true, latest: "1.1.0", versions: [v("1.0.0", 100), v("1.1.0", 10), v("2.0.0-rc.1", 1)] },
      "UP_TO_DATE",
    );
  });

  it("UP_TO_DATE ignores history older than the first version on cdnjs", () => {
    check(
      { latest: "3.0.0", versions: ["2.0.0", "3.0.0"] },
      { found: true, latest: "3.0.0", versions: [v("1.0.0", 900), v("2.0.0", 500), v("3.0.0", 100)] },
      "UP_TO_DATE",
    );
  });

  it("UP_TO_DATE when the only missing versions are ignored by config", () => {
    const d = check(
      { latest: "1.2.0", versions: ["1.0.0", "1.2.0"] },
      { found: true, latest: "1.2.0", versions: [v("1.0.0", 100), v("1.1.0", 90), v("1.2.0", 10)] },
      "UP_TO_DATE",
      { ...npm, ignoreVersions: ["1.1.0"] },
    );
    expect(d.evidence.join("\n")).toContain("ignored by config: 1.1.0");
  });

  it("IGNORED_BY_CONFIG when the config holds back the latest release", () => {
    check(
      { latest: "1.0.0", versions: ["1.0.0"] },
      { found: true, latest: "1.1.0", versions: [v("1.0.0", 100), v("1.1.0", 10)] },
      "IGNORED_BY_CONFIG",
      { ...npm, ignoreVersions: ["1.1.0"] },
    );
  });

  it("QUEUE_LAG when every missing release is under 72 h old", () => {
    const d = classify(
      npm,
      { latest: "1.0.0", versions: ["1.0.0"] },
      { found: true, latest: "1.1.0", versions: [v("1.0.0", 100), { version: "1.1.0", publishedAt: NOW - QUEUE_WINDOW_MS + 1 }] },
      NOW,
    );
    expect(d.category).toBe("QUEUE_LAG");
    expect(d.missing).toEqual(["1.1.0"]);
  });

  it("QUEUE_LAG even when an old gap is also missing", () => {
    check(
      { latest: "1.1.0", versions: ["1.0.0", "1.1.0"] },
      {
        found: true,
        latest: "1.2.0",
        versions: [v("1.0.0", 900), v("1.0.1", 800), v("1.1.0", 700), v("1.2.0", 1)],
      },
      "QUEUE_LAG",
    );
  });

  it("a recent gap below latest still counts", () => {
    check(
      { latest: "1.2.0", versions: ["1.0.0", "1.2.0"] },
      { found: true, latest: "1.2.0", versions: [v("1.0.0", 300), v("1.1.0", 110), v("1.2.0", 100)] },
      "SKIPPED_OLDER_RELEASE",
    );
  });

  it("not QUEUE_LAG once a release reaches 72 h", () => {
    const d = classify(
      npm,
      { latest: "1.0.0", versions: ["1.0.0"] },
      { found: true, latest: "1.1.0", versions: [v("1.0.0", 100), { version: "1.1.0", publishedAt: NOW - QUEUE_WINDOW_MS }] },
      NOW,
    );
    expect(d.category).toBe("UNKNOWN");
  });

  it("SKIPPED_OLDER_RELEASE when a later-published version is on cdnjs", () => {
    check(
      { latest: "2.1.0", versions: ["1.0.0", "1.0.1", "2.1.0"] },
      {
        found: true,
        latest: "2.1.0",
        versions: [v("1.0.0", 100), v("2.0.0", 50), v("1.0.1", 40), v("2.1.0", 10)],
      },
      "SKIPPED_OLDER_RELEASE",
    );
  });

  it("UNKNOWN when nothing explains the lag", () => {
    const d = check(
      { latest: "1.0.0", versions: ["1.0.0"] },
      { found: true, latest: "1.1.0", versions: [v("1.0.0", 100), v("1.1.0", 30)] },
      "UNKNOWN",
    );
    expect(d.confidence).toBe("low");
  });

  it("UNKNOWN for git tags without publish times", () => {
    const d = check(
      { latest: "1.0.0", versions: ["1.0.0"] },
      { found: true, versions: [v("1.0.0"), v("1.1.0")] },
      "UNKNOWN",
      { source: "git", target: "https://github.com/x/lib.git" },
    );
    expect(d.evidence).toContain("some missing releases have no publish time");
  });

  it("skips deprecated upstream versions when looking for missing ones", () => {
    check(
      { latest: "1.0.0", versions: ["1.0.0"] },
      { found: true, latest: "1.0.0", versions: [v("1.0.0", 100), v("1.0.1", 50, "broken build")] },
      "UP_TO_DATE",
    );
  });
});

// Patterns taken from real cdnjs/packages configs: they are globs, not regexes.
describe("isIgnored", () => {
  it.each([
    ["0.0.4[3-6]", "0.0.44", true],
    ["0.0.4[3-6]", "0.0.47", false],
    ["0.0.4[3-6]", "10.0.44", false],
    ["*-alpha*", "2.0.0-alpha.3", true],
    ["*-alpha*", "2.0.0", false],
    ["*-*", "1.0.0-rc.1", true],
    ["*-*", "1.0.0", false],
    ["0.*", "0.5.0", true],
    ["0.*", "05.0.0", false],
    ["1.0.[0-1]", "1.0.1", true],
    ["1.0.[0-1]", "1x0x1", false],
    ["0.[0-7].*", "0.7.12", true],
    ["0.[0-7].*", "0.8.0", false],
    ["1.3.0-beta.?", "1.3.0-beta.2", true],
    ["1.3.0-beta.?", "1.3.0-beta.10", false],
    ["v.1*", "v.12", true],
    ["3.12.00", "3.12.00", true],
    ["3.12.00", "3.12.0", false],
  ])("%j against %s -> %s", (pattern, version, expected) => {
    expect(isIgnored(version, [pattern])).toBe(expected);
  });

  it("supports negated character classes", () => {
    expect(isIgnored("1.0.5", ["1.0.[!0-4]"])).toBe(true);
    expect(isIgnored("1.0.3", ["1.0.[!0-4]"])).toBe(false);
  });

  it("matches nothing without patterns", () => {
    expect(isIgnored("1.0.0")).toBe(false);
  });
});

// From the evaluation of the 2026-12-04 run (docs/evaluation.md). npm cases use
// recorded data (fixtures above); git cases use the tag names and dates read
// off each project's GitHub tags page.
describe("evaluation regressions", () => {
  const NOW = Date.parse("2026-12-04T06:00:00Z");
  const git: AutoupdateConfig = { source: "git", target: "https://github.com/o/r.git" };
  const tags = (list: [string, string][]): Upstream => ({
    found: true,
    versions: list.map(([version, date]) => ({ version, publishedAt: Date.parse(date) })),
  });

  it("pnp-config-store: newer versions on cdnjs with no files -> FILEMAP_NO_MATCH", () => {
    const d = run(pnpConfigStore as Case);
    expect(d.evidence[0]).toBe("cdnjs lists 2.15.0 with no files and keeps serving 1.3.11");
    expect(d.missing).toEqual(["2.15.0"]);
  });

  it("nlp_compromise: a rename notice on old versions is not a mistag", () => {
    expect(run(nlpCompromise as Case).category).not.toBe("MISTAGGED_VERSION");
  });

  it("tablefilter: says the version cdnjs serves isn't on npm", () => {
    expect(run(tablefilter as Case).evidence.join("\n")).toContain("2.5.0 isn't on npm");
  });

  it("modernizr: empty newer versions win over skipped older ones", () => {
    const d = classify(
      git,
      { latest: "2.8.3", versions: ["2.8.3", "3.10.0", "3.13.1"], emptyVersions: ["3.13.1"] },
      tags([["2.8.3", "2014-07-24T00:00:00Z"], ["3.9.1", "2020-02-17T00:00:00Z"], ["3.10.0", "2020-04-07T00:00:00Z"], ["3.13.1", "2024-08-06T00:00:00Z"]]),
      NOW,
    );
    expect(d.category).toBe("FILEMAP_NO_MATCH");
  });

  it("PKI.js: the aliases v3/v4 don't count; empty 3.2.5 explains it", () => {
    const d = classify(
      git,
      { latest: "1.2.1", versions: ["1.2.1", "2.4.0", "3.2.5"], emptyVersions: ["3.2.5"] },
      tags([["1.2.1", "2016-01-01T00:00:00Z"], ["3.2.5", "2025-03-12T00:00:00Z"], ["3", "2026-10-21T00:00:00Z"], ["4", "2026-10-27T00:00:00Z"], ["4.0.1", "2026-10-27T00:00:00Z"]]),
      NOW,
    );
    expect(d.category).toBe("FILEMAP_NO_MATCH");
  });

  it.each([
    ["alertify.js: prereleases without a hyphen", "0.3.11", [["0.3.11", "2013-10-09T00:00:00Z"], ["0.4.0rc1", "2013-02-17T00:00:00Z"], ["0.5.0rc1", "2014-03-22T00:00:00Z"]]],
    ["classlist: date tags", "1.2.20180112", [["1.2.20180112", "2018-01-12T00:00:00Z"], ["2014-12-13", "2014-12-13T00:00:00Z"], ["2014-07-23", "2014-07-24T00:00:00Z"]]],
    ["zoomooz: an old two-part tag", "1.1.6", [["1.1.6", "2013-03-02T00:00:00Z"], ["1.05", "2013-02-22T00:00:00Z"]]],
    ["vtt.js: a stray numeric tag", "0.13.0", [["0.13.0", "2016-12-01T00:00:00Z"], ["895091", "2015-01-01T00:00:00Z"]]],
  ] as const)("not NON_SEMVER_UPSTREAM: %s", (_, latest, list) => {
    const d = classify(git, { latest, versions: [latest] }, tags(list.map(([v, t]) => [v, t])), NOW);
    expect(d.category).toBe("UP_TO_DATE");
  });

  it("SOURCE_BROKEN says when an npm package was unpublished", () => {
    const d = classify(
      { source: "npm", target: "tsparticles-path-polygon" },
      { latest: "2.12.0", versions: ["2.12.0"] },
      { found: false, unpublishedAt: Date.parse("2026-02-03T08:16:53Z") },
      NOW,
    );
    expect(d.evidence).toEqual(['npm package "tsparticles-path-polygon" was unpublished on 2026-02-03']);
  });
});

describe("FILEMAP_NO_MATCH from an upstream file check", () => {
  const NOW = Date.parse("2026-12-04T06:00:00Z");
  const config: AutoupdateConfig = { source: "git", target: "https://github.com/meltingice/psd.js.git", fileMap: [{ basePath: "dist", files: ["psd.js", "psd.min.js"] }] };
  const cdnjs = { latest: "3.4.0", versions: ["3.4.0"] };
  const versions = [
    { version: "3.4.0", publishedAt: Date.parse("2022-01-01T00:00:00Z") },
    { version: "4.2.0", publishedAt: Date.parse("2025-01-01T00:00:00Z") },
  ];
  const withCheck = (matching: number, truncated = false): Upstream => ({
    found: true,
    versions,
    fileCheck: { version: "4.2.0", files: 80, matching, truncated },
  });

  it("explains a missing release whose files don't match (psd.js v4)", () => {
    const d = classify(config, cdnjs, withCheck(0), NOW);
    expect(d.category).toBe("FILEMAP_NO_MATCH");
    expect(d.evidence).toEqual([
      "upstream 4.2.0 has 80 files, none matching the config's fileMap",
      "fileMap: dist/psd.js, dist/psd.min.js",
    ]);
  });

  it("doesn't conclude anything from a truncated file list", () => {
    expect(classify(config, cdnjs, withCheck(0, true), NOW).category).toBe("UNKNOWN");
  });

  it("leaves the diagnosis alone when files do match", () => {
    expect(classify(config, cdnjs, withCheck(2), NOW).category).toBe("UNKNOWN");
  });
});


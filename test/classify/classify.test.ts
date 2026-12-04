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
  const cases = [canvasxpress, codemirror, mermaidFileLimit, mermaidSkipped, mermaidUpToDate, sixToFive, awesomeQr] as Case[];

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

  it("MISTAGGED_VERSION (medium) when cdnjs latest is above npm's latest tag", () => {
    const d = check(
      { latest: "9.0.0", versions: ["1.0.0", "9.0.0"] },
      { found: true, latest: "1.0.0", versions: [v("1.0.0", 100), v("9.0.0", 50)] },
      "MISTAGGED_VERSION",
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

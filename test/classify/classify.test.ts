import { describe, expect, it } from "vitest";
import { classify, isIgnored, QUEUE_WINDOW_MS } from "../../src/classify/classify";
import type { AutoupdateConfig, Category, CdnjsLibrary, Upstream } from "../../src/classify/types";
import canvasxpress from "../fixtures/cases/canvasxpress-non-semver.json";
import codemirror from "../fixtures/cases/codemirror-mistagged.json";
import mermaidFileLimit from "../fixtures/cases/mermaid-file-limit.json";
import mermaidSkipped from "../fixtures/cases/mermaid-skipped-older-release.json";
import mermaidUpToDate from "../fixtures/cases/mermaid-up-to-date.json";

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
    versions?: { version: string; publishedAt?: string; deprecated?: string }[];
  };
  expected: string;
}

function run(c: Case) {
  const upstream: Upstream = c.upstream.found
    ? {
        found: true,
        ...(c.upstream.latest === undefined ? {} : { latest: c.upstream.latest }),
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
  const cases = [canvasxpress, codemirror, mermaidFileLimit, mermaidSkipped, mermaidUpToDate] as Case[];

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

  it("SOURCE_BROKEN when the whole package is deprecated", () => {
    check(
      { latest: "1.0.0", versions: ["1.0.0"] },
      { found: true, deprecated: "moved to @scope/lib", versions: [v("1.0.0", 100)] },
      "SOURCE_BROKEN",
    );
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
      { ...npm, ignoreVersions: ["1\\.1\\.0"] },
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

describe("isIgnored", () => {
  it("matches full-string regexes", () => {
    expect(isIgnored("0.0.44", ["0.0.4[3-6]"])).toBe(true);
    expect(isIgnored("0.0.47", ["0.0.4[3-6]"])).toBe(false);
    expect(isIgnored("10.0.44", ["0.0.4[3-6]"])).toBe(false);
  });

  it("falls back to literal match for invalid regexes", () => {
    expect(isIgnored("1.0.0(", ["1.0.0("])).toBe(true);
  });
});

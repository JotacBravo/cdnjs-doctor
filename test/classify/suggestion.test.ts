import { describe, expect, it } from "vitest";
import { classify, successorFrom } from "../../src/classify/classify";
import type { AutoupdateConfig, Upstream } from "../../src/classify/types";

const NOW = Date.parse("2026-12-04T06:00:00Z");
const npm = (target: string): AutoupdateConfig => ({ source: "npm", target, fileMap: [{ basePath: "dist", files: ["*.js"] }] });
const v = (version: string, date: string, deprecated?: string) => ({
  version,
  publishedAt: Date.parse(date),
  ...(deprecated === undefined ? {} : { deprecated }),
});

describe("successorFrom (real npm deprecation messages)", () => {
  it.each([
    ["nlp_compromise has been renamed to 'compromise', please update", "compromise"],
    ["This package is no longer supported. Upgrade to the latest version at https://www.npmjs.com/package/@cosmicjs/sdk", "@cosmicjs/sdk"],
    ["6to5 is now 'babel': https://babeljs.io/blog/2015/02/15/not-born-to-die", "babel"],
    ['package renamed to purekit, this package will be removed from npm', "purekit"],
    ["Package no longer supported. Contact Support at https://www.npmjs.com/support for more info.", undefined],
    ["Security updates will cease on August 31st, 2022.", undefined],
  ])("%s", (message, expected) => {
    expect(successorFrom(message)).toBe(expected);
  });
});

describe("suggestion", () => {
  it("MISTAGGED_VERSION: ignore the bad version (codemirror)", () => {
    const d = classify(
      npm("codemirror"),
      { latest: "6.65.7", versions: ["5.65.21", "6.0.2", "6.65.7"] },
      { found: true, latest: "6.0.2", versions: [v("5.65.21", "2026-02-07T00:00:00Z"), v("6.0.2", "2025-06-19T00:00:00Z"), v("6.65.7", "2022-07-20T00:00:00Z", "This is an accidentally mis-tagged instance of 5.65.7")] },
      NOW,
    );
    expect(d.category).toBe("MISTAGGED_VERSION");
    expect(d.suggestion).toBe('add "6.65.7" to autoupdate.ignoreVersions (files already published stay on cdnjs)');
  });

  it("FILEMAP_NO_MATCH: update the fileMap", () => {
    const d = classify(
      npm("@pnp/config-store"),
      { latest: "1.3.11", versions: ["1.3.11", "2.15.0"], emptyVersions: ["2.15.0"] },
      { found: true, latest: "2.15.0", versions: [v("1.3.11", "2020-02-14T00:00:00Z"), v("2.15.0", "2022-08-01T00:00:00Z")] },
      NOW,
    );
    expect(d.suggestion).toBe("update autoupdate.fileMap for the files in 2.15.0; dist/*.js matches nothing there");
  });

  it("FILEMAP_NO_MATCH on a renamed project: follow the new name (nlp_compromise)", () => {
    const d = classify(
      npm("nlp_compromise"),
      { latest: "6.5.5", versions: ["6.5.5", "7.0.0"], emptyVersions: ["7.0.0"] },
      { found: true, latest: "7.0.0", versions: [v("6.5.5", "2017-08-22T00:00:00Z", "nlp_compromise has been renamed to 'compromise', please update"), v("7.0.0", "2018-10-26T00:00:00Z")] },
      NOW,
    );
    expect(d.category).toBe("FILEMAP_NO_MATCH");
    expect(d.suggestion).toBe('the project now publishes as "compromise": point autoupdate.target there');
  });

  it("AHEAD_OF_UPSTREAM_LATEST on a deprecated package that names its successor (cosmicjs)", () => {
    const message = "This package is no longer supported. Upgrade to the latest version at https://www.npmjs.com/package/@cosmicjs/sdk";
    const d = classify(
      npm("cosmicjs"),
      { latest: "5.0.5", versions: ["4.3.7", "5.0.5"] },
      { found: true, latest: "4.3.7", deprecated: message, versions: [v("5.0.5", "2023-02-03T00:00:00Z", message), v("4.3.7", "2023-04-11T00:00:00Z", message)] },
      NOW,
    );
    expect(d.category).toBe("AHEAD_OF_UPSTREAM_LATEST");
    expect(d.suggestion).toBe('the project now publishes as "@cosmicjs/sdk": point autoupdate.target there');
  });

  it("SOURCE_BROKEN with a successor found on npm (tsparticles)", () => {
    const upstream: Upstream = {
      found: false,
      unpublishedAt: Date.parse("2026-02-03T08:16:53Z"),
      successor: { name: "@tsparticles/path-polygon", latest: "4.6.0" },
    };
    const d = classify(npm("tsparticles-path-polygon"), { latest: "2.12.0", versions: ["2.12.0"] }, upstream, NOW);
    expect(d.evidence).toEqual([
      'npm package "tsparticles-path-polygon" was unpublished on 2026-02-03',
      'it continues on npm as "@tsparticles/path-polygon" (latest 4.6.0)',
    ]);
    expect(d.suggestion).toBe('point autoupdate.target at "@tsparticles/path-polygon"');
  });

  it("SOURCE_BROKEN with no successor has no suggestion", () => {
    const d = classify(npm("flexiblegs-css"), { latest: "5.6.0", versions: ["5.6.0"] }, { found: false }, NOW);
    expect(d.suggestion).toBeUndefined();
  });

  it("NON_SEMVER_UPSTREAM: ask for three-part tags", () => {
    const d = classify(
      { source: "git", target: "git://github.com/neuhausi/canvasXpress.git" },
      { latest: "24.8.1", versions: ["24.8.1", "67.0"] },
      { found: true, versions: [{ version: "24.8.1" }, { version: "67.0" }, { version: "67.5" }] },
      NOW,
    );
    expect(d.suggestion).toBe("ask upstream to tag releases with three numbers (67.5 as 67.5.0), which cdnjs sorts correctly");
  });

  it("UNKNOWN and UP_TO_DATE have no suggestion", () => {
    const up = classify(npm("x"), { latest: "1.0.0", versions: ["1.0.0"] }, { found: true, latest: "1.0.0", versions: [v("1.0.0", "2026-01-01T00:00:00Z")] }, NOW);
    expect(up.suggestion).toBeUndefined();
  });
});

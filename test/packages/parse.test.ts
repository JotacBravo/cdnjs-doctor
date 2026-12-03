import { describe, expect, it } from "vitest";
import { parsePackages, toLibraryConfig } from "../../src/packages/parse";
import { readTar } from "../../src/packages/tar";
import { FIXTURE_COMMIT, realPackagesTar } from "../helpers/packages";

describe("parsePackages", () => {
  const result = parsePackages(readTar(realPackagesTar()));

  it("reads the commit from the global header", () => {
    expect(result.commit).toBe(FIXTURE_COMMIT);
  });

  it("keeps configs with autoupdate, keyed by their name field", () => {
    expect(result.libraries.map((l) => l.name).sort()).toEqual([
      "Halfmoon",
      "Sortable",
      "Turf.js",
      "canvasXpress",
      "codemirror",
      "mermaid",
      "sortable",
    ]);
    expect(result.errors).toEqual([]);
  });

  it("uses the name field, not the file name (the cdnjs API does too)", () => {
    expect(result.libraries.find((l) => l.path === "packages/h/halfmoon.json")?.name).toBe("Halfmoon");
  });

  it("keeps libraries whose names differ only in case apart", () => {
    const sortables = result.libraries.filter((l) => l.name.toLowerCase() === "sortable");
    expect(sortables.map((l) => [l.name, l.autoupdate.target])).toEqual([
      ["Sortable", "git://github.com/rubaxa/Sortable.git"],
      ["sortable", "git://github.com/HubSpot/sortable.git"],
    ]);
  });

  it("carries the autoupdate fields the classifier needs", () => {
    const turf = result.libraries.find((l) => l.name === "Turf.js");
    expect(turf?.autoupdate).toEqual({
      source: "npm",
      target: "@turf/turf",
      fileMap: [{ basePath: "", files: ["turf.+(js|min.js)?(.map)"] }],
      ignoreVersions: ["0.0.4[3-6]"],
    });
  });

  it("lists configs without autoupdate separately", () => {
    expect(result.withoutAutoupdate).toEqual(["packages/1/1140.json"]);
  });

  it("keeps one config per name: the one whose file matches the name", () => {
    // Real pair from cdnjs/packages: packages/a/angular-morris-chart.json also says "angular-morris".
    const config = (fileMap: string) =>
      JSON.stringify({ name: "angular-morris", autoupdate: { source: "npm", target: "angular-morris", fileMap: [{ basePath: "", files: [fileMap] }] } });
    const r = parsePackages(
      readTar(
        realPackagesTar([
          { path: "packages-master/packages/a/angular-morris-chart.json", content: config("chart/*") },
          { path: "packages-master/packages/a/angular-morris.json", content: config("dist/*") },
        ]),
      ),
    );

    const morris = r.libraries.filter((l) => l.name === "angular-morris");
    expect(morris.map((l) => [l.path, l.autoupdate.fileMap?.[0]?.files[0]])).toEqual([["packages/a/angular-morris.json", "dist/*"]]);
    expect(r.duplicates).toEqual([{ name: "angular-morris", kept: "packages/a/angular-morris.json", dropped: ["packages/a/angular-morris-chart.json"] }]);
  });

  it("falls back to the first path when no file matches the name", () => {
    const config = JSON.stringify({ name: "shared", autoupdate: { source: "npm", target: "shared", fileMap: [] } });
    const r = parsePackages(
      readTar(
        realPackagesTar([
          { path: "packages-master/packages/z/zeta.json", content: config },
          { path: "packages-master/packages/b/beta.json", content: config },
        ]),
      ),
    );
    expect(r.duplicates).toEqual([{ name: "shared", kept: "packages/b/beta.json", dropped: ["packages/z/zeta.json"] }]);
  });

  it("records broken configs and keeps going", () => {
    const r = parsePackages(
      readTar(
        realPackagesTar([
          { path: "packages-master/packages/b/broken.json", content: "{ not json" },
          { path: "packages-master/packages/b/bad-source.json", content: '{"name":"x","autoupdate":{"source":"svn"}}' },
        ]),
      ),
    );
    expect(r.errors).toEqual([
      { path: "packages/b/broken.json", reason: "invalid JSON" },
      { path: "packages/b/bad-source.json", reason: 'unknown autoupdate.source "svn"' },
    ]);
    expect(r.libraries).toHaveLength(7);
  });
});

describe("toLibraryConfig", () => {
  const ok = { source: "npm", target: "lib", fileMap: [{ basePath: "dist", files: ["*.js"] }] };

  it.each([
    [[], "not a JSON object"],
    [{ autoupdate: ok }, "missing name"],
    [{ name: "x", autoupdate: [] }, "autoupdate is not an object"],
    [{ name: "x", autoupdate: { ...ok, target: "" } }, "missing autoupdate.target"],
    [{ name: "x", autoupdate: { ...ok, fileMap: [{ basePath: "dist" }] } }, "invalid autoupdate.fileMap"],
    [{ name: "x", autoupdate: { ...ok, ignoreVersions: [1] } }, "invalid autoupdate.ignoreVersions"],
  ])("rejects %j", (json, reason) => {
    expect(toLibraryConfig(json, "packages/x/x.json")).toBe(reason);
  });

  it("ignores keys it doesn't use", () => {
    const config = toLibraryConfig({ name: "x", autoupdate: { ...ok, excludeFromSearch: true } }, "p");
    expect(config).toEqual({ name: "x", path: "p", autoupdate: ok });
  });
});

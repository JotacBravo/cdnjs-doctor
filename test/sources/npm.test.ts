import { describe, expect, it } from "vitest";
import { encodePackageName, fetchNpmLatest, fetchNpmPackage, successorCandidates, toUpstream } from "../../src/sources/npm";
import codemirror from "../fixtures/http/npm-codemirror.json";
import notFound from "../fixtures/http/npm-not-found.json";
import turf from "../fixtures/http/npm-turf.json";
import { replay } from "../helpers/recorded";

describe("fetchNpmPackage", () => {
  it("extracts versions, publish times and deprecations (recorded codemirror)", async () => {
    const { client, seen } = replay([codemirror]);
    const result = await fetchNpmPackage(client, "codemirror");
    if (result.status !== "ok" || !result.upstream.found) throw new Error("expected a package");

    expect(seen[0]?.url).toBe("https://registry.npmjs.org/codemirror");
    expect(result.etag).toBe(codemirror.headers.etag);
    expect(result.upstream.latest).toBe("6.0.2");
    expect(result.upstream.deprecated).toBeUndefined();

    const mistag = result.upstream.versions.find((v) => v.version === "6.65.7");
    expect(mistag?.deprecated).toBe("This is an accidentally mis-tagged instance of 5.65.7");
    expect(mistag?.publishedAt).toBe(Date.parse("2022-07-20T09:50:34.245Z"));
  });

  it("encodes scoped names and keeps prereleases (recorded @turf/turf)", async () => {
    const { client, seen } = replay([turf]);
    const result = await fetchNpmPackage(client, "@turf/turf");
    if (result.status !== "ok" || !result.upstream.found) throw new Error("expected a package");

    expect(seen[0]?.url).toBe("https://registry.npmjs.org/@turf%2Fturf");
    expect(result.upstream.latest).toBe("7.5.1");
    expect(result.upstream.versions.map((v) => v.version)).toContain("7.0.0-alpha.111");
  });

  it("sends the last ETag and reports not_modified on 304", async () => {
    const { client, seen } = replay([{ status: 304, body: null }]);

    expect(await fetchNpmPackage(client, "codemirror", 'W/"abc"')).toEqual({ status: "not_modified" });
    expect(seen[0]?.headers.get("if-none-match")).toBe('W/"abc"');
  });

  it("reports a missing package as not found (recorded 404)", async () => {
    const { client } = replay([notFound]);
    expect(await fetchNpmPackage(client, "cdnjs-doctor-surely-missing-pkg")).toEqual({
      status: "ok",
      etag: null,
      upstream: { found: false },
    });
  });
});

// Regression: handsontable's full npm document is 69 MB of JSON, which killed
// the first real run (Workers have 128 MB per isolate).
describe("fetchNpmPackage with a size cap", () => {
  const full = {
    "dist-tags": { latest: "2.0.0" },
    versions: { "1.0.0": { readme: "x".repeat(400) }, "2.0.0": { readme: "x".repeat(400) } },
    time: { "1.0.0": "2026-01-01T00:00:00Z", "2.0.0": "2026-06-01T00:00:00Z" },
  };
  const abbreviated = { "dist-tags": { latest: "2.0.0" }, versions: { "1.0.0": {}, "2.0.0": { deprecated: "old" } } };
  const byAccept = (abbr: unknown) => (input: RequestInfo | URL, init?: RequestInit) => {
    const accept = new Headers(init?.headers).get("accept") ?? "";
    const body = accept.includes("install-v1") ? abbr : full;
    return Promise.resolve(new Response(JSON.stringify(body), { headers: { etag: '"e"' } }));
  };

  it("falls back to the abbreviated document, which has no publish times", async () => {
    const { client } = replay([]);
    const result = await fetchNpmPackage({ ...client, fetch: byAccept(abbreviated) }, "big", undefined, 300);
    if (result.status !== "ok" || !result.upstream.found) throw new Error("expected a package");

    expect(result.abbreviated).toBe(true);
    expect(result.etag).toBeNull();
    expect(result.upstream.latest).toBe("2.0.0");
    expect(result.upstream.versions).toEqual([{ version: "1.0.0" }, { version: "2.0.0", deprecated: "old" }]);
  });

  it("gives up when even the abbreviated document is over the cap", async () => {
    const { client } = replay([]);
    const huge = { ...abbreviated, padding: "x".repeat(1000) };
    await expect(fetchNpmPackage({ ...client, fetch: byAccept(huge) }, "big", undefined, 300)).rejects.toMatchObject({
      name: "BodyTooLargeError",
    });
  });

  it("reads documents under the cap as before", async () => {
    const { client } = replay([]);
    const result = await fetchNpmPackage({ ...client, fetch: byAccept(abbreviated) }, "big", undefined, 10_000);
    expect(result).toMatchObject({ status: "ok", etag: '"e"', abbreviated: false });
  });
});

describe("toUpstream", () => {
  it("treats a fully unpublished package as not found, with the date", () => {
    const body = { name: "x", time: { created: "2020-01-01T00:00:00Z", unpublished: { time: "2021-01-01T00:00:00Z" } } };
    expect(toUpstream(body, "u")).toEqual({ found: false, unpublishedAt: Date.parse("2021-01-01T00:00:00Z") });
  });

  it("marks the package deprecated when its latest version is", () => {
    const body = {
      "dist-tags": { latest: "2.0.0" },
      versions: { "1.0.0": {}, "2.0.0": { deprecated: "use @new/pkg" } },
      time: { "1.0.0": "2020-01-01T00:00:00Z", "2.0.0": "2021-01-01T00:00:00Z" },
    };
    expect(toUpstream(body, "u")).toMatchObject({ found: true, deprecated: "use @new/pkg" });
  });

  it("ignores an empty deprecation message (npm's way to undeprecate)", () => {
    const body = { "dist-tags": { latest: "1.0.0" }, versions: { "1.0.0": { deprecated: "" } }, time: {} };
    expect(toUpstream(body, "u")).toEqual({ found: true, latest: "1.0.0", versions: [{ version: "1.0.0" }] });
  });

  it("rejects a body that isn't an object", () => {
    expect(() => toUpstream([], "u")).toThrow(/not a JSON object/);
  });
});

describe("encodePackageName", () => {
  it.each([
    ["mermaid", "mermaid"],
    ["@turf/turf", "@turf%2Fturf"],
    ["@fontsource/noto-sans-nushu", "@fontsource%2Fnoto-sans-nushu"],
  ])("%s -> %s", (name, encoded) => {
    expect(encodePackageName(name)).toBe(encoded);
  });
});

describe("successor lookup", () => {
  it.each([
    ["tsparticles-path-polygon", ["@tsparticles/path-polygon"]],
    ["tsparticles-editor", ["@tsparticles/editor"]],
    ["flexiblegs-css", ["@flexiblegs/css"]],
    ["simpleGallery.js", []],
    ["@scope/name", []],
    ["trailing-", []],
  ])("candidates for %s", (name, expected) => {
    expect(successorCandidates(name)).toEqual(expected);
  });

  it("reads npm's latest tag from the abbreviated document", async () => {
    const { client, seen } = replay([{ status: 200, body: { name: "@tsparticles/path-polygon", "dist-tags": { latest: "4.6.0" }, versions: {} } }]);
    expect(await fetchNpmLatest(client, "@tsparticles/path-polygon")).toBe("4.6.0");
    expect(seen[0]?.url).toBe("https://registry.npmjs.org/@tsparticles%2Fpath-polygon");
    expect(seen[0]?.headers.get("accept")).toBe("application/vnd.npm.install-v1+json");
  });

  it("returns null for a package that doesn't exist", async () => {
    const { client } = replay([notFound]);
    expect(await fetchNpmLatest(client, "@nobody/nothing")).toBeNull();
  });
});

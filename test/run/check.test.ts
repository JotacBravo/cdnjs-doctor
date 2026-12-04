import { describe, expect, it } from "vitest";
import type { LibraryConfig } from "../../src/packages/parse";
import { checkLibrary } from "../../src/run/check";
import cdnjsCanvasXpress from "../fixtures/http/cdnjs-canvasXpress.json";
import cdnjsNotFound from "../fixtures/http/cdnjs-not-found.json";
import githubCanvasXpress from "../fixtures/http/github-canvasxpress.json";
import npmCodemirror from "../fixtures/http/npm-codemirror.json";
import npmNotFound from "../fixtures/http/npm-not-found.json";
import psdTree from "../fixtures/http/github-tree-psd.json";
import pnpGraph from "../fixtures/packages/pnp-graph-4.23.0-paths.json";
import { buildTar, gzip } from "../helpers/tar";
import { deps, memoryCache, router } from "../helpers/router";

const CDNJS = "https://api.cdnjs.com/libraries/";
const NPM = "https://registry.npmjs.org/";
const GRAPHQL = "https://api.github.com/graphql";

const codemirror: LibraryConfig = {
  name: "codemirror",
  path: "packages/c/codemirror.json",
  autoupdate: { source: "npm", target: "codemirror", fileMap: [] },
};
const canvasXpress: LibraryConfig = {
  name: "canvasXpress",
  path: "packages/c/canvasXpress.json",
  autoupdate: { source: "git", target: "git://github.com/neuhausi/canvasXpress.git", fileMap: [] },
};

// cdnjs's real answer for codemirror, as of the 2026-11-30 issue.
const cdnjsCodemirror = {
  status: 200,
  body: { name: "codemirror", version: "6.65.7", versions: ["6.65.7", "6.0.2", "6.0.1", "6.0.0", "5.65.21", "5.65.20", "5.65.7"] },
};

describe("checkLibrary", () => {
  it("classifies an npm library and returns the npm ETag to cache", async () => {
    const { fetch } = router({ [CDNJS]: cdnjsCodemirror, [NPM]: npmCodemirror });
    const result = await checkLibrary(codemirror, deps(fetch));
    if (result.status !== "ok") throw new Error(JSON.stringify(result));

    expect(result.diagnosis.category).toBe("MISTAGGED_VERSION");
    expect(result.cdnjsLatest).toBe("6.65.7");
    expect(result.upstreamLatest).toBe("6.0.2");
    expect(result.cacheUpdate?.key).toBe("npm:codemirror");
    expect(result.cacheUpdate?.value.etag).toBe(npmCodemirror.headers.etag);
  });

  it("reuses the cached copy on a 304 and sends its ETag", async () => {
    const first = router({ [CDNJS]: cdnjsCodemirror, [NPM]: npmCodemirror });
    const fresh = await checkLibrary(codemirror, deps(first.fetch));
    if (fresh.status !== "ok" || fresh.cacheUpdate === undefined) throw new Error("expected a cache entry");

    const seenEtags: (string | null)[] = [];
    const second = router({
      [CDNJS]: cdnjsCodemirror,
      [NPM]: ({ init }) => {
        seenEtags.push(new Headers(init?.headers).get("if-none-match"));
        return new Response(null, { status: 304 });
      },
    });
    const cache = memoryCache({ [fresh.cacheUpdate.key]: fresh.cacheUpdate.value });
    const result = await checkLibrary(codemirror, deps(second.fetch, { cache }));

    expect(seenEtags).toEqual([npmCodemirror.headers.etag]);
    expect(result).toMatchObject({ status: "ok", diagnosis: { category: "MISTAGGED_VERSION" } });
    expect(result.status === "ok" && result.cacheUpdate).toBe(undefined);
  });

  it("classifies a git library from GitHub tags (recorded canvasXpress)", async () => {
    const { fetch, calls } = router({ [CDNJS]: cdnjsCanvasXpress, [GRAPHQL]: githubCanvasXpress });
    const result = await checkLibrary(canvasXpress, deps(fetch));

    expect(result).toMatchObject({ status: "ok", diagnosis: { category: "UP_TO_DATE" }, upstreamLatest: "75.6.0" });
    expect(calls).toEqual([`${CDNJS}canvasXpress?fields=name,version,versions`, GRAPHQL]);
  });

  it("reports a missing token for git libraries without calling GitHub", async () => {
    const { fetch, calls } = router({ [CDNJS]: cdnjsCanvasXpress });
    const result = await checkLibrary(canvasXpress, deps(fetch, { githubToken: undefined }));

    expect(result).toMatchObject({ status: "error", error: { source: "github", errorClass: "no_token" } });
    expect(calls).toHaveLength(1);
  });

  it("treats a library cdnjs doesn't have yet as having no versions", async () => {
    const { fetch } = router({ [CDNJS]: cdnjsNotFound, [NPM]: npmCodemirror });
    const result = await checkLibrary(codemirror, deps(fetch));

    expect(result).toMatchObject({ status: "ok", cdnjsLatest: null, diagnosis: { category: "UNKNOWN" } });
  });

  it("diagnoses a package missing from npm as SOURCE_BROKEN", async () => {
    const { fetch } = router({ [CDNJS]: cdnjsCodemirror, [NPM]: npmNotFound });
    const result = await checkLibrary(codemirror, deps(fetch));

    expect(result).toMatchObject({ status: "ok", diagnosis: { category: "SOURCE_BROKEN" }, upstreamLatest: null });
  });

  it("finds the scoped successor of an unpublished package (tsparticles)", async () => {
    const lib: LibraryConfig = {
      name: "tsparticles-path-polygon",
      path: "p",
      autoupdate: { source: "npm", target: "tsparticles-path-polygon", fileMap: [] },
    };
    const { fetch, calls } = router({
      [CDNJS]: { status: 200, body: { version: "2.12.0", versions: ["2.12.0"] } },
      [`${NPM}tsparticles-path-polygon`]: {
        status: 200,
        body: { name: "tsparticles-path-polygon", time: { unpublished: { time: "2026-02-03T08:16:53.075Z" } } },
      },
      [`${NPM}@tsparticles%2Fpath-polygon`]: { status: 200, body: { "dist-tags": { latest: "4.6.0" }, versions: {} } },
    });
    const result = await checkLibrary(lib, deps(fetch));

    expect(calls).toContain(`${NPM}@tsparticles%2Fpath-polygon`);
    expect(result).toMatchObject({
      status: "ok",
      diagnosis: { category: "SOURCE_BROKEN", suggestion: 'point autoupdate.target at "@tsparticles/path-polygon"' },
    });
  });

  it.each([
    ["5xx after retries", { status: 503, body: null }, "http_5xx"],
    ["4xx", { status: 400, body: { error: true } }, "http_4xx"],
    ["429 with a long Retry-After", { status: 429, headers: { "retry-after": "3600" }, body: null }, "rate_limited"],
    ["a body that isn't JSON", new Response("<html>oops</html>", { status: 200 }), "invalid_response"],
    ["a JSON body of the wrong shape", { status: 200, body: { versions: 3 } }, "invalid_response"],
  ] as const)("classifies cdnjs %s", async (_, answer, errorClass) => {
    const { fetch } = router({ [CDNJS]: () => (answer instanceof Response ? answer.clone() : answer) });
    const result = await checkLibrary(codemirror, deps(fetch));

    expect(result).toMatchObject({ status: "error", error: { source: "cdnjs", errorClass } });
  });

  it("classifies network errors and timeouts", async () => {
    const network = router({ [CDNJS]: () => Promise.reject(new TypeError("connection reset")) });
    expect(await checkLibrary(codemirror, deps(network.fetch))).toMatchObject({
      status: "error",
      error: { errorClass: "network" },
    });

    const hang = router({
      [CDNJS]: ({ init }) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    });
    const d = deps(hang.fetch);
    const result = await checkLibrary(codemirror, { ...d, http: { ...d.http, timeoutMs: 5, retries: 0 } });
    expect(result).toMatchObject({ status: "error", error: { errorClass: "timeout" } });
  });

  it("reports a non-GitHub git target as unsupported", async () => {
    const { fetch } = router({ [CDNJS]: cdnjsCanvasXpress });
    const apache = { ...canvasXpress, autoupdate: { ...canvasXpress.autoupdate, target: "https://git-wip-us.apache.org/repos/asf/x.git" } };

    expect(await checkLibrary(apache, deps(fetch))).toMatchObject({
      status: "error",
      error: { source: "github", errorClass: "unsupported_source" },
    });
  });

  it("says in the evidence when npm only gave the abbreviated document", async () => {
    const big = { ...npmCodemirror, body: { ...npmCodemirror.body, padding: "x".repeat(5000) } };
    const abbreviated = { status: 200, body: { "dist-tags": { latest: "6.0.2" }, versions: { "6.0.2": {}, "6.65.7": { deprecated: "mis-tagged" } } } };
    const { fetch } = router({
      [CDNJS]: cdnjsCodemirror,
      [NPM]: ({ init }) => (new Headers(init?.headers).get("accept")?.includes("install-v1") ? abbreviated : big),
    });
    const result = await checkLibrary(codemirror, deps(fetch, { maxNpmBytes: 2000 }));

    expect(result).toMatchObject({ status: "ok", diagnosis: { category: "MISTAGGED_VERSION" } });
    expect(result.status === "ok" && result.diagnosis.evidence.at(-1)).toMatch(/over 2000 bytes.*no publish times/);
    expect(result.status === "ok" && result.cacheUpdate).toBe(undefined);
  });

  it("reports too_large when even the abbreviated npm document is too big", async () => {
    const big = { status: 200, body: { padding: "x".repeat(5000) } };
    const { fetch } = router({ [CDNJS]: cdnjsCodemirror, [NPM]: big });

    expect(await checkLibrary(codemirror, deps(fetch, { maxNpmBytes: 2000 }))).toMatchObject({
      status: "error",
      error: { source: "npm", errorClass: "too_large" },
    });
  });

  describe("empty newer versions on cdnjs", () => {
    // cdnjs serves 1.0.0 but also lists 2.0.0 (and a prerelease, which never counts).
    const cdnjsAbove = { status: 200, body: { version: "1.0.0", versions: ["1.0.0", "2.0.0", "3.0.0-beta.1"] } };
    const npmBoth = {
      status: 200,
      body: {
        "dist-tags": { latest: "2.0.0" },
        versions: { "1.0.0": {}, "2.0.0": {} },
        time: { "1.0.0": "2026-01-01T00:00:00Z", "2.0.0": "2026-06-01T00:00:00Z" },
      },
    };
    const lib: LibraryConfig = { name: "lib", path: "p", autoupdate: { source: "npm", target: "lib", fileMap: [] } };

    it("checks the files of the highest stable version above cdnjs latest", async () => {
      const { fetch, calls } = router({
        [`${CDNJS}lib/2.0.0`]: { status: 200, body: { files: [] } },
        [CDNJS]: cdnjsAbove,
        [NPM]: npmBoth,
      });
      const result = await checkLibrary(lib, deps(fetch));

      expect(calls).toContain(`${CDNJS}lib/2.0.0?fields=files`);
      expect(result).toMatchObject({ status: "ok", diagnosis: { category: "FILEMAP_NO_MATCH", missing: ["2.0.0"] } });
    });

    it("leaves the diagnosis alone when that version has files", async () => {
      const { fetch } = router({
        [`${CDNJS}lib/2.0.0`]: { status: 200, body: { files: ["lib.js"] } },
        [CDNJS]: cdnjsAbove,
        [NPM]: npmBoth,
      });
      const result = await checkLibrary(lib, deps(fetch));
      expect(result.status === "ok" && result.diagnosis.category).not.toBe("FILEMAP_NO_MATCH");
    });

    it("skips the optional files lookup rather than lose the upstream request", async () => {
      const { fetch, calls } = router({
        [`${CDNJS}lib/2.0.0`]: { status: 200, body: { files: [] } },
        [CDNJS]: cdnjsAbove,
        [NPM]: npmBoth,
      });
      const result = await checkLibrary(lib, deps(fetch, { budget: 2 }));

      expect(result.status).toBe("ok");
      expect(calls).not.toContain(`${CDNJS}lib/2.0.0?fields=files`);
    });

    it("makes no extra request when nothing stable is above cdnjs latest", async () => {
      const { fetch, calls } = router({ [CDNJS]: cdnjsCodemirror, [NPM]: npmCodemirror });
      await checkLibrary(codemirror, deps(fetch));
      expect(calls).toHaveLength(2);
    });
  });

  describe("upstream file check for unexplained gaps", () => {
    it("psd.js: v4.2.0 on GitHub has no dist/, so FILEMAP_NO_MATCH (recorded tree)", async () => {
      const psd: LibraryConfig = {
        name: "psd.js",
        path: "packages/p/psd.js.json",
        autoupdate: { source: "git", target: "git://github.com/meltingice/psd.js.git", fileMap: [{ basePath: "dist", files: ["psd.js", "psd.min.js", "psd.js.map"] }] },
      };
      const tags = { status: 200, body: { data: { repository: { refs: { nodes: [
        { name: "v4.2.0", target: { committedDate: "2025-01-01T00:00:00Z" } },
        { name: "v3.4.0", target: { committedDate: "2022-01-01T00:00:00Z" } },
      ] } } } } };
      const { fetch, calls } = router({
        [CDNJS]: { status: 200, body: { version: "3.4.0", versions: ["3.4.0"] } },
        [GRAPHQL]: tags,
        "https://api.github.com/repos/meltingice/psd.js/git/trees/": psdTree,
      });
      const result = await checkLibrary(psd, deps(fetch));

      expect(calls).toContain("https://api.github.com/repos/meltingice/psd.js/git/trees/v4.2.0?recursive=1");
      expect(result).toMatchObject({ status: "ok", diagnosis: { category: "FILEMAP_NO_MATCH", missing: ["4.2.0"] } });
    });

    it("pnp-graph: the 4.23.0 npm tarball has no dist/ (real file list)", async () => {
      const graph: LibraryConfig = {
        name: "pnp-graph",
        path: "packages/p/pnp-graph.json",
        autoupdate: { source: "npm", target: "@pnp/graph", fileMap: [{ basePath: "dist", files: ["**/!(*.ts)"] }] },
      };
      const tarball = await gzip(buildTar(pnpGraph.paths.map((path) => ({ path, content: "x" }))));
      const { fetch } = router({
        [CDNJS]: { status: 200, body: { version: "1.3.11", versions: ["1.3.11"] } },
        "https://registry.npmjs.org/@pnp/graph/-/": () => new Response(tarball),
        [NPM]: {
          status: 200,
          body: {
            "dist-tags": { latest: "4.23.0" },
            versions: { "1.3.11": {}, "4.23.0": {} },
            time: { "1.3.11": "2020-02-14T00:00:00Z", "4.23.0": "2026-12-04T00:00:00Z" },
          },
        },
      });
      const result = await checkLibrary(graph, { ...deps(fetch), now: Date.parse("2026-12-10T00:00:00Z") });

      expect(result).toMatchObject({ status: "ok", diagnosis: { category: "FILEMAP_NO_MATCH" } });
    });

    it("keeps the diagnosis when the file lookup fails", async () => {
      const { fetch } = router({
        [CDNJS]: { status: 200, body: { version: "1.0.0", versions: ["1.0.0"] } },
        "https://registry.npmjs.org/lib/-/": { status: 500, body: null },
        [NPM]: {
          status: 200,
          body: { "dist-tags": { latest: "2.0.0" }, versions: { "1.0.0": {}, "2.0.0": {} }, time: { "1.0.0": "2026-01-01T00:00:00Z", "2.0.0": "2026-06-01T00:00:00Z" } },
        },
      });
      const lib: LibraryConfig = { name: "lib", path: "p", autoupdate: { source: "npm", target: "lib", fileMap: [] } };
      expect(await checkLibrary(lib, deps(fetch))).toMatchObject({ status: "ok", diagnosis: { category: "UNKNOWN" } });
    });
  });

  it("defers without any request when the budget can't cover a library", async () => {
    const { fetch, calls } = router({});
    expect(await checkLibrary(codemirror, deps(fetch, { budget: 1 }))).toEqual({ name: "codemirror", status: "deferred" });
    expect(calls).toHaveLength(0);
  });

  it("defers when the budget runs out halfway", async () => {
    const { fetch } = router({ [CDNJS]: cdnjsCodemirror, [NPM]: { status: 503, body: null } });
    expect(await checkLibrary(codemirror, deps(fetch, { budget: 3 }))).toEqual({ name: "codemirror", status: "deferred" });
  });
});

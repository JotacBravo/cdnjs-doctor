import { describe, expect, it } from "vitest";
import { fetchGitFiles } from "../../src/sources/github";
import { fetchNpmFiles } from "../../src/sources/npm";
import pnpGraph from "../fixtures/packages/pnp-graph-4.23.0-paths.json";
import psdTree from "../fixtures/http/github-tree-psd.json";
import { replay } from "../helpers/recorded";
import { buildTar, gzip } from "../helpers/tar";

describe("fetchGitFiles", () => {
  it("lists the files of a v-prefixed tag (recorded psd.js v4.2.0)", async () => {
    const { client, seen } = replay([psdTree]);
    const files = await fetchGitFiles(client, "TOKEN", "git://github.com/meltingice/psd.js.git", "4.2.0");

    expect(seen[0]?.url).toBe("https://api.github.com/repos/meltingice/psd.js/git/trees/v4.2.0?recursive=1");
    expect(seen[0]?.headers.get("authorization")).toBe("bearer TOKEN");
    expect(files?.truncated).toBe(false);
    expect(files?.paths).toContain("package.json");
    expect(files?.paths.some((p) => p.startsWith("dist/"))).toBe(false);
  });

  it("falls back to the tag without v, then gives up", async () => {
    const ok = { status: 200, body: { truncated: true, tree: [{ path: "a.js", type: "blob" }, { path: "lib", type: "tree" }] } };
    const { client, seen } = replay([{ status: 404, body: {} }, ok]);
    expect(await fetchGitFiles(client, "t", "https://github.com/o/r", "1.0.0")).toEqual({ paths: ["a.js"], truncated: true });
    expect(seen.map((r) => r.url.split("/trees/")[1])).toEqual(["v1.0.0?recursive=1", "1.0.0?recursive=1"]);

    const none = replay([{ status: 404, body: {} }, { status: 404, body: {} }]);
    expect(await fetchGitFiles(none.client, "t", "https://github.com/o/r", "1.0.0")).toBeNull();
  });
});

describe("fetchNpmFiles", () => {
  it("lists the files in a scoped package's tarball (real @pnp/graph 4.23.0 paths)", async () => {
    const tar = buildTar(pnpGraph.paths.map((path) => ({ path, content: "x" })));
    const { client, seen } = replay([new Response(await gzip(tar))]);
    const files = await fetchNpmFiles(client, "@pnp/graph", "4.23.0");

    expect(seen[0]?.url).toBe(pnpGraph.tarball);
    expect(files?.paths).toHaveLength(pnpGraph.paths.length);
    expect(files?.paths).toContain("LICENSE");
    expect(files?.paths.some((p) => p.startsWith("dist/"))).toBe(false);
  });

  it("drops whatever the top folder is called, not only package/", async () => {
    // Some old tarballs use the project name as the top folder.
    const tar = buildTar([
      { path: "my-lib/dist/my-lib.js", content: "x" },
      { path: "my-lib/package.json", content: "{}" },
    ]);
    const { client } = replay([new Response(await gzip(tar))]);
    expect((await fetchNpmFiles(client, "my-lib", "1.0.0"))?.paths).toEqual(["dist/my-lib.js", "package.json"]);
  });

  it("builds the unscoped tarball URL and returns null on 404", async () => {
    const { client, seen } = replay([{ status: 404, body: {} }]);
    expect(await fetchNpmFiles(client, "psd.js", "4.2.0")).toBeNull();
    expect(seen[0]?.url).toBe("https://registry.npmjs.org/psd.js/-/psd.js-4.2.0.tgz");
  });

  it("stops reading a tarball past the size cap", async () => {
    const tar = buildTar([{ path: "package/big.js", content: "x".repeat(5000) }]);
    const { client } = replay([new Response(await gzip(tar))]);
    await expect(fetchNpmFiles(client, "big", "1.0.0", 1024)).rejects.toMatchObject({ name: "BodyTooLargeError" });
  });
});

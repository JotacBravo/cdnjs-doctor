import { describe, expect, it } from "vitest";
import { fetchCdnjsLibrary, fetchCdnjsVersionFiles } from "../../src/sources/cdnjs";
import canvasXpress from "../fixtures/http/cdnjs-canvasXpress.json";
import notFound from "../fixtures/http/cdnjs-not-found.json";
import { replay } from "../helpers/recorded";

describe("fetchCdnjsLibrary", () => {
  it("returns the reported latest and every version (recorded canvasXpress)", async () => {
    const { client, seen } = replay([canvasXpress]);
    const lib = await fetchCdnjsLibrary(client, "canvasXpress");

    expect(seen[0]?.url).toBe("https://api.cdnjs.com/libraries/canvasXpress?fields=name,version,versions");
    expect(lib?.latest).toBe("75.6.0");
    expect(lib?.versions).toHaveLength(552);
    // The non-semver releases from packages#2198 are still on cdnjs.
    expect(lib?.versions).toEqual(expect.arrayContaining(["24.8.1", "67.0", "67.6"]));
  });

  it("encodes the name", async () => {
    const { client, seen } = replay([canvasXpress]);
    await fetchCdnjsLibrary(client, "Turf.js/../x");
    expect(seen[0]?.url).toContain("/libraries/Turf.js%2F..%2Fx?");
  });

  it("returns null for a library cdnjs doesn't have (recorded 404)", async () => {
    const { client } = replay([notFound]);
    expect(await fetchCdnjsLibrary(client, "halfmoon")).toBeNull();
  });

  it("allows a library with no latest yet", async () => {
    const { client } = replay([{ status: 200, body: { name: "x", versions: [] } }]);
    expect(await fetchCdnjsLibrary(client, "x")).toEqual({ latest: null, versions: [] });
  });

  it("rejects a body without a version list", async () => {
    const { client } = replay([{ status: 200, body: { name: "x", versions: "1.0.0" } }]);
    await expect(fetchCdnjsLibrary(client, "x")).rejects.toMatchObject({ name: "InvalidResponseError" });
  });

  it("fails on an unexpected status", async () => {
    const { client } = replay([{ status: 400, body: { error: true } }]);
    await expect(fetchCdnjsLibrary(client, "x")).rejects.toMatchObject({ name: "HttpError", status: 400 });
  });
});

describe("fetchCdnjsVersionFiles", () => {
  it("returns the file list, empty when the fileMap matched nothing", async () => {
    const { client, seen } = replay([{ status: 200, body: { files: [] } }, { status: 200, body: { files: ["a.js"] } }]);
    expect(await fetchCdnjsVersionFiles(client, "PKI.js", "3.2.5")).toEqual([]);
    expect(await fetchCdnjsVersionFiles(client, "PKI.js", "1.2.1")).toEqual(["a.js"]);
    expect(seen[0]?.url).toBe("https://api.cdnjs.com/libraries/PKI.js/3.2.5?fields=files");
  });

  it("returns null for a version cdnjs doesn't have", async () => {
    const { client } = replay([notFound]);
    expect(await fetchCdnjsVersionFiles(client, "x", "9.9.9")).toBeNull();
  });
});

describe("size cap", () => {
  const big = { status: 200, body: { name: "x", version: "1.0.0", versions: Array.from({ length: 500 }, (_, i) => `1.0.${String(i)}`) } };

  it("refuses a library response larger than the cap", async () => {
    const { client } = replay([big]);
    await expect(fetchCdnjsLibrary(client, "x", 1000)).rejects.toMatchObject({ name: "BodyTooLargeError" });
  });

  it("refuses a file list larger than the cap", async () => {
    const files = { status: 200, body: { files: Array.from({ length: 500 }, (_, i) => `f${String(i)}.js`) } };
    const { client } = replay([files]);
    await expect(fetchCdnjsVersionFiles(client, "x", "1.0.0", 1000)).rejects.toMatchObject({ name: "BodyTooLargeError" });
  });
});

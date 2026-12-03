import { describe, expect, it } from "vitest";
import { parsePackages } from "../../src/packages/parse";
import { readTar } from "../../src/packages/tar";
import { SubrequestBudget, type HttpClient } from "../../src/sources/http";
import {
  fetchPackagesTarball,
  PACKAGES_TARBALL_URL,
  TarballTooLargeError,
} from "../../src/sources/packages";
import { realPackagesTar } from "../helpers/packages";
import { gzip } from "../helpers/tar";

const ETAG = '"727e9114ff70cf169b1845ac6b1621041219fb6cdb0c940971a666518e4b6af8"';

function clientFor(responses: (() => Response | Promise<Response>)[]) {
  const requests: { url: string; headers: Headers }[] = [];
  const client: HttpClient = {
    budget: new SubrequestBudget(10),
    sleep: () => Promise.resolve(),
    fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: input instanceof Request ? input.url : input.toString(), headers: new Headers(init?.headers) });
      const next = responses.shift();
      if (next === undefined) throw new Error("unexpected request");
      return next();
    },
  };
  return { client, requests };
}

async function tarballResponse(tar = realPackagesTar()): Promise<Response> {
  const body = await gzip(tar);
  return new Response(body, { headers: { etag: ETAG, "content-type": "application/x-gzip" } });
}

describe("fetchPackagesTarball", () => {
  it("downloads, gunzips and returns the ETag", async () => {
    const tar = realPackagesTar();
    const { client, requests } = clientFor([() => tarballResponse(tar)]);

    const result = await fetchPackagesTarball(client);

    expect(requests[0]?.url).toBe(PACKAGES_TARBALL_URL);
    expect(result).toEqual({ status: "ok", etag: ETAG, tar });
  });

  it("feeds the tar reader and parser end to end", async () => {
    const { client } = clientFor([() => tarballResponse()]);
    const result = await fetchPackagesTarball(client);
    if (result.status !== "ok") throw new Error("expected a tarball");

    const parsed = parsePackages(readTar(result.tar));
    expect(parsed.libraries).toHaveLength(7);
    expect(parsed.errors).toEqual([]);
  });

  it("sends the last ETag and reports not_modified on 304", async () => {
    const { client, requests } = clientFor([() => new Response(null, { status: 304 })]);

    expect(await fetchPackagesTarball(client, ETAG)).toEqual({ status: "not_modified" });
    expect(requests[0]?.headers.get("if-none-match")).toBe(ETAG);
  });

  it("retries a 503 and then succeeds", async () => {
    const { client, requests } = clientFor([() => new Response(null, { status: 503 }), () => tarballResponse()]);

    expect((await fetchPackagesTarball(client)).status).toBe("ok");
    expect(requests).toHaveLength(2);
  });

  it("fails on 404 without retrying", async () => {
    const { client, requests } = clientFor([() => new Response("Not Found", { status: 404 })]);

    await expect(fetchPackagesTarball(client)).rejects.toMatchObject({ name: "HttpError", status: 404 });
    expect(requests).toHaveLength(1);
  });

  it("stops reading once the decompressed size passes the cap", async () => {
    const { client } = clientFor([() => tarballResponse()]);

    await expect(fetchPackagesTarball(client, undefined, 1024)).rejects.toBeInstanceOf(TarballTooLargeError);
  });

  it("rejects a body that isn't gzip", async () => {
    const { client } = clientFor([() => new Response("<html>rate limited</html>")]);

    await expect(fetchPackagesTarball(client)).rejects.toThrow();
  });
});

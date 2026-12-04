import { describe, expect, it } from "vitest";
import { fetchGitFiles, fetchGitTags, parseGitHubRepo, TAGS_QUERY, toUpstream } from "../../src/sources/github";
import canvasXpress from "../fixtures/http/github-canvasxpress.json";
import missing from "../fixtures/http/github-missing.json";
import renamed from "../fixtures/http/github-sortable-renamed.json";
import { replay } from "../helpers/recorded";

describe("parseGitHubRepo", () => {
  it.each([
    ["git://github.com/neuhausi/canvasXpress.git", "neuhausi", "canvasXpress"],
    ["https://github.com/halfmoonui/halfmoon.git", "halfmoonui", "halfmoon"],
    ["https://github.com/owner/repo", "owner", "repo"],
    ["https://www.github.com/owner/repo/", "owner", "repo"],
    ["git+https://github.com/owner/repo.git", "owner", "repo"],
    ["ssh://git@github.com/owner/repo.git", "owner", "repo"],
    ["git@github.com:owner/repo.git", "owner", "repo"],
    ["git://github.com/owner/repo.js.git", "owner", "repo.js"],
  ])("%s", (target, owner, name) => {
    expect(parseGitHubRepo(target)).toEqual({ owner, name });
  });

  it.each(["https://git-wip-us.apache.org/repos/asf/x.git", "https://gitlab.com/o/r.git", "github.com/o/r"])(
    "rejects %s",
    (target) => {
      expect(parseGitHubRepo(target)).toBeNull();
    },
  );
});

describe("fetchGitTags", () => {
  it("sends the tags query with the token (recorded canvasXpress)", async () => {
    const { client, seen } = replay([canvasXpress]);
    await fetchGitTags(client, "TOKEN", "git://github.com/neuhausi/canvasXpress.git");

    expect(seen[0]).toMatchObject({ url: "https://api.github.com/graphql", method: "POST" });
    expect(seen[0]?.headers.get("authorization")).toBe("bearer TOKEN");
    expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({
      query: TAGS_QUERY,
      variables: { owner: "neuhausi", name: "canvasXpress" },
    });
  });

  it("reads tag names and dates: commit date, or tagger date for annotated tags", async () => {
    const { client } = replay([canvasXpress]);
    const upstream = await fetchGitTags(client, "t", "git://github.com/neuhausi/canvasXpress.git");
    if (!upstream.found) throw new Error("expected tags");

    expect(upstream.versions).toHaveLength(100);
    expect(upstream.versions[0]).toEqual({ version: "75.6.0", publishedAt: Date.parse("2026-12-03T12:45:41Z") });
    // 67.6.0 is the annotated retag from packages#2198.
    expect(upstream.versions.find((v) => v.version === "67.6.0")?.publishedAt).toBe(
      Date.parse("2026-09-03T08:32:15-04:00"),
    );
  });

  it("follows a renamed repository (recorded rubaxa/Sortable -> SortableJS/Sortable)", async () => {
    const { client } = replay([renamed]);
    const upstream = await fetchGitTags(client, "t", "git://github.com/rubaxa/Sortable.git");
    if (!upstream.found) throw new Error("expected tags");

    expect(upstream.versions.map((v) => v.version)).toEqual(expect.arrayContaining(["1.15.7", "1.10.0-rc3"]));
  });

  it("reports a missing repository as not found (recorded NOT_FOUND)", async () => {
    const { client } = replay([missing]);
    expect(await fetchGitTags(client, "t", "https://github.com/cdnjs-doctor-nobody/no-such-repo")).toEqual({
      found: false,
    });
  });

  it("refuses non-GitHub targets without making a request", async () => {
    const { client, seen } = replay([]);
    await expect(fetchGitTags(client, "t", "https://gitlab.com/o/r.git")).rejects.toMatchObject({
      name: "UnsupportedSourceError",
    });
    expect(seen).toHaveLength(0);
  });

  it("fails on a bad token", async () => {
    const { client } = replay([{ status: 401, body: { message: "Bad credentials" } }]);
    await expect(fetchGitTags(client, "t", "https://github.com/o/r")).rejects.toMatchObject({
      name: "HttpError",
      status: 401,
    });
  });
});

describe("toUpstream", () => {
  const nodes = (names: string[]) => ({
    data: { repository: { refs: { nodes: names.map((name) => ({ name, target: { committedDate: "2026-01-01T00:00:00Z" } })) } } },
  });

  it("drops a leading v and keeps one entry per version", () => {
    const upstream = toUpstream(nodes(["v2.0.0", "2.0.0", "v1.0.0", "very-old", "v"]), "x");
    expect(upstream.found && upstream.versions.map((v) => v.version)).toEqual(["2.0.0", "1.0.0", "very-old", "v"]);
  });

  it("raises other GraphQL errors", () => {
    expect(() => toUpstream({ errors: [{ type: "RATE_LIMITED", message: "slow down" }] }, "x")).toThrow(/slow down/);
  });
});

describe("size cap", () => {
  it("refuses a tags response larger than the cap", async () => {
    const { client } = replay([canvasXpress]);
    await expect(fetchGitTags(client, "t", "git://github.com/neuhausi/canvasXpress.git", 1000)).rejects.toMatchObject({
      name: "BodyTooLargeError",
    });
  });

  it("refuses a tree larger than the cap", async () => {
    const tree = { status: 200, body: { truncated: false, tree: Array.from({ length: 500 }, (_, i) => ({ path: `f${String(i)}.js`, type: "blob" })) } };
    const { client } = replay([tree]);
    await expect(fetchGitFiles(client, "t", "https://github.com/o/r", "1.0.0", 1000)).rejects.toMatchObject({
      name: "BodyTooLargeError",
    });
  });
});

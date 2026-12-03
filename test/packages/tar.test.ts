import { describe, expect, it } from "vitest";
import { paxRecords, readTar, TarError } from "../../src/packages/tar";
import { buildTar, paxBody } from "../helpers/tar";

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("readTar", () => {
  it("reads a codeload-style archive: global header, directories, files", () => {
    const tar = buildTar([
      { path: "pax_global_header", type: "global", content: paxBody({ comment: "4a213a3" }) },
      { path: "packages-master/", type: "directory" },
      { path: "packages-master/packages/c/codemirror.json", content: '{"name":"codemirror"}' },
    ]);

    const entries = [...readTar(tar)];
    expect(entries.map((e) => [e.type, e.path])).toEqual([
      ["global", ""],
      ["directory", "packages-master/"],
      ["file", "packages-master/packages/c/codemirror.json"],
    ]);
    expect(paxRecords(entries[0]?.data ?? new Uint8Array()).get("comment")).toBe("4a213a3");
    expect(text(entries[2]?.data ?? new Uint8Array())).toBe('{"name":"codemirror"}');
  });

  it("handles file sizes that are exact multiples of the block size", () => {
    const content = "x".repeat(1024);
    const tar = buildTar([{ path: "a" , content }, { path: "b", content: "y" }]);
    expect([...readTar(tar)].map((e) => [e.path, e.data.length])).toEqual([["a", 1024], ["b", 1]]);
  });

  it("joins the ustar prefix and name", () => {
    const tar = buildTar([{ path: "codemirror.json", prefix: "packages-master/packages/c", content: "{}" }]);
    expect([...readTar(tar)][0]?.path).toBe("packages-master/packages/c/codemirror.json");
  });

  it("takes long paths from a pax header or a GNU long name", () => {
    const long = `packages-master/packages/a/${"a".repeat(120)}.json`;
    const tar = buildTar([
      { path: "PaxHeader", type: "pax", content: paxBody({ path: long }) },
      { path: "truncated-1", content: "{}" },
      { path: "././@LongLink", type: "gnu-longname", content: `${long}\0` },
      { path: "truncated-2", content: "{}" },
      { path: "short", content: "{}" },
    ]);
    expect([...readTar(tar)].map((e) => e.path)).toEqual([long, long, "short"]);
  });

  it("stops at the end-of-archive blocks", () => {
    const tar = buildTar([{ path: "a", content: "1" }]);
    const withTrailingJunk = new Uint8Array(tar.length + 512).fill(7);
    withTrailingJunk.set(tar);
    expect([...readTar(withTrailingJunk)]).toHaveLength(1);
  });

  it("rejects a corrupted header", () => {
    const tar = buildTar([{ path: "a", content: "1" }]);
    tar[0] = "b".charCodeAt(0);
    expect(() => [...readTar(tar)]).toThrow(TarError);
  });

  it("rejects an entry that runs past the end", () => {
    const tar = buildTar([{ path: "a", content: "x".repeat(2000) }]);
    expect(() => [...readTar(tar.subarray(0, 1024))]).toThrow(/past the end/);
  });
});

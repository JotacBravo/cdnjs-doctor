import { describe, expect, it } from "vitest";
import { looksLikeRelease } from "../../src/classify/classify";

// Tag names seen in the evaluation (docs/evaluation.md) and in canvasXpress.
describe("looksLikeRelease", () => {
  it.each(["67.5", "67.0", "v1.05", "1.05", "2.1", "67.5.zenodo"])("%s could be a release", (tag) => {
    expect(looksLikeRelease(tag)).toBe(true);
  });

  it.each([
    ["4", "alias for a major line (PKI.js)"],
    ["v3", "alias for a major line (PKI.js)"],
    ["895091", "stray number (vtt.js)"],
    ["2014-12-13", "date (classlist)"],
    ["2014.01.31", "date with dots (classlist)"],
    ["0.5.0rc1", "prerelease without a hyphen (alertify.js)"],
    ["2.0beta1", "prerelease without a hyphen"],
    ["1.0.0.dev", "dev build"],
    ["latest", "not a number at all"],
  ])("%s is not a release: %s", (tag) => {
    expect(looksLikeRelease(tag)).toBe(false);
  });
});

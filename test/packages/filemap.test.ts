import { describe, expect, it } from "vitest";
import { compileFileMap, matchFileMap } from "../../src/packages/filemap";
import real from "../fixtures/packages/filemap-patterns.json";

describe("matchFileMap", () => {
  const paths = [
    "dist/psd.js",
    "dist/psd.min.js",
    "dist/psd.d.ts",
    "dist/sub/extra.js",
    "src/index.ts",
    "README.md",
    "hammer.min.js",
    "lib/codemirror.js",
    "mode/javascript/javascript.js",
    "addon/edit/closebrackets.js",
    "addon/edit/closebrackets_test.js",
  ];

  it("applies files relative to basePath", () => {
    expect(matchFileMap([{ basePath: "dist", files: ["*.js"] }], paths)).toEqual(["dist/psd.js", "dist/psd.min.js"]);
    expect(matchFileMap([{ basePath: "dist/", files: ["**/*.js"] }], paths)).toEqual([
      "dist/psd.js",
      "dist/psd.min.js",
      "dist/sub/extra.js",
    ]);
  });

  it("treats an empty basePath as the root", () => {
    expect(matchFileMap([{ basePath: "", files: ["hammer*"] }], paths)).toEqual(["hammer.min.js"]);
  });

  // One real config uses basePath "." (and others could write "./dist/").
  it.each([".", "./", "/", ""])("treats basePath %j as the root", (basePath) => {
    expect(matchFileMap([{ basePath, files: ["hammer*"] }], paths)).toEqual(["hammer.min.js"]);
  });

  it.each(["./dist", "./dist/", "dist//", "/dist"])("normalizes basePath %j to dist", (basePath) => {
    expect(matchFileMap([{ basePath, files: ["*.js"] }], paths)).toEqual(["dist/psd.js", "dist/psd.min.js"]);
  });

  it("supports the extglobs real configs use", () => {
    // From codemirror's real config.
    const codemirror = [
      { basePath: "lib", files: ["*.+(js|css)"] },
      { basePath: "", files: ["+(keymap|mode|theme)/*.+(js|css)", "+(addon|mode)/*/!(*_test).+(js|css)"] },
    ];
    expect(matchFileMap(codemirror, paths).sort()).toEqual([
      "addon/edit/closebrackets.js",
      "lib/codemirror.js",
      "mode/javascript/javascript.js",
    ]);
    // From pnp-config-store's real config.
    expect(matchFileMap([{ basePath: "dist", files: ["**/!(*.ts)"] }], paths)).toEqual([
      "dist/psd.js",
      "dist/psd.min.js",
      "dist/sub/extra.js",
    ]);
  });

  it("finds nothing when the basePath is gone (psd.js v4)", () => {
    expect(matchFileMap([{ basePath: "dist", files: ["psd.js"] }], ["lib/psd.js", "package.json"])).toEqual([]);
  });
});

describe("every real fileMap pattern", () => {
  it(`compiles all ${String(real.patterns.length)} distinct patterns from cdnjs/packages`, () => {
    const failures = real.patterns.filter((pattern) => {
      try {
        compileFileMap([{ basePath: "", files: [pattern] }]);
        return false;
      } catch {
        return true;
      }
    });
    expect(failures).toEqual([]);
  });
});

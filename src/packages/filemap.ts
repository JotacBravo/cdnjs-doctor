import picomatch from "picomatch/posix";

export interface FileMapEntry {
  basePath: string;
  files: string[];
}

/**
 * Which paths a cdnjs fileMap would pick up. `paths` are relative to the
 * package or repository root; each entry's `files` globs are relative to its
 * `basePath`. Globs use picomatch, with extglobs like `*.@(js|css)` and
 * `!(*.ts)` as in real configs. Which glob library the cdnjs bot uses isn't
 * known, so rare patterns may be read slightly differently (decisions.md).
 */
export function matchFileMap(fileMap: FileMapEntry[], paths: string[]): string[] {
  const matched = new Set<string>();
  for (const entry of fileMap) {
    // "", ".", "./dist/", "dist//" and "/dist" all appear or could: keep the real segments.
    const base = entry.basePath
      .split("/")
      .filter((segment) => segment !== "" && segment !== ".")
      .join("/");
    const prefix = base === "" ? "" : `${base}/`;
    const isMatch = picomatch(entry.files);
    for (const path of paths) {
      if (!path.startsWith(prefix)) continue;
      if (isMatch(path.slice(prefix.length))) matched.add(path);
    }
  }
  return [...matched];
}

/** True if every pattern in the fileMap compiles. A bad pattern throws. */
export function compileFileMap(fileMap: FileMapEntry[]): void {
  for (const entry of fileMap) picomatch(entry.files);
}

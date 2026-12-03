import type { AutoupdateConfig } from "../classify/types";
import { paxRecords, type TarEntry } from "./tar";

export interface LibraryConfig {
  /** The config's `name` field: the key the cdnjs API uses (case-sensitive). */
  name: string;
  /** Path inside the repo, e.g. "packages/c/codemirror.json". */
  path: string;
  autoupdate: AutoupdateConfig;
}

export interface ParseResult {
  /** Commit the tarball was built from, from its pax global header. */
  commit: string | null;
  libraries: LibraryConfig[];
  /** Configs with no autoupdate block: cdnjs doesn't update these. */
  withoutAutoupdate: string[];
  errors: { path: string; reason: string }[];
}

const CONFIG_PATH = /^[^/]+\/(packages\/[a-z0-9]\/[^/]+\.json)$/;
const decoder = new TextDecoder();

export function parsePackages(entries: Iterable<TarEntry>): ParseResult {
  const result: ParseResult = { commit: null, libraries: [], withoutAutoupdate: [], errors: [] };

  for (const entry of entries) {
    if (entry.type === "global") {
      result.commit = paxRecords(entry.data).get("comment") ?? result.commit;
      continue;
    }
    const path = CONFIG_PATH.exec(entry.path)?.[1];
    if (entry.type !== "file" || path === undefined) continue;

    let json: unknown;
    try {
      json = JSON.parse(decoder.decode(entry.data));
    } catch {
      result.errors.push({ path, reason: "invalid JSON" });
      continue;
    }

    const parsed = toLibraryConfig(json, path);
    if (typeof parsed === "string") result.errors.push({ path, reason: parsed });
    else if (parsed === null) result.withoutAutoupdate.push(path);
    else result.libraries.push(parsed);
  }

  return result;
}

/** A LibraryConfig, null when there's no autoupdate block, or the reason it's invalid. */
export function toLibraryConfig(json: unknown, path: string): LibraryConfig | null | string {
  if (!isObject(json)) return "not a JSON object";
  const { name, autoupdate } = json;
  if (typeof name !== "string" || name === "") return "missing name";
  if (autoupdate === undefined) return null;
  if (!isObject(autoupdate)) return "autoupdate is not an object";

  const { source, target, fileMap, ignoreVersions } = autoupdate;
  if (source !== "npm" && source !== "git") return `unknown autoupdate.source ${JSON.stringify(source)}`;
  if (typeof target !== "string" || target === "") return "missing autoupdate.target";
  if (!Array.isArray(fileMap) || !fileMap.every(isFileMapEntry)) return "invalid autoupdate.fileMap";
  if (ignoreVersions !== undefined && !isStringArray(ignoreVersions)) return "invalid autoupdate.ignoreVersions";

  return {
    name,
    path,
    autoupdate: { source, target, fileMap, ...(ignoreVersions === undefined ? {} : { ignoreVersions }) },
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function isFileMapEntry(value: unknown): value is { basePath: string; files: string[] } {
  return isObject(value) && typeof value.basePath === "string" && isStringArray(value.files);
}

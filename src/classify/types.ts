/** `autoupdate` block of a cdnjs/packages config. */
export interface AutoupdateConfig {
  source: "npm" | "git";
  target: string;
  fileMap?: { basePath: string; files: string[] }[];
  ignoreVersions?: string[];
}

/** What api.cdnjs.com reports for a library. */
export interface CdnjsLibrary {
  /** The API's `version` field: the highest stable version, not the highest overall. */
  latest: string | null;
  versions: string[];
  /** Versions listed on cdnjs that turned out to have no files (checked one by one). */
  emptyVersions?: string[];
}

export interface UpstreamVersion {
  version: string;
  /** Epoch ms. Unknown for git tags unless we look up the commit. */
  publishedAt?: number;
  /** npm deprecation message, if any. */
  deprecated?: string;
}

export type Upstream =
  | {
      found: false;
      /** Epoch ms, when npm says the whole package was unpublished. */
      unpublishedAt?: number;
      /** A package found under a likely new name (`a-b` -> `@a/b`). */
      successor?: { name: string; latest: string };
    }
  | {
      found: true;
      versions: UpstreamVersion[];
      /** npm `dist-tags.latest`. Absent for git. */
      latest?: string;
      /** npm package-level deprecation message. */
      deprecated?: string;
      /** Whether the config's fileMap finds files in one missing version (checked upstream). */
      fileCheck?: FileCheck;
    };

export interface FileCheck {
  version: string;
  files: number;
  matching: number;
  /** The file list was cut short (very large repos), so no match proves nothing. */
  truncated: boolean;
}

export type Category =
  | "UP_TO_DATE"
  | "QUEUE_LAG"
  | "NON_SEMVER_UPSTREAM"
  | "PRERELEASE_BLOCKING"
  | "MISTAGGED_VERSION"
  | "IGNORED_BY_CONFIG"
  | "SOURCE_BROKEN"
  | "SKIPPED_OLDER_RELEASE"
  | "FILEMAP_NO_MATCH"
  | "AHEAD_OF_UPSTREAM_LATEST"
  | "UNKNOWN";

export type Confidence = "high" | "medium" | "low";

export interface Diagnosis {
  category: Category;
  confidence: Confidence;
  /** Human-readable facts the category is based on. */
  evidence: string[];
  /** Upstream versions that should be on cdnjs but aren't. */
  missing: string[];
  /** One concrete change a maintainer could make, when there is one. */
  suggestion?: string;
}

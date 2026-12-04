import type { ReportData } from "../coordinator/coordinator";

const CATEGORY_ORDER = [
  "SOURCE_BROKEN",
  "FILEMAP_NO_MATCH",
  "MISTAGGED_VERSION",
  "AHEAD_OF_UPSTREAM_LATEST",
  "NON_SEMVER_UPSTREAM",
  "PRERELEASE_BLOCKING",
  "IGNORED_BY_CONFIG",
  "SKIPPED_OLDER_RELEASE",
  "QUEUE_LAG",
  "UNKNOWN",
  "UP_TO_DATE",
  "ERROR",
];

/** Escapes text for HTML content and double-quoted attributes. */
export function escape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLE = `
body { font: 15px/1.45 system-ui, sans-serif; max-width: 70rem; margin: 2rem auto; padding: 0 1rem; color: #222; }
table { border-collapse: collapse; width: 100%; margin: 1rem 0 2rem; }
th, td { text-align: left; padding: .35rem .6rem; border-bottom: 1px solid #ddd; vertical-align: top; }
th { background: #f5f5f5; }
td.n { text-align: right; font-variant-numeric: tabular-nums; }
code { font-size: 90%; }
.muted { color: #666; }
.fix { color: #1a5e20; }
.warn { background: #fff4e5; border-left: 4px solid #e8a33d; padding: .5rem .8rem; }
`;

/** The page at GET /. Everything that comes from data is escaped. */
export function renderReport(data: ReportData): string {
  const body = data.run === null ? `<p>No run yet.</p>` : renderRun(data);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>cdnjs-doctor</title>
<style>${STYLE}</style>
</head>
<body>
<h1>cdnjs-doctor</h1>
<p class="muted">cdnjs libraries behind their npm or GitHub upstream, and the likely reason.
Read-only: nothing here changes cdnjs. <a href="https://github.com/JotacBravo/cdnjs-doctor">Source</a></p>
${body}
</body>
</html>
`;
}

function renderRun(data: ReportData): string {
  const run = data.run;
  if (run === null) return "";
  const status = data.partial ? `${run.status}, partial results` : run.status;
  const errors = run.errors_cdnjs + run.errors_npm + run.errors_github;

  const counts = CATEGORY_ORDER.filter((c) => (data.counts[c] ?? 0) > 0)
    .map(
      (c) =>
        `<tr><td><a href="/api/libraries?category=${c}"><code>${c}</code></a></td><td class="n">${String(data.counts[c])}</td></tr>`,
    )
    .join("\n");

  const rows = data.lagging
    .map((item) => {
      const href = `/api/libraries/${encodeURIComponent(item.name)}`;
      return `<tr><td><a href="${escape(href)}">${escape(item.name)}</a></td><td><code>${escape(item.category ?? "")}</code></td><td>${escape(item.cdnjsLatest ?? "none")}</td><td>${escape(item.upstreamLatest ?? "none")}</td><td>${escape(item.evidence[0] ?? "")}${item.suggestion === null ? "" : `<br><span class="fix">Fix: ${escape(item.suggestion)}</span>`}</td></tr>`;
    })
    .join("\n");
  const more =
    data.laggingTotal > data.lagging.length
      ? `<p class="muted">Showing ${String(data.lagging.length)} of ${String(data.laggingTotal)}. The full lists are in the JSON API.</p>`
      : "";

  const warning =
    data.failed === undefined || data.failed === null
      ? ""
      : `<p class="warn">The run of ${escape(data.failed.date)} failed: ${escape(data.failed.note ?? "no reason recorded")}. Showing the run of ${escape(run.date)}.</p>\n`;

  return `${warning}<h2>Run of ${escape(run.date)}</h2>
<p>Status: <strong>${escape(status)}</strong>.
Checked ${String(run.checked)} of ${String(run.total)} libraries, ${String(run.lagging)} not up to date,
${String(errors)} errors (cdnjs ${String(run.errors_cdnjs)}, npm ${String(run.errors_npm)}, GitHub ${String(run.errors_github)}).
${run.packages_commit === null ? "" : `Configs from cdnjs/packages <code>${escape(run.packages_commit.slice(0, 7))}</code>.`}
${run.note === null ? "" : `Note: ${escape(run.note)}`}</p>
<h2>By category</h2>
<table><thead><tr><th>Category</th><th>Libraries</th></tr></thead><tbody>
${counts}
</tbody></table>
<h2>Not up to date</h2>
${rows === "" ? "<p>None.</p>" : `<table><thead><tr><th>Library</th><th>Category</th><th>cdnjs</th><th>Upstream</th><th>Evidence and suggested fix</th></tr></thead><tbody>\n${rows}\n</tbody></table>`}
${more}
<p class="muted">JSON: <a href="/api/runs/latest">/api/runs/latest</a>, <a href="/api/libraries">/api/libraries</a>.
Categories are explained in <a href="https://github.com/JotacBravo/cdnjs-doctor/blob/main/SPEC.md">SPEC.md</a>.</p>`;
}

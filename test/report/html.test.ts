import { describe, expect, it } from "vitest";
import type { ReportData } from "../../src/coordinator/coordinator";
import type { RunRow } from "../../src/coordinator/schema";
import { escape, renderReport } from "../../src/report/html";

const run: RunRow = {
  date: "2026-12-03",
  status: "done",
  phase: "check",
  started_at: 1,
  finished_at: 2,
  packages_commit: "4a213a38a20b28bd9dcc9d61a65ed82ee44e1023",
  total: 5925,
  checked: 5925,
  lagging: 2,
  alarms: 121,
  subrequests: 12000,
  stalled: 0,
  errors_cdnjs: 1,
  errors_npm: 2,
  errors_github: 3,
  note: null,
  inflight: null,
  suspects: null,
  updated_at: 2,
};

function item(name: string, category: string, evidence: string, suggestion: string | null = null) {
  return { name, status: "ok", category, confidence: "high", evidence: [evidence], missing: [], cdnjsLatest: "1.0.0", upstreamLatest: "2.0.0", suggestion, error: null };
}

describe("renderReport", () => {
  it("escapes names and evidence that come from data", () => {
    const data: ReportData = {
      run,
      partial: false,
      counts: { UNKNOWN: 1 },
      lagging: [item('<script>alert("x")</script>', "UNKNOWN", "<img src=x onerror=alert(1)>")],
      laggingTotal: 1,
      failed: null,
    };
    const html = renderReport(data);

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain('href="/api/libraries/%3Cscript%3Ealert(%22x%22)%3C%2Fscript%3E"');
  });

  it("shows the run summary and categories in a fixed order", () => {
    const data: ReportData = {
      run,
      partial: false,
      counts: { UP_TO_DATE: 5900, MISTAGGED_VERSION: 1, ERROR: 6, UNKNOWN: 18 },
      lagging: [item("codemirror", "MISTAGGED_VERSION", "cdnjs latest is 6.65.7")],
      laggingTotal: 19,
    };
    const html = renderReport(data);

    expect(html).toContain("Checked 5925 of 5925 libraries, 2 not up to date");
    expect(html).toContain("6 errors (cdnjs 1, npm 2, GitHub 3)");
    expect(html).toContain("<code>4a213a3</code>");
    const order = ["MISTAGGED_VERSION", "UNKNOWN", "UP_TO_DATE", "ERROR"].map((c) => html.indexOf(`category=${c}`));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain("Showing 1 of 19");
  });

  it("shows the suggested fix, escaped", () => {
    const html = renderReport({
      run,
      partial: false,
      counts: { SOURCE_BROKEN: 1 },
      lagging: [item("tsparticles-path-polygon", "SOURCE_BROKEN", "unpublished", 'point autoupdate.target at "@tsparticles/path-polygon"')],
      laggingTotal: 1,
    });
    expect(html).toContain('Fix: point autoupdate.target at &quot;@tsparticles/path-polygon&quot;');
  });

  it("warns when a newer run failed, with its reason", () => {
    const failed = { ...run, date: "2026-12-05", status: "failed" as const, note: "subrequest cap reached (25000)" };
    const html = renderReport({ run, partial: false, counts: {}, lagging: [], laggingTotal: 0, failed });
    expect(html).toContain("The run of 2026-12-05 failed: subrequest cap reached (25000). Showing the run of 2026-12-03.");
  });

  it("says when results are partial", () => {
    const html = renderReport({ run: { ...run, status: "running" }, partial: true, counts: {}, lagging: [], laggingTotal: 0 });
    expect(html).toContain("running, partial results");
  });

  it("handles no runs", () => {
    expect(renderReport({ run: null, partial: false, counts: {}, lagging: [], laggingTotal: 0 })).toContain("No run yet.");
  });
});

describe("escape", () => {
  it("escapes the five HTML-special characters", () => {
    expect(escape(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });
});

import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { RunCoordinator } from "../src/coordinator/coordinator";
import { COORDINATOR_NAME } from "../src/index";

const get = (path: string, init?: RequestInit) => exports.default.fetch(`https://cdnjs-doctor.test${path}`, init);

/** Writes a finished run and a few results straight into the coordinator's tables. */
async function seed() {
  const stub = env.COORDINATOR.getByName(COORDINATOR_NAME);
  await runInDurableObject(stub, (_: RunCoordinator, state) => {
    const sql = state.storage.sql;
    sql.exec(
      "INSERT INTO runs (date, status, phase, started_at, finished_at, total, checked, lagging) VALUES ('2026-12-03', 'done', 'check', 1, 2, 3, 3, 2)",
    );
    sql.exec(
      "INSERT INTO runs (date, status, phase, started_at, total) VALUES ('2026-12-04', 'running', 'check', 3, 3)",
    );
    sql.exec(
      `INSERT INTO results (date, name, status, category, confidence, evidence, missing, cdnjs_latest, upstream_latest)
       VALUES ('2026-12-03', 'codemirror', 'ok', 'MISTAGGED_VERSION', 'high', '["cdnjs latest is 6.65.7"]', '[]', '6.65.7', '6.0.2'),
              ('2026-12-03', 'mermaid', 'ok', 'UP_TO_DATE', 'high', '["cdnjs has 12.4.1"]', '[]', '12.4.1', '12.4.1'),
              ('2026-12-04', 'codemirror', 'ok', 'UP_TO_DATE', 'high', '[]', '[]', '6.0.2', '6.0.2')`,
    );
    sql.exec(
      `INSERT INTO results (date, name, status, error_source, error_class, error_message)
       VALUES ('2026-12-03', 'Sortable', 'error', 'github', 'timeout', 'took too long')`,
    );
  });
}

describe("routes", () => {
  it("answers GET /api/health with a health payload", async () => {
    const response = await get("/api/health");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ name: "cdnjs-doctor", status: "ok" });
  });

  it("answers unknown routes with 404 and other methods with 405", async () => {
    expect((await get("/nope")).status).toBe(404);
    expect((await get("/api/runs/latest", { method: "POST" })).status).toBe(405);
  });

  it("says when there are no runs yet", async () => {
    expect((await get("/api/runs/latest")).status).toBe(404);
    expect(await (await get("/api/libraries")).json()).toEqual({ error: "no_runs_yet" });
    expect(await (await get("/")).text()).toContain("No run yet.");
  });

  it("reports the latest run, finished or not", async () => {
    await seed();
    const response = await get("/api/runs/latest");

    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    expect(await response.json()).toMatchObject({ date: "2026-12-04", status: "running" });
  });

  it("lists results of the latest finished run, filtered by category", async () => {
    const all = await (await get("/api/libraries")).json();
    expect(all).toMatchObject({ date: "2026-12-03", partial: false, total: 3 });

    const mistagged = await (await get("/api/libraries?category=MISTAGGED_VERSION")).json();
    expect(mistagged).toMatchObject({
      total: 1,
      items: [{ name: "codemirror", evidence: ["cdnjs latest is 6.65.7"], cdnjsLatest: "6.65.7", error: null }],
    });

    const errors = await (await get("/api/libraries?category=ERROR")).json();
    expect(errors).toMatchObject({ total: 1, items: [{ name: "Sortable", error: { source: "github", class: "timeout" } }] });
  });

  it("pages and validates parameters", async () => {
    const page = await (await get("/api/libraries?limit=1&offset=1")).json();
    expect(page).toMatchObject({ limit: 1, offset: 1, total: 3, items: [{ name: "codemirror" }] });

    expect((await get("/api/libraries?category=drop%20table")).status).toBe(400);
    expect(await (await get("/api/libraries?limit=99999")).json()).toMatchObject({ limit: 500 });
  });

  it("returns one library with its evidence", async () => {
    expect(await (await get("/api/libraries/codemirror")).json()).toMatchObject({
      date: "2026-12-03",
      name: "codemirror",
      category: "MISTAGGED_VERSION",
    });
    expect((await get("/api/libraries/sortable")).status).toBe(404);
    expect((await get("/api/libraries/%E0%A4%A")).status).toBe(400);
  });

  it("serves the HTML report with a strict CSP", async () => {
    const response = await get("/");
    const html = await response.text();

    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(html).toContain("Run of 2026-12-03");
    expect(html).toContain('<a href="/api/libraries/codemirror">codemirror</a>');
    expect(html).toContain("<code>MISTAGGED_VERSION</code></a></td><td class=\"n\">1</td>");
    expect(html).not.toContain(">mermaid<");
  });

  it.each([
    ["limit=abc", 50],
    ["limit=-5", 50],
    ["limit=0", 1],
    ["limit=2.5", 50],
    ["limit=", 50],
  ])("falls back to a safe limit for %s", async (query, limit) => {
    expect(await (await get(`/api/libraries?${query}`)).json()).toMatchObject({ limit });
  });

  it("returns an empty page past the end", async () => {
    expect(await (await get("/api/libraries?offset=999999999999")).json()).toMatchObject({ total: 3, items: [] });
  });

  it("decodes names with an encoded slash and still answers 404", async () => {
    const response = await get("/api/libraries/%40scope%2Fname");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "not_found" });
  });

  it("ignores unknown query parameters", async () => {
    expect((await get("/api/libraries?foo=bar&category=MISTAGGED_VERSION")).status).toBe(200);
  });

  // SPEC §5 documents the filter as ?status=; ?category= is the same filter.
  it("accepts status= as the filter SPEC §5 names", async () => {
    const byStatus = await (await get("/api/libraries?status=MISTAGGED_VERSION")).json();
    const byCategory = await (await get("/api/libraries?category=MISTAGGED_VERSION")).json();
    expect(byStatus).toEqual(byCategory);
    expect((await get("/api/libraries?status=nope")).status).toBe(400);
  });
});


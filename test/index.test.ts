import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("worker fetch handler", () => {
  it("answers GET / with a health payload", async () => {
    const response = await exports.default.fetch("https://cdnjs-doctor.test/");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ name: "cdnjs-doctor", status: "ok" });
  });

  it("answers unknown routes with 404", async () => {
    const response = await exports.default.fetch("https://cdnjs-doctor.test/nope");

    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });
});

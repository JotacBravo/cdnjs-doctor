import { describe, expect, it } from "vitest";
import {
  BudgetExceededError,
  request,
  HttpError,
  SubrequestBudget,
  USER_AGENT,
  type HttpClient,
} from "../../src/sources/http";

type Step = Response | Error | "hang";

/** A fetch that plays back responses in order and records each request. */
function fakeFetch(steps: Step[]) {
  const calls: { url: string; method: string | undefined; body: unknown; headers: Headers }[] = [];
  const fn = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    calls.push({ url, method: init?.method, body: init?.body, headers: new Headers(init?.headers) });
    const step = steps.shift();
    if (step === undefined) throw new Error("unexpected request");
    if (step === "hang") {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new Error("aborted"));
        });
      });
    }
    return step instanceof Error ? Promise.reject(step) : Promise.resolve(step);
  };
  return { fetch: fn, calls };
}

function client(steps: Step[], overrides: Partial<HttpClient> = {}) {
  const fake = fakeFetch(steps);
  const sleeps: number[] = [];
  const c: HttpClient = {
    fetch: fake.fetch,
    budget: new SubrequestBudget(100),
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    ...overrides,
  };
  return { client: c, calls: fake.calls, sleeps };
}

const URL_ = "https://registry.example/pkg";

describe("request", () => {
  it("sends the User-Agent and conditional headers", async () => {
    const { client: c, calls } = client([new Response("ok")]);
    await request(c, URL_, { etag: '"abc"', accept: "application/json" });

    expect(calls[0]?.headers.get("user-agent")).toBe(USER_AGENT);
    expect(calls[0]?.headers.get("if-none-match")).toBe('"abc"');
    expect(calls[0]?.headers.get("accept")).toBe("application/json");
  });

  it("sends POST bodies and extra headers, keeping its own User-Agent", async () => {
    const { client: c, calls } = client([new Response("{}")]);
    await request(c, URL_, {
      method: "POST",
      body: '{"query":"{}"}',
      headers: { authorization: "bearer t", "user-agent": "ignored" },
    });

    expect(calls[0]).toMatchObject({ method: "POST", body: '{"query":"{}"}' });
    expect(calls[0]?.headers.get("authorization")).toBe("bearer t");
    expect(calls[0]?.headers.get("user-agent")).toBe(USER_AGENT);
  });

  it("retries a 403 that carries Retry-After (GitHub secondary rate limit)", async () => {
    const { client: c, sleeps } = client([
      new Response(null, { status: 403, headers: { "retry-after": "2" } }),
      new Response("ok"),
    ]);

    expect((await request(c, URL_)).status).toBe(200);
    expect(sleeps).toEqual([2000]);
  });

  it("returns a plain 403 to the caller", async () => {
    const { client: c, calls } = client([new Response(null, { status: 403 })]);

    expect((await request(c, URL_)).status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it("returns 304 and 404 to the caller without retrying", async () => {
    const { client: c, calls } = client([new Response(null, { status: 304 }), new Response(null, { status: 404 })]);

    expect((await request(c, URL_)).status).toBe(304);
    expect((await request(c, URL_)).status).toBe(404);
    expect(calls).toHaveLength(2);
  });

  it("retries 5xx with exponential backoff", async () => {
    const { client: c, calls, sleeps } = client([
      new Response(null, { status: 502 }),
      new Response(null, { status: 503 }),
      new Response("ok"),
    ]);

    const res = await request(c, URL_);
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([500, 1000]);
  });

  it("waits for Retry-After on 429", async () => {
    const { client: c, sleeps } = client([
      new Response(null, { status: 429, headers: { "retry-after": "7" } }),
      new Response("ok"),
    ]);

    await request(c, URL_);
    expect(sleeps).toEqual([7000]);
  });

  it("gives up at once when Retry-After is longer than it will wait", async () => {
    const { client: c, calls } = client([new Response(null, { status: 429, headers: { "retry-after": "3600" } })]);

    await expect(request(c, URL_)).rejects.toMatchObject({ name: "HttpError", status: 429, attempts: 1 });
    expect(calls).toHaveLength(1);
  });

  it("throws HttpError after the last retry", async () => {
    const steps = Array.from({ length: 4 }, () => new Response(null, { status: 500 }));
    const { client: c, calls, sleeps } = client(steps);

    const error = await request(c, URL_).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ status: 500, attempts: 4 });
    expect(calls).toHaveLength(4);
    expect(sleeps).toEqual([500, 1000, 2000]);
  });

  it("retries network errors and reports them as status null", async () => {
    const { client: c } = client([new Error("connection reset"), new Error("connection reset")], { retries: 1 });

    await expect(request(c, URL_)).rejects.toMatchObject({ status: null, attempts: 2 });
  });

  it("times out a request that never answers", async () => {
    const { client: c } = client(["hang"], { retries: 0, timeoutMs: 10 });

    await expect(request(c, URL_)).rejects.toBeInstanceOf(HttpError);
  });

  it("never makes more requests than the budget allows, retries included", async () => {
    const steps = Array.from({ length: 4 }, () => new Response(null, { status: 503 }));
    const budget = new SubrequestBudget(2);
    const { client: c, calls } = client(steps, { budget });

    await expect(request(c, URL_)).rejects.toBeInstanceOf(BudgetExceededError);
    expect(calls).toHaveLength(2);
    expect(budget.remaining).toBe(0);
  });
});

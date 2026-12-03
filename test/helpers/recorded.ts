import { SubrequestBudget, type HttpClient } from "../../src/sources/http";

/** Shape of test/fixtures/http/*.json: a real response, recorded once. */
export interface Recorded {
  status: number;
  headers?: Record<string, string | null>;
  body: unknown;
}

export interface SeenRequest {
  url: string;
  method: string;
  headers: Headers;
  body: string | undefined;
}

export function toResponse(recorded: Recorded): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(recorded.headers ?? {})) {
    if (value !== null) headers.set(key, value);
  }
  const body = recorded.status === 304 || recorded.body === null ? null : JSON.stringify(recorded.body);
  return new Response(body, { status: recorded.status, headers });
}

/** An HttpClient whose fetch plays back responses in order and records what was asked. */
export function replay(responses: (Recorded | Response)[], budget = 20) {
  const seen: SeenRequest[] = [];
  const client: HttpClient = {
    budget: new SubrequestBudget(budget),
    sleep: () => Promise.resolve(),
    fetch: (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({
        url: input instanceof Request ? input.url : input.toString(),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      const next = responses.shift();
      if (next === undefined) return Promise.reject(new Error("unexpected request"));
      return Promise.resolve(next instanceof Response ? next : toResponse(next));
    },
  };
  return { client, seen };
}

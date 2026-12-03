export { RunCoordinator } from "./coordinator/coordinator";

/** There is one coordinator for the whole service. */
export const COORDINATOR_NAME = "main";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export default {
  fetch(request) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return json({ name: "cdnjs-doctor", status: "ok" });
    }

    return json({ error: "not_found" }, 404);
  },

  async scheduled(controller, env) {
    // The run is named after the day the cron was due, not when it ran.
    const date = new Date(controller.scheduledTime).toISOString().slice(0, 10);
    const outcome = await env.COORDINATOR.getByName(COORDINATOR_NAME).startRun(date);
    if (!outcome.started) console.log(JSON.stringify({ event: "run_not_started", date, reason: outcome.reason }));
  },
} satisfies ExportedHandler<Env>;

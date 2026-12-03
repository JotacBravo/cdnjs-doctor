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

  scheduled(controller) {
    // TODO: start a run on the RunCoordinator.
    console.log(
      JSON.stringify({
        event: "scheduled",
        cron: controller.cron,
        scheduledTime: new Date(controller.scheduledTime).toISOString(),
      }),
    );
  },
} satisfies ExportedHandler<Env>;

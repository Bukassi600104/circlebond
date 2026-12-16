import { registerCircles } from "./circles";
import { registerFees } from "./fees";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  ApiError,
  fail,
  denied,
  quota,
  one,
  type Env,
  type Bindings,
} from "./shared";
import { identify, registerAuth } from "./auth";
import { registerUploads, cleanUploads } from "./uploads";

const root = new Hono<Env>(),
  api = new Hono<Env>();
root.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "private, no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
});
root.onError((err, c) => {
  if (err instanceof ApiError)
    return c.json({ error: err.message, code: err.code }, err.status as 400);
  if (c.env.ENVIRONMENT === "local")
    console.error(err.name, err.message.slice(0, 200));
  return c.json(
    {
      error: "We could not finish this now. Please try again.",
      code: "SERVICE_FAILURE",
    },
    500,
  );
});
root.notFound((c) =>
  c.json({ error: "Page not found.", code: "NOT_FOUND" }, 404),
);
api.use(
  "*",
  bodyLimit({
    maxSize: 128 * 1024,
    onError: () =>
      fail(413, "REQUEST_TOO_LARGE", "Please upload the photo directly."),
  }),
);
api.get("/health", async (c) => {
  await one(c.env.DB, "SELECT 1");
  return c.json({ ok: true });
});
api.use("*", async (c, next) => {
  const origin = c.req.header("Origin");
  if (!["GET", "HEAD"].includes(c.req.method)) {
    if (
      origin &&
      origin !== c.env.APP_ORIGIN &&
      origin !== new URL(c.req.url).origin
    )
      denied();
    if (c.req.header("Cookie") && !origin && !c.req.header("Authorization"))
      denied();
  }
  await quota(
    c.env.DB,
    "ip:" + (c.req.header("CF-Connecting-IP") || "local"),
    240,
    60000,
  );
  c.set("userId", await identify(c));
  await next();
});
registerAuth(api);
registerCircles(api);
registerFees(api);
registerUploads(api);
root.route("/api/v1", api);
export default {
  fetch: root.fetch,
  async scheduled(controller: ScheduledController, env: Bindings) {
    await cleanUploads(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<Bindings>;

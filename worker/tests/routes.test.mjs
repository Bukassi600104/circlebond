import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { fixture } from "./fixture.mjs";
import { bundle } from "../scripts/build.mjs";
import { rehearse } from "../../scripts/migration/rehearse.mjs";
for (const restored of [false, true])
  test(
    (restored ? "After an encrypted restore: " : "") +
      "Every Worker operation runs in Miniflare and the legacy API inventory maps to Workers or cron",
    async (t) => {
      const index = await readFile(
        new URL("../src/index.ts", import.meta.url),
        "utf8",
      );
      const instrumented = await bundle(
        false,
        index.replace(
          'root.route("/api/v1", api);',
          'root.get("/api/v1/__inventory",c=>c.json(api.routes.filter(r=>r.method!=="ALL").map(r=>r.method+" "+r.path)));root.route("/api/v1", api);',
        ),
      );
      const f = await fixture({ script: instrumented });
      t.after(f.close);
      if (restored) {
        const report = await rehearse(f);
        assert.equal(report.restored.counts.receipts, 3);
        assert.equal(report.restored.files, 11);
        assert.equal(report.restored.confirmed, 70000);
      }
      const routes = await (await f.request("/__inventory")).json();
      const normalize = (path) => path.replace(/:[^/]+/g, ":param");
      const available = new Set(routes.map(normalize));
      assert.equal(available.size, routes.length);
      const root = new URL("../../app/api/", import.meta.url);
      let count = 0;
      for (const file of await readdir(root, { recursive: true })) {
        const name = file.replaceAll("\\", "/");
        if (!name.endsWith("/route.ts")) continue;
        const code = await readFile(new URL(name, root), "utf8");
        for (const [, verb] of code.matchAll(
          /^export (?:async )?function (GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/gm,
        )) {
          count++;
          const path = name
            .replace(/^v1\//, "")
            .replace("/route.ts", "")
            .replace(/\[[^\]]+\]/g, ":param")
            .replace("payments/paystack/webhook", "payments/monnify/webhook");
          if (
            ["jobs/notifications/deadlines", "jobs/retention"].includes(path)
          ) {
            assert.equal((await f.request("/" + path)).status, 404);
            continue;
          }
          assert.ok(available.has(verb + " /" + path), verb + " " + path);
        }
      }
      assert.equal(count, 65);
      const failed = [];
      for (const route of routes) {
        const [method, pattern] = route.split(" ");
        const path = pattern.replace(/:[^/]+/g, "unknown");
        const res = await f.request(path, {
          method,
          ...(method === "GET" ? {} : { body: {} }),
        });
        const expected =
          pattern === "/health" || pattern === "/pricing"
            ? [200]
            : pattern.startsWith("/auth/google") ||
                pattern.startsWith("/payments/")
              ? [503]
              : pattern.includes("/:token")
                ? [404]
                : [
                      "/auth/email-otp/request",
                      "/auth/email-otp/verify",
                      "/auth/session",
                    ].includes(pattern) && method === "POST"
                  ? [400, 401]
                  : [401];
        if (
          !expected.includes(res.status) ||
          !res.headers.get("Cache-Control")?.includes("no-store")
        )
          failed.push([route, res.status, res.headers.get("Cache-Control")]);
        await res.arrayBuffer();
      }
      assert.deepEqual(failed, []);
      t.diagnostic(
        count +
          " original operations mapped, " +
          routes.length +
          " Worker operations exercised, two HTTP cron routes retired",
      );
    },
  );

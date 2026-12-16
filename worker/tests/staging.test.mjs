import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
test("Sandbox locks private routes, allows health and leaves webhook verification to Monnify", async (t) => {
  const secret = crypto.randomUUID();
  const f = await fixture({
    bindings: { ENVIRONMENT: "sandbox", STAGING_ACCESS_TOKEN: secret },
  });
  t.after(f.close);
  assert.equal((await f.request("/health")).status, 200);
  assert.equal((await f.request("/pricing")).status, 403);
  assert.equal(
    (await f.request("/pricing", { headers: { "X-Staging-Token": "invalid" } }))
      .status,
    403,
  );
  assert.equal(
    (await f.request("/pricing", { headers: { "X-Staging-Token": secret } }))
      .status,
    200,
  );
  assert.equal(
    (await f.request("/payments/monnify/webhook", { body: {} })).status,
    503,
  );
  assert.equal(
    (
      await f.request("/auth/email-otp/request", {
        body: { email: "user@example.test", purpose: "sign-in" },
      })
    ).status,
    403,
  );
  assert.equal(f.mail.length, 0);
});

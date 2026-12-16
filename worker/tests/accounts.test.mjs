import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
test("Private export excludes credentials, privacy workflow and admin permissions are enforced", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const a = await f.creator(),
    b = await f.creator();
  const req = (u, path, body) => f.request(path, { token: u.token, body });
  const privacy = "/account/privacy-requests",
    owner = "/owner/privacy-requests",
    action = "/owner/actions",
    purpose = "fraud";
  const out = await req(b, "/account/export");
  assert.equal(out.status, 200);
  const data = await out.json();
  assert.equal(data.profile[0].id, b.id);
  for (const text of [a.email, b.token, "signed_session"])
    assert.ok(!JSON.stringify(data).includes(text));
  const post = await req(b, privacy, { kind: "deletion" });
  assert.equal(post.status, 201);
  const { request } = await post.json();
  assert.equal((await req(b, privacy, { kind: "deletion" })).status, 409);
  assert.equal((await (await req(a, privacy)).json()).requests.length, 0);
  assert.equal((await req(b, owner, { id: request.id })).status, 403);
  assert.equal((await req(a, "/owner/reports")).status, 403);
  await f.db.prepare("UPDATE users SET is_admin=1 WHERE id=?").bind(a.id).run();
  assert.equal((await (await req(a, owner)).json()).requests.length, 1);
  assert.equal((await req(a, owner, { id: request.id })).status, 200);
  assert.equal(
    (await req(a, "/owner/user-search", { identifier: b.email, purpose }))
      .status,
    200,
  );
  assert.equal(
    (await req(a, "/owner/export", { purpose, report: "platform_summary" }))
      .status,
    200,
  );
  const suspend = {
    action: "suspend_user",
    userId: b.id,
    purpose,
    reason: "fraud_risk",
  };
  assert.equal((await req(b, action, suspend)).status, 403);
  assert.equal((await req(a, action, suspend)).status, 200);
  assert.equal((await req(b, "/account/export")).status, 401);
  assert.ok(
    (await f.db.prepare("SELECT count(*) n FROM admin_events").first()).n >= 4,
  );
});

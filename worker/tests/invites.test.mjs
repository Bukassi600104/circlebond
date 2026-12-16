import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "./fixture.mjs";
test("Guest links hide bank details, and two last-seat acceptances never oversubscribe", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const owner = await f.creator(),
    a = await f.creator(),
    b = await f.creator();
  const id = await f.draft(owner, {
    status: "ACTIVE",
    member_limit: 2,
    target: 3001,
  });
  const base = "/circles/" + id + "/invitations";
  const issue = async () => {
    const r = await f.request(base, { token: owner.token, body: {} });
    assert.equal(r.status, 201);
    return (await r.json()).token;
  };
  const tokens = [await issue(), await issue()];
  const url = (i) => "/invitations/" + tokens[i];
  const { circle } = await (await f.request(url(0))).json();
  assert.equal(circle.share, 1500);
  assert.deepEqual(
    Object.keys(circle).sort(),
    [
      "name",
      "description",
      "type",
      "invitedBy",
      "category",
      "hasCover",
      "share",
      "deadline",
      "memberCount",
      "approvalRequired",
    ].sort(),
  );
  assert.equal((await f.request(base, { token: a.token })).status, 404);
  const list = await (await f.request(base, { token: owner.token })).text();
  assert.ok(!tokens.some((k) => list.includes(k)));
  const join = (i, token) =>
    f.request(url(i) + "/respond", { token, body: { action: "accept" } });
  assert.equal((await join(0, owner.token)).status, 409);
  const results = await Promise.all([join(0, a.token), join(1, b.token)]);
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  assert.ok(results.some((r) => [409, 404].includes(r.status)));
  assert.equal((await f.request(url(0))).status, 404);
  const row = await f.db
    .prepare(
      "SELECT count(*) n,sum(share) total FROM memberships WHERE circle_id=?",
    )
    .bind(id)
    .first();
  assert.equal(row.n, 2);
  assert.equal(row.total, 3001);
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM invitations WHERE status='used'")
        .first()
    ).n,
    1,
  );
});
test("A targeted invite requires the intended member, then creator approval", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const owner = await f.creator(),
    invitee = await f.creator(),
    other = await f.creator();
  const id = await f.draft(owner, {
    status: "ACTIVE",
    type: "SUPPORT",
    approval: 1,
  });
  const base = "/circles/" + id + "/invitations";
  const issue = async (body) => f.request(base, { token: owner.token, body });
  assert.equal((await issue({ phone: "080000000" })).status, 400);
  const uk = await issue({ phone: "+447911123456" });
  assert.equal(uk.status, 201);
  const revoke = await f.request(base + "/" + (await uk.json()).id, {
    token: owner.token,
    method: "PATCH",
    body: { action: "revoke" },
  });
  assert.equal(revoke.status, 200);
  const inv = await (
    await issue({ email: invitee.email.toUpperCase() })
  ).json();
  const respond = (token) =>
    f.request("/invitations/" + inv.token + "/respond", {
      token,
      body: { action: "accept" },
    });
  assert.equal((await respond(other.token)).status, 403);
  assert.equal((await (await respond(invitee.token)).json()).status, "pending");
  assert.equal(
    (await f.request("/circles/" + id, { token: invitee.token })).status,
    404,
  );
  const approve = (token) =>
    f.request("/circles/" + id + "/members", {
      token,
      body: { action: "approve", invitationId: inv.id },
    });
  assert.equal((await approve(other.token)).status, 404);
  assert.equal((await approve(owner.token)).status, 200);
  assert.equal((await approve(owner.token)).status, 409);
  assert.equal(
    (await f.request("/circles/" + id, { token: invitee.token })).status,
    200,
  );
});

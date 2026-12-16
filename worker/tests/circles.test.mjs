import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";

test("Circle reads require membership, redact Support amounts and count only confirmed payments", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const owner = await f.creator(),
    member = await f.creator();
  const id = await f.draft(owner, {
    type: "SUPPORT",
    show_target: 0,
    show_total: 0,
    status: "ACTIVE",
  });
  const path = "/circles/" + id;
  assert.equal((await f.request(path)).status, 401);
  assert.equal((await f.request(path, { token: member.token })).status, 404);
  await f.db
    .prepare(
      "INSERT INTO memberships(circle_id,user_id,joined_at) VALUES(?,?,?)",
    )
    .bind(id, member.id, Date.now())
    .run();
  await f.db
    .prepare("UPDATE circles SET member_count=2 WHERE id=?")
    .bind(id)
    .run();
  for (const status of ["pending", "confirmed"]) {
    await f.db
      .prepare(
        "INSERT INTO receipts(id,circle_id,user_id,upload_id,amount,status) VALUES(?,?,?,?,?,?)",
      )
      .bind(
        crypto.randomUUID(),
        id,
        member.id,
        crypto.randomUUID(),
        400,
        status,
      )
      .run();
  }
  const result = await f.request(path, { token: member.token });
  assert.match(result.headers.get("cache-control"), /no-store/);
  const { circle } = await result.json();
  assert.equal(circle.currentAmount, null);
  assert.equal(circle.targetAmount, null);
  const list = await (
    await f.request("/circles", { token: owner.token })
  ).json();
  assert.equal(list.circles[0].currentAmount, 400);
  assert.equal(
    (await f.request("/circles?cursor=-1", { token: owner.token })).status,
    400,
  );
});

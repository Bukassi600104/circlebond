import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
test("Collector-only review, rejection and instalments update the ledger once", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const owner = await f.creator(),
    collector = await f.creator(),
    member = await f.creator(),
    outside = await f.creator();
  const id = await f.draft(owner, {
    status: "ACTIVE",
    target: 3000,
    member_limit: 3,
    member_count: 3,
  });
  for (const user of [collector, member])
    await f.db
      .prepare(
        "INSERT INTO memberships(circle_id,user_id,share,joined_at) VALUES(?,?,1000,?)",
      )
      .bind(id, user.id, Date.now())
      .run();
  const req = (u, path, body) =>
    f.request("/circles/" + id + path, { token: u.token, body });
  const bank = {
    paymentBankName: "Test bank",
    paymentAccountNumber: "0000000000",
    paymentAccountName: "Test",
  };
  assert.equal(
    (await req(member, "/collector", { ...bank, userId: collector.id })).status,
    403,
  );
  assert.equal(
    (await req(owner, "/collector", { ...bank, userId: outside.id })).status,
    409,
  );
  assert.equal(
    (await req(owner, "/collector", { ...bank, userId: collector.id })).status,
    200,
  );
  assert.equal((await req(outside, "/payment-account")).status, 404);
  assert.equal(
    (await (await req(member, "/payment-account")).json()).account.collectorId,
    collector.id,
  );
  const upload = async (u, amount) => {
    const uploadId = crypto.randomUUID();
    await f.db
      .prepare(
        "INSERT INTO uploads(id,user_id,circle_id,purpose,status) VALUES(?,?,?,'receipt','ready')",
      )
      .bind(uploadId, u.id, id)
      .run();
    assert.equal(
      (await req(outside, "/receipts", { uploadId, amount })).status,
      404,
    );
    const r = await req(u, "/receipts", { uploadId, amount });
    assert.equal(r.status, 201);
    const { id: receiptId } = await r.json();
    assert.ok(receiptId);
    assert.equal((await req(u, "/receipts", { uploadId, amount })).status, 409);
    return "/receipts/" + receiptId + "/review";
  };
  const balance = async () => (await req(member, "/balance")).json();
  const first = await upload(member, 300);
  assert.equal((await balance()).currentAmount, 0);
  assert.equal(
    (await balance()).members.find((m) => m.id === member.id).receiptUploaded,
    true,
  );
  assert.equal((await req(owner, first, { decision: "confirm" })).status, 403);
  assert.equal(
    (await req(collector, first, { decision: "reject" })).status,
    400,
  );
  assert.equal(
    (
      await req(collector, first, {
        decision: "reject",
        rejectionReason: "Please show the date.",
      })
    ).status,
    200,
  );
  assert.equal(
    (await (await req(member, "/receipts")).json()).receipts[0].rejectionReason,
    "Please show the date.",
  );
  const second = await upload(member, 300);
  const race = await Promise.all([
    req(collector, second, { decision: "approve" }),
    req(collector, second, { decision: "approve" }),
  ]);
  assert.deepEqual(race.map((x) => x.status).sort(), [200, 409]);
  const partial = await balance();
  assert.equal(partial.currentAmount, 300);
  const mine = partial.members.find((m) => m.id === member.id);
  assert.equal(mine.remaining, 700);
  assert.equal(mine.progress, 0.3);
  assert.equal(mine.receiptUploaded, false);
  for (const [user, amount] of [
    [member, 700],
    [collector, 1000],
    [owner, 1000],
  ])
    assert.equal(
      (
        await req(collector, await upload(user, amount), {
          decision: "approve",
        })
      ).status,
      200,
    );
  assert.equal((await balance()).remaining, 0);
  assert.equal(
    (
      await f.db
        .prepare("SELECT status FROM circles WHERE id=?")
        .bind(id)
        .first()
    ).status,
    "TARGET_REACHED",
  );
  assert.equal(
    (
      await f.db
        .prepare(
          "SELECT count(*) n FROM notifications WHERE kind='target_reached'",
        )
        .first()
    ).n,
    3,
  );
  await f.cron(Date.now() + 86400000);
  assert.equal(
    (
      await f.db
        .prepare(
          "SELECT count(*) n FROM outbox WHERE channel='push' AND sent_at IS NOT NULL",
        )
        .first()
    ).n,
    0,
  );
  assert.ok(
    (
      await f.db
        .prepare(
          "SELECT count(*) n FROM outbox WHERE channel='push' AND skipped_at IS NOT NULL",
        )
        .first()
    ).n > 0,
  );
});
test("Private Support balances hide totals and individual progress", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const owner = await f.creator(),
    u = await f.creator();
  const id = await f.draft(owner, {
    type: "SUPPORT",
    status: "ACTIVE",
    show_target: 0,
    show_total: 0,
    hide_amounts: 1,
  });
  await f.db
    .prepare(
      "INSERT INTO memberships(circle_id,user_id,share,joined_at) VALUES(?,?,500,?)",
    )
    .bind(id, u.id, Date.now())
    .run();
  const b = await (
    await f.request("/circles/" + id + "/members", { token: u.token })
  ).json();
  assert.equal(b.currentAmount, null);
  assert.equal(b.remaining, null);
  assert.equal(b.targetAmount, null);
  assert.equal(b.members[0].share, null);
  assert.equal(b.members[0].progress, null);
  assert.equal(b.members[1].share, 500);
});

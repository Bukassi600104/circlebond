import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
test("Cron warns once, clears closed records at six months and preserves accounts", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const a = await f.creator(),
    id = await f.draft(a, { status: "ACTIVE", deadline: Date.now() - 1000 });
  const path = "/circles/" + id + "/lifecycle",
    get = async () => (await f.request(path, { token: a.token })).json();
  await f.cron(Date.now());
  assert.equal(
    (
      await f.db
        .prepare("SELECT count(*) n FROM notifications WHERE kind='deadline'")
        .first()
    ).n,
    1,
  );
  const res = await f.request(path, {
    token: a.token,
    body: { action: "close" },
  });
  assert.equal(res.status, 200);
  const { purgeAt, closedAt } = await get();
  assert.ok(purgeAt - closedAt >= 181 * 86400000);
  await f.db
    .prepare(
      "INSERT INTO receipts(id,circle_id,user_id,upload_id,amount,status) VALUES('test',?,?,'upload',100,'confirmed')",
    )
    .bind(id, a.id)
    .run();
  f.mail.length = 0;
  const warn = purgeAt - 30 * 86400000;
  await f.cron(warn - 1);
  assert.equal(f.mail.length, 0);
  await f.cron(warn);
  await f.cron(warn + 1000);
  assert.equal(f.mail.length, 1);
  assert.match(f.mail[0].text, /Download/);
  await f.cron(purgeAt - 1);
  assert.ok(await f.db.prepare("SELECT id FROM receipts").first());
  await f.cron(purgeAt);
  assert.equal(await f.db.prepare("SELECT id FROM receipts").first(), null);
  assert.equal((await get()).purgedAt, purgeAt);
});
test("Deletion needs unanimous OK or expiry without an objection", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const a = await f.creator(),
    b = await f.creator();
  for (const mode of ["ok", "expiry", "object"]) {
    const id = await f.draft(a, { status: "ACTIVE" });
    await f.db
      .prepare(
        "INSERT INTO memberships(circle_id,user_id,joined_at) VALUES(?,?,?)",
      )
      .bind(id, b.id, Date.now())
      .run();
    const call = (u, action) =>
      f.request("/circles/" + id + "/lifecycle", {
        token: u.token,
        body: { action },
      });
    const exists = () =>
      f.db.prepare("SELECT id FROM circles WHERE id=?").bind(id).first();
    assert.equal((await call(b, "delete")).status, 403);
    const { deletionAt } = await (await call(a, "delete")).json();
    assert.ok(deletionAt > Date.now() + 71 * 3600000);
    await call(a, "ok");
    assert.ok(await exists());
    if (mode === "ok") await call(b, "ok");
    else {
      if (mode === "object")
        assert.equal((await call(b, "object")).status, 200);
      await f.cron(deletionAt - 1);
      assert.ok(await exists());
      await f.cron(deletionAt);
      if (mode === "object") {
        assert.ok(await exists());
        await call(b, "withdraw");
      }
    }
    assert.equal(await exists(), null);
  }
  assert.equal(
    (await f.db.prepare("SELECT count(*) n FROM users").first()).n,
    2,
  );
});

test("Support pledges cannot drop below confirmed money and closing disables member changes", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const a = await f.creator(),
    b = await f.creator(),
    id = await f.draft(a, { type: "SUPPORT", status: "ACTIVE" });
  const run = (q, ...args) =>
    f.db
      .prepare(q)
      .bind(...args)
      .run();
  await run(
    "INSERT INTO memberships(circle_id,user_id,joined_at) VALUES(?,?,?)",
    id,
    b.id,
    Date.now(),
  );
  const call = (user, path, body) =>
    f.request("/circles/" + id + path, { token: user.token, body });
  await run(
    "INSERT INTO receipts(id,circle_id,user_id,amount,status,upload_id) VALUES('r',?,?,7000,'confirmed','file')",
    id,
    b.id,
  );
  assert.equal(
    (await call(b, "/support/pledge", { amount: 6000 })).status,
    409,
  );
  assert.equal(
    (await call(b, "/support/pledge", { amount: 10000 })).status,
    200,
  );
  const update = { body: "Thank you for your support." };
  assert.equal((await call(b, "/support/updates", update)).status, 403);
  assert.equal((await call(a, "/support/updates", update)).status, 201);
  assert.equal((await call(b, "/support/complete", {})).status, 403);
  assert.equal((await call(a, "/support/complete", {})).status, 200);
  assert.equal(
    (await call(b, "/support/pledge", { amount: 11000 })).status,
    409,
  );
  const state = await (await call(a, "/lifecycle")).json();
  assert.equal(state.status, "COMPLETED");
  assert.ok(state.purgeAt > state.closedAt);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
test("Only creators set reminder dates. Reminders respect mute, balances, ownership and retries", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const a = await f.creator(),
    b = await f.creator(),
    id = await f.draft(a, {
      status: "ACTIVE",
      deadline: Date.now() + 86400000,
    });
  await f.db
    .prepare(
      "INSERT INTO memberships(circle_id,user_id,share,joined_at) VALUES(?,?,100000,?)",
    )
    .bind(id, b.id, Date.now())
    .run();
  await f.db
    .prepare(
      "INSERT INTO receipts(id,circle_id,user_id,upload_id,amount,status) VALUES(?,?,?,?,70000,'confirmed')",
    )
    .bind(crypto.randomUUID(), id, b.id, crypto.randomUUID())
    .run();
  const path = "/circles/" + id;
  const call = (u, p, body, method = "PATCH") =>
    f.request(p, { token: u.token, body, method });
  const get = async (u, p) => (await f.request(p, { token: u.token })).json();
  assert.equal(
    (await call(b, path + "/settings", { slowSeconds: 4 })).status,
    403,
  );
  assert.equal(
    (await call(a, path + "/settings", { slowSeconds: 4 })).status,
    200,
  );
  assert.equal(
    (await call(a, path + "/reminders", { firstDays: 1, lastDays: 1 })).status,
    400,
  );
  assert.equal(
    (await call(a, path + "/reminders", { firstDays: 5 })).status,
    200,
  );
  const settings = await get(b, path + "/settings");
  assert.equal(settings.firstDays, 5);
  assert.equal(settings.slowSeconds, 4);
  const send = async () =>
    (
      await call(a, path + "/reminders", { recipientIds: [b.id, b.id] }, "POST")
    ).json();
  for (const muted of [true, false]) {
    assert.equal(
      (await call(b, path + "/notifications/mute", { muted })).status,
      200,
    );
    assert.equal((await send()).sent, muted ? 0 : 1);
  }
  assert.equal((await send()).sent, 0);
  const inbox = async () => (await get(b, "/notifications")).notifications;
  const [notice] = await inbox();
  assert.match(notice.body, /₦30,000/);
  const url = "/notifications/" + notice.id;
  assert.equal((await call(a, url, { action: "dismiss" })).status, 404);
  assert.equal(
    (await call(b, "/notifications/read-all", {}, "POST")).status,
    200,
  );
  assert.ok((await inbox())[0].readAt);
  assert.equal((await call(b, url, { action: "dismiss" })).status, 200);
  assert.deepEqual(await inbox(), []);
});

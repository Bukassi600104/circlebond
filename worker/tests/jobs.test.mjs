import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
test("Lagos cron sends only the unpaid amount, once per circle, and skips settled members", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const u = await f.creator(),
    now = Date.now(),
    start = Date.UTC(2027, 0, 2, 7);
  await f.db
    .prepare(
      "INSERT INTO devices(token,user_id,platform,provider,updated_at) VALUES(?,?,'ios','expo',?)",
    )
    .bind(crypto.randomUUID(), u.id, now)
    .run();
  for (let i = 0; i < 3; i++) {
    const id = await f.draft(u, {
      status: "ACTIVE",
      deadline: start + 3 * 86400000 + 3600000,
      target: 300000,
    });
    for (const status of ["confirmed", "pending"]) {
      await f.db
        .prepare(
          "INSERT INTO receipts(id,circle_id,user_id,upload_id,amount,status) VALUES(?,?,?,?,?,?)",
        )
        .bind(
          crypto.randomUUID(),
          id,
          u.id,
          crypto.randomUUID(),
          i === 2 ? 100000 : 70000,
          status,
        )
        .run();
    }
  }
  f.mail.length = 0;
  for (const time of [start - 60000, start, start + 900000]) {
    const result = await f.cron(time);
    assert.equal(result.outcome, "ok");
    assert.equal(f.mail.length, time < start ? 0 : 2);
  }
  const reminders = () =>
    f.push.filter(([message]) => message.body.includes("left to pay"));
  assert.equal(
    f.push.filter(([message]) => message.body.includes("made a payment"))
      .length,
    3,
  );
  assert.equal(reminders().length, 2);
  assert.equal(f.push.length, 5);
  assert.match(f.mail[0].text, /₦30,000/);
  for (const [message] of reminders()) assert.match(message.body, /₦30,000/);
  assert.equal(
    (
      await f.db
        .prepare(
          "SELECT COUNT(*) n FROM notifications WHERE kind='reminder' AND body LIKE '%30,000%'",
        )
        .first()
    ).n,
    2,
  );
  await f.cron(start + 3 * 86400000);
  assert.equal(reminders().length, 4);
  assert.equal(f.push.length, 7);
  assert.equal(f.mail.length, 4);
});

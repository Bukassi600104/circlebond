import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
test("Ceremony orders enforce category prices, private delivery lists, 25 buyer limit and deadline", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const a = await f.creator(),
    b = await f.creator(),
    id = await f.draft(a, { type: "ASO_EBI" });
  const call = (u, path, body) =>
    f.request("/circles/" + id + "/aso-ebi/" + path, { token: u.token, body });
  const run = (q, ...args) =>
    f.db
      .prepare(q)
      .bind(...args)
      .run();
  await run(
    "INSERT INTO uploads(id,user_id,circle_id,purpose,status) VALUES('f',?,?,'fabric','ready')",
    a.id,
    id,
  );
  const { id: categoryId } = await (
    await call(a, "categories", { name: "Friends", price: 5000 })
  ).json();
  const { id: fabricId } = await (
    await call(a, "fabrics", {
      name: "Lace",
      photoId: "f",
      categoryId,
      options: [{ yards: 6, price: 12000 }],
    })
  ).json();
  assert.ok(fabricId);
  await run(
    "INSERT INTO memberships(circle_id,user_id,joined_at) VALUES(?,?,?)",
    id,
    b.id,
    Date.now(),
  );
  await run(
    "UPDATE circles SET status='ACTIVE',fee_tier='typical' WHERE id=?",
    id,
  );
  await run(
    "WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<24) INSERT INTO orders(id,circle_id,price) SELECT 'old'||n,?,5000 FROM nums",
    id,
  );
  for (const u of [a, b])
    assert.equal((await call(u, "tier", { tierId: categoryId })).status, 200);
  assert.equal(
    (await (await call(b, "categories")).json()).options[0].yardPrice,
    12000,
  );
  const input = {
    name: "Ada",
    phone: "+14155552671",
    email: b.email,
    address: "=test",
    fabricId,
    yards: 6,
    price: 1,
  };
  // Historical records may lack delivery details. New orders never can.
  for (const address of [undefined, "   "]) {
    assert.equal((await call(b, "orders", { ...input, address })).status, 400);
  }
  assert.equal(
    (await f.db.prepare("SELECT COUNT(*) n FROM orders").first()).n,
    24,
  );
  const order = await call(b, "orders", input);
  assert.equal(order.status, 201);
  assert.equal((await order.json()).price, 12000);
  assert.equal((await call(a, "orders", input)).status, 409);
  assert.equal((await call(b, "orders")).status, 403);
  assert.match(await (await call(a, "orders?format=csv")).text(), /'=test/);
  assert.equal(
    (await call(a, "fulfilment", { memberId: b.id, status: "dispatched" }))
      .status,
    409,
  );
  await run("UPDATE circles SET fee_tier='large',deadline=1 WHERE id=?", id);
  assert.equal((await call(a, "orders", input)).status, 409);
  await run(
    "UPDATE circles SET deadline=? WHERE id=?",
    Date.now() + 86400000,
    id,
  );
  assert.equal((await call(a, "orders", input)).status, 201);
});

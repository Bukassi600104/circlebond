import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
test("Nigeria creation, free autosave, creator allocation, version race and owner privacy", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const creator = await f.creator(),
    other = await f.creator();
  const { token } = creator;
  const body = { name: "Birthday", memberLimit: 3, targetAmount: 3001 };
  assert.equal((await f.request("/circles/gift", { body })).status, 401);
  await f.db
    .prepare("UPDATE users SET country='GH' WHERE id=?")
    .bind(other.id)
    .run();
  assert.equal(
    (await f.request("/circles/gift", { token: other.token, body })).status,
    403,
  );
  assert.equal(
    (
      await f.request("/circles/gift", {
        token,
        body: { ...body, currency: "USD" },
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await f.request("/circles/gift", {
        token,
        body: { ...body, memberLimit: 101 },
      })
    ).status,
    400,
  );
  const res = await f.request("/circles/gift", { token, body });
  assert.equal(res.status, 201);
  const draft = await res.json();
  assert.equal(draft.creatorAmount, 1001);
  const path = "/circles/" + draft.id + "/draft";
  assert.equal((await f.request(path, { token: other.token })).status, 404);
  const patch = (creatorAmount) =>
    f.request(path, {
      method: "PATCH",
      token,
      body: {
        version: 1,
        contributionMode: "custom",
        creatorAmount,
        paymentBankName: "Test bank",
        paymentAccountName: "Test creator",
        paymentAccountNumber: "0000000000",
        giftTitle: "Bag",
        deadline: "2027-06-01",
      },
    });
  // Read each response immediately. A later fetch can discard an unread
  // Miniflare body while the other concurrent write is still in flight.
  const both = await Promise.all(
    [patch(200), patch(350)].map(async (pending) => {
      const response = await pending;
      return { status: response.status, data: await response.json() };
    }),
  );
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const saved = (await (await f.request(path, { token })).json()).draft;
  assert.equal(
    saved.creatorAmount,
    both.find((r) => r.status === 200).data.creatorAmount,
  );
  assert.equal(saved.giftTitle, "Bag");
  assert.equal(saved.version, 2);
  assert.equal(saved.paymentAccountNumber, "0000000000");
  assert.equal(
    new Date(saved.deadline).toISOString(),
    "2027-06-01T22:59:59.999Z",
  );
  assert.equal(
    (await f.db.prepare("SELECT COUNT(*) AS n FROM fee_attempts").first()).n,
    0,
  );
});
test("Support privacy settings and ceremony defaults survive draft readback", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const { token } = await f.creator();
  for (const path of ["/circles/support", "/circles/aso-ebi", "/circles"]) {
    const body = path.endsWith("support")
      ? {
          name: "Help",
          supportType: "medical_support",
          privateBeneficiary: true,
          showTargetToMembers: false,
        }
      : path.endsWith("aso-ebi")
        ? { name: "Wedding" }
        : { name: "Gift", type: "GIFT" };
    const r = await f.request(path, { body, token });
    assert.equal(r.status, 201);
    const { id } = await r.json();
    const read = (
      await (await f.request("/circles/" + id + "/draft", { token })).json()
    ).draft;
    assert.equal(read.requireApproval, false);
    if (read.type === "SUPPORT") {
      assert.equal(read.privateBeneficiary, true);
      assert.equal(read.showTargetToMembers, false);
    }
    if (read.type === "ASO_EBI") {
      assert.equal(read.memberLimit, 25);
      assert.equal(read.creatorAmount, 0);
    }
    assert.equal(
      (await f.request("/circles/" + id + "/activation", { token, body: {} }))
        .status,
      400,
    );
  }
});

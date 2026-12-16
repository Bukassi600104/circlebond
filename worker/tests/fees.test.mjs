import { Response } from "miniflare";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { fixture } from "./fixture.mjs";

const day = 86_400_000;
const webhook = "/payments/monnify/webhook";

async function setup(t, options = {}) {
  const bindings = {
    MONNIFY_MODE: "sandbox",
    MONNIFY_API_KEY: "MK_TEST_" + randomUUID(),
    MONNIFY_SECRET_KEY: randomUUID(),
    MONNIFY_CONTRACT_CODE: randomUUID(),
    APP_ORIGIN: "https://app.example.test",
    ...options,
  };
  const accessToken = randomUUID();
  const payments = new Map();
  const state = { queries: 0 };
  function ok(responseBody) {
    return Response.json({
      requestSuccessful: true,
      responseCode: "0",
      responseBody,
    });
  }
  async function provider(request) {
    const url = new URL(request.url);
    assert.equal(url.origin, "https://sandbox.monnify.com");
    if (url.pathname === "/api/v1/auth/login") {
      assert.equal(request.method, "POST");
      assert.equal(
        request.headers.get("authorization"),
        "Basic " +
          btoa(bindings.MONNIFY_API_KEY + ":" + bindings.MONNIFY_SECRET_KEY),
      );
      return ok({ accessToken });
    }
    assert.equal(request.headers.get("authorization"), "Bearer " + accessToken);
    if (url.pathname === "/api/v1/merchant/transactions/init-transaction") {
      assert.equal(request.method, "POST");
      const details = await request.json();
      const {
        amount,
        currencyCode,
        contractCode,
        paymentReference,
        redirectUrl,
      } = details;
      assert.equal(new URL(redirectUrl).origin, bindings.APP_ORIGIN);
      assert.equal(
        new URL(redirectUrl).searchParams.get("paymentReference"),
        paymentReference,
      );
      assert.equal(contractCode, bindings.MONNIFY_CONTRACT_CODE);
      assert.equal(currencyCode, "NGN");
      assert.equal(payments.has(paymentReference), false);
      const transactionReference = "MNFY|" + randomUUID();
      const checkoutUrl =
        state.url ??
        "https://sandbox.sdk.monnify.com/checkout/" + transactionReference;
      const result = {
        paymentReference,
        transactionReference,
        amountPaid: amount.toFixed(2),
        currencyCode,
        paymentStatus: "PAID",
      };
      payments.set(paymentReference, { details, result });
      return ok({ transactionReference, paymentReference, checkoutUrl });
    }
    assert.equal(request.method, "GET");
    assert.equal(url.pathname, "/api/v2/merchant/transactions/query");
    state.queries++;
    return ok(payments.get(url.searchParams.get("paymentReference")).result);
  }
  const f = await fixture({
    bindings,
    serviceBindings: { MONNIFY_TEST: provider },
  });
  t.after(() => f.close());
  const user = await f.creator();
  function post(id, path, json = {}, token = user.token) {
    return f.request(`/circles/${id}/${path}`, {
      method: "POST",
      token,
      body: JSON.stringify(json),
      headers: { "content-type": "application/json" },
    });
  }
  function notify(paymentReference, overrides = {}, suffix = "") {
    const { result } = payments.get(paymentReference);
    const eventData = {
      paymentReference,
      transactionReference: result.transactionReference,
      paymentStatus: "PAID",
      amountPaid: result.amountPaid,
      currency: "NGN",
      ...overrides,
    };
    const payload = JSON.stringify(
      { eventType: "SUCCESSFUL_TRANSACTION", eventData },
      null,
      2,
    );
    const signature = createHmac("sha512", bindings.MONNIFY_SECRET_KEY)
      .update(payload)
      .digest("hex");
    return f.request(webhook, {
      method: "POST",
      body: payload + suffix,
      headers: {
        "content-type": "application/json",
        "monnify-signature": signature,
      },
    });
  }
  function circle(id) {
    return f.db.prepare("SELECT * FROM circles WHERE id=?").bind(id).first();
  }
  async function json(id, path, data = {}) {
    const response = await post(id, path, data);
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  }
  return { ...f, user, post, json, notify, payments, circle, state };
}

test("NGN fee boundaries, 30 day blocks and six month ceremony", async (t) => {
  const f = await setup(t);
  const pricing = await (await f.request("/pricing")).json();
  assert.equal(pricing.currency, "NGN");
  assert.equal(pricing.upgradeNaira, 15000);
  for (const [type, sizes, fees] of [
    ["GIFT", [2, 10, 11, 30, 31, 100], [1500, 1500, 3500, 3500, 7500, 7500]],
    ["SUPPORT", [10, 11, 30, 31, 100], [1000, 2500, 2500, 5000, 5000]],
    ["ASO_EBI", [25, 26], [10000, 25000]],
  ]) {
    for (const [i, member_limit] of sizes.entries()) {
      const id = await f.draft(f.user, {
        type,
        member_limit,
        deadline: Date.now() + 30 * day,
      });
      const quote = await f.json(id, "quote");
      assert.equal(quote.totalNaira, fees[i]);
      assert.equal(quote.monthlyFeeNaira, fees[i] / 5);
      assert.equal(quote.extraMonths, 0);
    }
  }
  for (const [days, months] of [
    [31, 1],
    [60, 1],
    [61, 2],
    [180, 5],
  ]) {
    const id = await f.draft(f.user, {
      type: "ASO_EBI",
      member_limit: 25,
      deadline: Date.now() + days * day,
    });
    const quote = await f.json(id, "quote");
    assert.equal(quote.extraMonths, months);
    assert.equal(quote.totalNaira, 10000 + months * 2000);
  }
  assert.equal(f.payments.size, 0);
});

test("only the creator pays, prices come from D1, signed webhook and replay grant once", async (t) => {
  const f = await setup(t);
  const id = await f.draft(f.user);
  const other = await f.creator();
  for (const route of [
    "quote",
    "activation",
    "extensions",
    "upgrade",
    "activation/verify",
  ]) {
    assert.equal((await f.post(id, route, {}, other.token)).status, 403);
  }
  assert.equal(
    (await f.post(id, "quote", { purpose: "contribution" })).status,
    400,
  );
  assert.equal((await f.post(id, "activation", { version: -1 })).status, 409);
  const start = await f.json(id, "activation", {
    amount: 1,
    tier: "free",
    redirectUrl: "https://invalid.test",
  });
  const { paymentReference } = start;
  assert.equal(start.totalNaira, 1500);
  assert.equal(
    f.payments.get(paymentReference).details.customerEmail,
    f.user.email,
  );
  assert.equal(f.payments.get(paymentReference).details.amount, 1500);
  assert.deepEqual(await f.json(id, "activation"), start);
  assert.equal(f.payments.size, 1);
  assert.equal((await f.notify(paymentReference, {}, " ")).status, 401);
  assert.equal(
    (await f.notify(paymentReference, { currency: "USD" })).status,
    400,
  );
  assert.equal(
    (await f.notify(paymentReference, { amountPaid: "1500.01" })).status,
    400,
  );
  assert.equal(
    (await f.notify(paymentReference, { transactionReference: "other" }))
      .status,
    400,
  );
  assert.equal(f.state.queries, 0);
  assert.equal((await f.circle(id)).status, "DRAFT");
  const responses = await Promise.all([
    f.notify(paymentReference),
    f.notify(paymentReference),
    f.post(id, "activation/verify", { paymentReference }),
  ]);
  for (const r of responses) assert.equal(r.status, 200);
  const circle = await f.circle(id);
  assert.equal(circle.status, "ACTIVE");
  assert.equal(circle.fee_naira, 1500);
  assert.equal(circle.version, start.version + 1);
  assert.ok(circle.published_at);
  const queries = f.state.queries;
  assert.equal((await f.notify(paymentReference)).status, 200);
  assert.equal((await f.json(id, "activation/verify")).status, "active");
  assert.equal(f.state.queries, queries);
  assert.deepEqual(await f.circle(id), circle);
});

test("safe checkout URL, exact verification by both references, status, NGN and amount", async (t) => {
  const f = await setup(t);
  const id = await f.draft(f.user);
  f.state.url = "https://sandbox.sdk.monnify.com.example.test/checkout/wrong";
  assert.equal((await f.post(id, "activation")).status, 502);
  delete f.state.url;
  const { paymentReference } = await f.json(id, "activation");
  const payment = f.payments.get(paymentReference);
  const paid = payment.result;
  for (const wrong of [
    { currencyCode: "USD" },
    { currencyCode: undefined },
    { currencyCode: undefined, currency: "USD" },
    { currency: "USD", currencyCode: "NGN" },
    { currency: "NGN", currencyCode: "USD" },
    { currency: null, currencyCode: "NGN" },
    { amountPaid: 1499 },
    { amountPaid: 1501 },
    { amountPaid: "1500.001" },
    { paymentReference: "other" },
    { transactionReference: "other" },
  ]) {
    payment.result = { ...paid, ...wrong };
    assert.equal(
      (await f.post(id, "activation/verify", { paymentReference })).status,
      502,
    );
    assert.equal((await f.circle(id)).status, "DRAFT");
  }
  payment.result = { ...paid, paymentStatus: "PENDING" };
  assert.equal((await f.notify(paymentReference)).status, 503);
  assert.equal((await f.json(id, "activation/verify")).status, "pending");
  assert.equal((await f.circle(id)).status, "DRAFT");
  payment.result.paymentStatus = "EXPIRED";
  assert.equal((await f.json(id, "activation/verify")).status, "failed");
  const retry = await f.json(id, "activation");
  assert.notEqual(retry.paymentReference, paymentReference);
  assert.equal((await f.json(id, "activation/verify")).status, "active");
});

test("edited drafts require review after payment, with no second charge", async (t) => {
  const f = await setup(t);
  const id = await f.draft(f.user);
  const { paymentReference } = await f.json(id, "activation");
  await f.db
    .prepare("UPDATE circles SET version=version+1,member_limit=30 WHERE id=?")
    .bind(id)
    .run();
  assert.equal(
    (await f.json(id, "activation/verify", { paymentReference })).status,
    "review",
  );
  assert.equal((await f.circle(id)).status, "DRAFT");
  assert.equal((await f.post(id, "activation")).status, 409);
  assert.equal(f.payments.size, 1);
});

test("unconfigured or live mode on local cannot start or settle payments", async (t) => {
  for (const options of [
    { MONNIFY_SECRET_KEY: "" },
    { MONNIFY_MODE: "live" },
  ]) {
    const f = await setup(t, options);
    const id = await f.draft(f.user);
    assert.equal((await f.post(id, "activation")).status, 503);
    assert.equal((await f.post(id, "activation/verify")).status, 503);
    assert.equal((await f.circle(id)).status, "DRAFT");
    assert.equal(f.payments.size, 0);
  }
});

test("extensions use the current base fee, start at settlement, cannot stack by replay", async (t) => {
  const f = await setup(t);
  const id = await f.draft(f.user, {
    status: "ACTIVE",
    member_limit: 30,
    fee_tier: "30",
    fee_naira: 3500,
    published_at: Date.now() - 31 * day,
    deadline: Date.now() - day,
  });
  for (const months of [-1, 0, 1.2, "2"]) {
    assert.equal((await f.post(id, "extensions", { months })).status, 400);
  }
  const start = await f.json(id, "extensions", { months: 2 });
  assert.equal(start.totalNaira, 1400);
  const before = Date.now();
  assert.equal((await f.json(id, "activation/verify")).status, "active");
  const circle = await f.circle(id);
  assert.ok(
    circle.deadline >= before + 60 * day &&
      circle.deadline <= Date.now() + 60 * day,
  );
  assert.equal(circle.fee_naira, 3500);
  assert.equal((await f.notify(start.paymentReference)).status, 200);
  assert.equal((await f.circle(id)).deadline, circle.deadline);
  assert.equal((await f.post(id, "extensions", { months: 1 })).status, 409);
});

test("production cannot accept a sandbox webhook", async (t) => {
  const f = await fixture({
    bindings: {
      ENVIRONMENT: "production",
      MONNIFY_MODE: "sandbox",
      MONNIFY_API_KEY: "MK_TEST_" + randomUUID(),
      MONNIFY_SECRET_KEY: randomUUID(),
      MONNIFY_CONTRACT_CODE: randomUUID(),
    },
  });
  t.after(() => f.close());
  const response = await f.request(webhook, { method: "POST", body: {} });
  assert.equal(response.status, 503);
});

test("Monnify sandbox query with currency and decimal naira grants exactly once", async (t) => {
  const f = await setup(t);
  const id = await f.draft(f.user, { type: "SUPPORT" });
  const { paymentReference } = await f.json(id, "activation");
  const { result } = f.payments.get(paymentReference);
  delete result.currencyCode;
  result.currency = "NGN";
  result.amountPaid = "1000.00";
  assert.equal((await f.json(id, "activation/verify")).status, "active");
  assert.equal((await f.notify(paymentReference)).status, 200);
  const current = await f.circle(id);
  assert.equal(current.status, "ACTIVE");
  assert.equal(current.fee_naira, 1000);
  assert.equal(current.version, 2);
});

test("A typical ceremony can pay the difference only after 25 orders and only once", async (t) => {
  const f = await setup(t);
  const id = await f.draft(f.user, {
    type: "ASO_EBI",
    status: "ACTIVE",
    member_limit: 25,
    fee_tier: "typical",
    fee_naira: 10000,
    published_at: Date.now() - day,
  });
  await f.db
    .prepare(
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<24) INSERT INTO orders(id,circle_id,price) SELECT 'order'||i,?,5000 FROM n",
    )
    .bind(id)
    .run();
  assert.equal((await f.post(id, "upgrade")).status, 409);
  await f.db
    .prepare("INSERT INTO orders(id,circle_id,price) VALUES('order25',?,5000)")
    .bind(id)
    .run();
  const bill = await f.json(id, "upgrade");
  assert.equal(bill.totalNaira, 15000);
  assert.equal((await f.circle(id)).fee_tier, "typical");
  assert.equal((await f.notify(bill.paymentReference)).status, 200);
  const paid = await f.circle(id);
  assert.equal(paid.fee_tier, "large");
  assert.equal(paid.fee_naira, 25000);
  assert.equal((await f.notify(bill.paymentReference)).status, 200);
  assert.deepEqual(await f.circle(id), paid);
  assert.equal((await f.post(id, "upgrade")).status, 409);
});

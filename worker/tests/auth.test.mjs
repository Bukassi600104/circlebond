import { Response } from "miniflare";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";

const register = {
  purpose: "register",
  displayName: "Kemi",
  termsAccepted: true,
  privacyAccepted: true,
};
const origin = "https://app.example.test";
const requestPath = "/auth/email-otp/request";
const verifyPath = "/auth/email-otp/verify";
const sessionPath = "/auth/session";

async function setup(t, options) {
  const f = await fixture(options);
  t.after(() => f.dispose());
  return f;
}
async function challenge(f, email, input = register) {
  const response = await f.request(requestPath, { body: { email, ...input } });
  assert.equal(response.status, 202);
  const data = await response.json();
  assert.ok(data.challengeId && data.expiresAt > Date.now());
  const emailSent = f.mail.findLast((m) => m.to.includes(email));
  assert.ok(emailSent);
  const code = emailSent.text.match(/\b\d{6}\b/)?.[0];
  assert.ok(code);
  assert.ok(!JSON.stringify(data).includes('"' + code + '"'));
  return { challengeId: data.challengeId, code };
}

test("Registration requires both agreements. A verified address alone cannot create an account", async (t) => {
  const f = await setup(t);
  const email = "new@example.test";
  for (const bad of [
    { termsAccepted: false },
    { privacyAccepted: false },
    { marketingCommunication: "yes" },
    { displayName: "" },
  ]) {
    assert.equal(
      (await f.request(requestPath, { body: { email, ...register, ...bad } }))
        .status,
      400,
    );
  }
  assert.equal(f.mail.length, 0);
  const body = await challenge(f, email, { purpose: "sign-in" });
  assert.equal((await f.request(verifyPath, { body })).status, 404);
  assert.equal(await f.db.prepare("SELECT id FROM users").first(), null);
  assert.equal(
    (
      await f.request("/auth/sign-in/email-otp", {
        body: { email, otp: body.code },
      })
    ).status,
    404,
  );
});

test("The OTP and the exchange ticket are each spent once under concurrent requests", async (t) => {
  const f = await setup(t);
  const body = await challenge(f, "proof@example.test");
  const attempts = await Promise.all([
    f.request(verifyPath, { body }),
    f.request(verifyPath, { body }),
  ]);
  assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 409]);
  const success = attempts.find((r) => r.ok);
  assert.match(success.headers.get("cache-control") || "", /no-store/);
  const { customToken, uid } = await success.json();
  const sessions = await Promise.all(
    [1, 2].map(() => f.request(sessionPath, { body: { customToken } })),
  );
  assert.deepEqual(sessions.map((r) => r.status).sort(), [200, 401]);
  const { token } = await sessions.find((r) => r.ok).json();
  assert.ok(token);
  const active = await f.request(sessionPath, { token });
  assert.equal((await active.json()).uid, uid);
  const me = await f.request("/me", { token });
  assert.equal(me.status, 200);
  const { user } = await me.json();
  assert.equal(user.id, uid);
  assert.equal(user.displayName, "Kemi");
  assert.equal(user.preferences.marketingCommunication, false);
  assert.ok(user.termsAcceptedAt && user.privacyAcceptedAt);
  assert.equal(
    (await f.request(sessionPath, { token, method: "DELETE" })).status,
    200,
  );
  assert.equal((await f.request("/me", { token })).status, 401);
});

test("OTP budgets follow the challenge across clients and throttle an address without confirming delivery", async (t) => {
  const f = await setup(t);
  const email = "shared@example.test";
  const proof = await challenge(f, email);
  const body = {
    ...proof,
    code: proof.code === "000000" ? "100000" : "000000",
  };
  for (let i = 1; i <= 5; i++) {
    const r = await f.request(verifyPath, {
      body,
      headers: { "CF-Connecting-IP": "192.0.2." + i },
    });
    assert.equal(r.status, 400);
  }
  assert.equal((await f.request(verifyPath, { body: proof })).status, 429);
  for (let i = 1; i < 5; i++) await challenge(f, email);
  const silent = await f.request(requestPath, { body: { email, ...register } });
  assert.equal(silent.status, 202);
  assert.deepEqual(Object.keys(await silent.json()), ["message"]);
  assert.equal(f.mail.length, 5);
  const expired = await challenge(f, "expired@example.test");
  await f.db
    .prepare("UPDATE otp_challenges SET expires_at=? WHERE id=?")
    .bind(Date.now(), expired.challengeId)
    .run();
  assert.equal((await f.request(verifyPath, { body: expired })).status, 400);
});

test("Cookie sessions require same origin and session CSRF. An invalid bearer takes precedence", async (t) => {
  const f = await setup(t);
  const user = await f.signup();
  const body = await challenge(f, user.email, { purpose: "sign-in" });
  const { customToken } = await (await f.request(verifyPath, { body })).json();
  const web = await f.request(sessionPath, {
    headers: { Origin: origin },
    body: { customToken },
  });
  assert.equal(web.status, 200);
  assert.deepEqual(await web.json(), { uid: user.id });
  const header = web.headers.get("set-cookie") || "";
  for (const pattern of [/HttpOnly/i, /Secure/i, /SameSite=Lax/i])
    assert.match(header, pattern);
  const cookie = header.split(";")[0];
  const csrf = await f.request("/auth/csrf", { headers: { cookie } });
  const { csrfToken } = await csrf.json();
  assert.ok(csrfToken);
  assert.equal(
    (
      await f.request("/me", {
        headers: { cookie, authorization: "Bearer invalid" },
      })
    ).status,
    401,
  );
  const update = (headers) =>
    f.request("/profile", {
      headers: { cookie, ...headers },
      method: "PATCH",
      body: { displayName: "Musa" },
    });
  assert.equal((await update({ origin })).status, 403);
  assert.equal(
    (
      await update({
        origin: "https://elsewhere.test",
        "x-csrf-token": csrfToken,
      })
    ).status,
    403,
  );
  assert.equal(
    (await update({ origin, "x-csrf-token": csrfToken })).status,
    200,
  );
  const profile = await (await f.request("/me", { token: user.token })).json();
  assert.equal(profile.user.displayName, "Musa");
  await f.db
    .prepare("UPDATE users SET status='suspended' WHERE id=?")
    .bind(user.id)
    .run();
  assert.equal((await f.request("/me", { token: user.token })).status, 403);
  assert.equal((await f.request("/me", { headers: { cookie } })).status, 403);
});

test("International contacts, currency preferences and marketing consent persist independently", async (t) => {
  const f = await setup(t);
  const { token, id } = await f.signup();
  const patch = (body) =>
    f.request("/profile", { token, method: "PATCH", body });
  assert.equal((await patch({ phone: "123456789" })).status, 400);
  assert.equal((await patch({ is_admin: 1 })).status, 400);
  assert.equal((await patch({ currency: "ABC" })).status, 400);
  const saved = await patch({
    country: "gb",
    phone: "+447911123456",
    currency: "gbp",
  });
  assert.equal(saved.status, 200);
  const { user } = await saved.json();
  assert.equal(user.country, "GB");
  assert.equal(user.phone, "+447911123456");
  assert.equal(user.currency, "GBP");
  assert.equal(
    (await f.request("/auth/legal", { token, body: { termsAccepted: true } }))
      .status,
    400,
  );
  assert.equal(
    (
      await f.request("/auth/legal", {
        token,
        body: { termsAccepted: true, privacyAccepted: true },
      })
    ).status,
    200,
  );
  for (const value of [true, false]) {
    const prefs = await f.request("/notifications/preferences", {
      token,
      method: "PATCH",
      body: { emailNotifications: false, marketingCommunication: value },
    });
    assert.equal(prefs.status, 200);
    const { user } = await prefs.json();
    assert.equal(user.preferences.marketingCommunication, value);
    assert.equal(user.preferences.emailNotifications, false);
    assert.equal(user.preferences.contributionReminders, true);
  }
  const events = await f.db
    .prepare(
      "SELECT granted FROM consent_events WHERE user_id=? AND purpose='marketing' ORDER BY id",
    )
    .bind(id)
    .all();
  assert.deepEqual(
    events.results.map((e) => e.granted),
    [0, 1, 0],
  );
});

test("A push token belongs to the last signed in owner. Only that owner can remove it", async (t) => {
  const f = await setup(t);
  const first = await f.signup();
  const second = await f.signup();
  const body = {
    token: "ExponentPushToken[" + crypto.randomUUID() + "]",
    platform: "ios",
  };
  const registerDevice = (user, method = "POST", data = body) =>
    f.request("/devices/push-token", { method, body: data, token: user.token });
  assert.equal(
    (await registerDevice(first, "POST", { token: "short" })).status,
    400,
  );
  for (const person of [first, first, second]) {
    const r = await registerDevice(person);
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { success: true });
  }
  await registerDevice(first, "DELETE");
  const saved = await f.db
    .prepare("SELECT user_id,provider FROM devices")
    .first();
  assert.equal(saved.user_id, second.id);
  assert.equal(saved.provider, "expo");
  await registerDevice(second, "DELETE", {});
  assert.equal(await f.db.prepare("SELECT user_id FROM devices").first(), null);
});

test("Google sign in fails closed without credentials. A nonce is single use even when a token is invalid", async (t) => {
  const f = await setup(t);
  assert.equal(
    (await f.request("/auth/google/nonce", { method: "POST" })).status,
    503,
  );
  assert.equal((await f.request("/auth/google", { body: {} })).status, 503);
  const mock = await setup(t, {
    bindings: {
      GOOGLE_CLIENT_ID: crypto.randomUUID(),
      GOOGLE_CLIENT_SECRET: crypto.randomUUID(),
    },
  });
  const { nonce } = await (
    await mock.request("/auth/google/nonce", { method: "POST" })
  ).json();
  assert.ok(nonce);
  const failed = await mock.request("/auth/google", {
    body: { nonce, idToken: "invalid", ...register },
  });
  assert.equal(failed.status, 401);
  assert.equal(
    await mock.db.prepare("SELECT digest FROM google_nonces").first(),
    null,
  );
  assert.equal(await mock.db.prepare("SELECT id FROM users").first(), null);
});

test("An unavailable internal mailbox never returns a usable sign in challenge", async (t) => {
  const f = await setup(t, {
    serviceBindings: { MAILBOX: () => new Response(null, { status: 503 }) },
  });
  const response = await f.request(requestPath, {
    body: { email: "delivery@example.test", ...register },
  });
  assert.equal(response.status, 503);
  assert.equal(
    await f.db.prepare("SELECT id FROM otp_challenges").first(),
    null,
  );
});

test("Google signed identity needs consent, matches audience and nonce and returns to the same account", async (t) => {
  const { generateKeyPairSync, sign } = await import("node:crypto");
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const kid = crypto.randomUUID(),
    client = crypto.randomUUID();
  const f = await setup(t, {
    bindings: {
      GOOGLE_CLIENT_ID: client,
      GOOGLE_CLIENT_SECRET: crypto.randomUUID(),
    },
    outboundService: async (req) => {
      if (req.url !== "https://www.googleapis.com/oauth2/v3/certs")
        return new Response(null, { status: 502 });
      return Response.json({
        keys: [
          {
            ...publicKey.export({ format: "jwk" }),
            kid,
            alg: "RS256",
            use: "sig",
          },
        ],
      });
    },
  });
  const encode = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "https://accounts.google.com",
    aud: client,
    sub: "123456789012345678901",
    email: "google-test@example.test",
    email_verified: true,
    name: "Kemi",
    iat: now,
    exp: now + 300,
  };
  async function attempt(input, overrides = {}) {
    const { nonce } = await (
      await f.request("/auth/google/nonce", { method: "POST" })
    ).json();
    const data =
      encode({ alg: "RS256", kid, typ: "JWT" }) +
      "." +
      encode({ ...claims, nonce, ...overrides });
    const idToken =
      data +
      "." +
      sign("RSA-SHA256", Buffer.from(data), privateKey).toString("base64url");
    return f.request("/auth/google", { body: { ...input, nonce, idToken } });
  }
  assert.equal(
    (await attempt({ ...register, privacyAccepted: false })).status,
    400,
  );
  for (const bad of [
    { aud: "another-app" },
    { nonce: "wrong" },
    { exp: now - 600 },
    { iss: "https://other.example.test" },
  ])
    assert.equal((await attempt(register, bad)).status, 401);
  assert.equal(await f.db.prepare("SELECT id FROM users").first(), null);
  let userId;
  for (const input of [register, { purpose: "login" }]) {
    const res = await attempt(input);
    assert.equal(res.status, 200);
    const { customToken, uid } = await res.json();
    assert.ok(uid);
    userId ??= uid;
    assert.equal(uid, userId);
    const session = await f.request(sessionPath, { body: { customToken } });
    assert.equal(session.status, 200);
    const { token } = await session.json();
    const me = await f.request("/me", { token });
    assert.equal((await me.json()).user.id, userId);
  }
  assert.equal(
    (await f.db.prepare("SELECT count(*) n FROM users").first()).n,
    1,
  );
});

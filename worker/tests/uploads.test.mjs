import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { fixture } from "./fixture.mjs";

const MiB = 1024 * 1024;
const mime = "image/jpeg";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Exercise real compressed scans from an existing image. Skip metadata segments
// and add JPEG marker fill bytes to make a deterministic one MiB payload.
const source = readFileSync(
  new URL("../../public/images/onboarding/group-gifts.jpg", import.meta.url),
);
let offset = 2;
while (
  source[offset] === 0xff &&
  source[offset + 1] >= 0xe0 &&
  source[offset + 1] <= 0xef
) {
  offset += 2 + source.readUInt16BE(offset + 2);
}
const photo = Buffer.concat([source.subarray(0, 2), source.subarray(offset)]);
const large = Buffer.concat([
  photo.subarray(0, 2),
  Buffer.alloc(MiB - photo.length, 0xff),
  photo.subarray(2),
]);
const spec = (bytes = photo) => ({
  purpose: "profile",
  contentType: mime,
  bytes: bytes.length,
  sha256: digest(bytes),
});

async function setup(t, configured = true) {
  const random = () => randomBytes(16).toString("hex");
  const bindings = configured
    ? {
        CLOUDFLARE_ACCOUNT_ID: random(),
        R2_BUCKET_NAME: "local-test-bucket",
        R2_ACCESS_KEY_ID: random(),
        R2_SECRET_ACCESS_KEY: random() + random(),
      }
    : {};
  const f = await fixture({ bindings });
  t.after(() => f.close());
  return f;
}

async function reserve(f, user, details = {}, bytes = photo) {
  const response = await f.request("/uploads", {
    token: user.token,
    body: { ...spec(bytes), ...details },
  });
  assert.equal(response.status, 201);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const ticket = await response.json();
  const url = new URL(ticket.url);
  assert.match(url.host, /^[0-9a-f]{32}\.r2\.cloudflarestorage\.com$/);
  assert.equal(url.protocol, "https:");
  assert.equal(url.pathname, "/local-test-bucket/pending/" + ticket.uploadId);
  assert.equal(url.searchParams.get("X-Amz-Expires"), "300");
  assert.match(url.searchParams.get("X-Amz-Signature"), /^[a-f0-9]{64}$/);
  assert.equal(
    url.searchParams.get("X-Amz-SignedHeaders"),
    "content-length;content-type;host;if-none-match",
  );
  assert.equal(ticket.method, "PUT");
  assert.deepEqual(ticket.headers, {
    "Content-Type": mime,
    "If-None-Match": "*",
  });
  return ticket.uploadId;
}

// Miniflare exposes a real local R2 binding and no hosted S3 signature endpoint.
function put(f, id, bytes = photo, contentType = mime) {
  return f.bucket.put("pending/" + id, bytes, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    httpMetadata: { contentType },
  });
}
const complete = (f, user, id) =>
  f.request("/uploads/" + id + "/complete", {
    token: user.token,
    method: "POST",
  });
const setPhoto = (f, user, uploadId) =>
  f.request("/profile/photo", { token: user.token, body: { uploadId } });
const run = (f, query, ...values) =>
  f.db
    .prepare(query)
    .bind(...values)
    .run();
async function ready(f, user, fields) {
  const id = await reserve(f, user, fields);
  await put(f, id);
  assert.equal((await complete(f, user, id)).status, 200);
  return id;
}
async function verifyImage(f, user, path, bytes = photo) {
  const r = await f.request(path, { token: user.token });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), mime);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.match(r.headers.get("cache-control"), /no-store/);
  assert.equal(digest(Buffer.from(await r.arrayBuffer())), digest(bytes));
}

test("R2 signs a five minute PUT, verifies 1 MiB, prevents overwrite, and isolates profile photos", async (t) => {
  const f = await setup(t);
  const me = await f.signup(),
    other = await f.signup();
  assert.equal((await f.request("/uploads", { body: spec() })).status, 401);
  const id = await reserve(f, me, {}, large);
  assert.equal((await complete(f, me, id)).status, 409);
  assert.equal((await setPhoto(f, me, id)).status, 404);
  assert.equal((await complete(f, other, id)).status, 404);
  const stored = await put(f, id, large);
  assert.equal(stored.size, MiB);
  assert.equal(await put(f, id, photo), null);
  const result = await complete(f, me, id);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { uploadId: id, status: "ready" });
  assert.equal((await complete(f, me, id)).status, 200);
  assert.equal(await put(f, id, photo), null);
  assert.equal((await setPhoto(f, other, id)).status, 404);
  const path = "/users/" + me.id + "/profile-image";
  assert.equal((await f.request(path, { token: me.token })).status, 404);
  assert.equal((await setPhoto(f, me, id)).status, 200);
  await verifyImage(f, me, path, large);
  assert.equal((await f.request(path, { token: other.token })).status, 404);
  assert.equal((await f.request(path)).status, 401);
  t.diagnostic(
    "Miniflare R2, verified " +
      stored.size +
      " bytes, SHA-256 " +
      digest(large),
  );
});

test("Upload signing fails closed when the environment is missing its R2 keys", async (t) => {
  const f = await setup(t, false),
    user = await f.signup();
  assert.equal(
    (await f.request("/uploads", { token: user.token, body: spec() })).status,
    503,
  );
});

test("Invalid metadata, fake photos, changed content, conflicting private objects and expired uploads stay private", async (t) => {
  const f = await setup(t),
    user = await f.signup();
  for (const override of [
    { contentType: "image/svg+xml" },
    { bytes: 8 * MiB + 1 },
    { bytes: 0 },
    { bytes: 3.1 },
    { purpose: "receipt" },
    { purpose: "profile", circleId: crypto.randomUUID() },
    { sha256: "bad" },
  ])
    assert.equal(
      (
        await f.request("/uploads", {
          token: user.token,
          body: { ...spec(), ...override },
        })
      ).status,
      400,
    );
  const fake = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const trailing = Buffer.concat([photo, Buffer.from("trailing")]);
  const changed = Buffer.from(photo);
  changed[changed.length - 5] ^= 1;
  for (const [expected, actual, type] of [
    [photo, photo, "text/html"],
    [photo, fake, mime],
    [photo, changed, mime],
    [fake, fake, mime],
    [source, source, mime],
    [trailing, trailing, mime],
  ]) {
    const id = await reserve(f, user, {}, expected);
    await put(f, id, actual, type);
    assert.equal((await complete(f, user, id)).status, 400);
    assert.equal(await f.bucket.head("private/" + id), null);
  }

  const conflict = await reserve(f, user);
  await put(f, conflict);
  await f.bucket.put("private/" + conflict, changed);
  assert.equal((await complete(f, user, conflict)).status, 409);
  assert.equal((await setPhoto(f, user, conflict)).status, 404);
  const stale = await reserve(f, user);
  await put(f, stale);
  await run(
    f,
    "UPDATE uploads SET created_at=1, expires_at=2 WHERE id=?",
    stale,
  );
  assert.equal((await complete(f, user, stale)).status, 410);
  assert.equal(await f.bucket.head("private/" + stale), null);
});

test("Reservation quotas count concurrent requests and include unfinished uploads", async (t) => {
  const f = await setup(t),
    user = await f.signup();
  const reserveBytes = (bytes) =>
    f.request("/uploads", { token: user.token, body: { ...spec(), bytes } });
  for (let i = 0; i < 9; i++) await reserve(f, user);
  const responses = await Promise.all([
    reserveBytes(photo.length),
    reserveBytes(photo.length),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [201, 429]);
  await run(
    f,
    "UPDATE uploads SET created_at=created_at-120000 WHERE user_id=?",
    user.id,
  );
  for (let i = 0; i < 7; i++) await reserve(f, user, { bytes: 8 * MiB });
  assert.equal((await reserveBytes(8 * MiB)).status, 429);
});

test("Scheduled cleanup removes abandoned uploads and retries tombstones, keeping linked photos", async (t) => {
  const f = await setup(t),
    user = await f.signup();
  const linked = await ready(f, user, {});
  assert.equal((await setPhoto(f, user, linked)).status, 200);
  const abandoned = await ready(f, user, {});
  const cascaded = await ready(f, user, {});
  await run(f, "DELETE FROM uploads WHERE id=?", cascaded);
  await f.cron(Date.now() + 10 * 60_000);
  assert.equal(await f.bucket.head("pending/" + linked), null);
  assert.equal(await f.bucket.head("private/" + cascaded), null);
  assert.ok(await f.bucket.head("private/" + abandoned));
  await f.cron(Date.now() + 2 * 86_400_000);
  assert.equal(await f.bucket.head("private/" + abandoned), null);
  await verifyImage(f, user, "/users/" + user.id + "/profile-image");
});

test("Guest giving has a private upload proof and only the collector sees an anonymous donor name", async (t) => {
  const f = await setup(t),
    a = await f.creator(),
    b = await f.creator(),
    id = await f.draft(a, { type: "SUPPORT", status: "ACTIVE" });
  await f.db
    .prepare(
      "INSERT INTO memberships(circle_id,user_id,joined_at) VALUES(?,?,?)",
    )
    .bind(id, b.id, Date.now())
    .run();
  const base = "/circles/" + id,
    req = (path, user, body) =>
      f.request(base + path, { token: user.token, body });
  const { token } = await (
      await req("/donation-link", a, { enabled: true })
    ).json(),
    url = "/donations/" + token;
  assert.equal((await f.request(url)).status, 200);
  const { uploadId, proof } = await (
    await f.request(url + "/uploads", { body: spec() })
  ).json();
  assert.ok(proof);
  await put(f, uploadId);
  const data = {
    uploadId,
    amount: 200,
    name: "Guest donor",
    email: "guest@example.test",
    phone: "+14155552671",
    anonymous: true,
  };
  const donate = (proof) => f.request(url, { body: { ...data, proof } });
  assert.equal((await donate("incorrect")).status, 404);
  assert.equal((await donate(proof)).status, 201);
  assert.equal((await donate(proof)).status, 404);
  const { receipts } = await (await req("/receipts", a)).json();
  assert.equal(receipts[0].donorName, data.name);
  const route = "/receipts/" + receipts[0].id;
  assert.equal((await req(route + "/image", a)).status, 200);
  assert.equal(
    (await req(route + "/review", a, { decision: "confirm" })).status,
    200,
  );
  const anon = await (await req("/balance", b)).json();
  assert.equal(anon.donations[0].name, "Anonymous");
  assert.ok(!JSON.stringify(anon).includes(data.name));
  assert.equal(
    (await (await req("/balance", a)).json()).donations[0].name,
    data.name,
  );
  await req("/donation-link", a, { enabled: false });
  assert.equal((await f.request(url)).status, 404);
});

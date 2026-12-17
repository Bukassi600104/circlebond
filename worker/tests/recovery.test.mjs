import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture } from "./fixture.mjs";
import { sampleCopy, cid } from "../../scripts/migration/synthetic.mjs";
import { mapCopy, importCopy } from "../../scripts/migration/map.mjs";
import { readIsolatedProject } from "../../scripts/migration/firebase.mjs";
import { install, restore } from "../../scripts/migration/restore.mjs";
import { rehearse } from "../../scripts/migration/rehearse.mjs";
import {
  archiveKey,
  readArchive,
  syncErasures,
  sha256,
  snapshot,
} from "../src/jobs/backup.ts";

async function create(t, options) {
  const f = await fixture(options);
  t.after(f.dispose);
  return f;
}
async function session(f, n) {
  const email = "user" + n + "@example.test";
  const { challengeId } = await (
    await f.request("/auth/email-otp/request", {
      body: { email, purpose: "sign-in" },
    })
  ).json();
  const code = f.mail
    .findLast((m) => m.to.includes(email))
    .text.match(/\b\d{6}\b/)[0];
  const check = await f.request("/auth/email-otp/verify", {
    body: { code, challengeId },
  });
  if (n === 3) {
    assert.equal(check.status, 403);
    return;
  }
  assert.equal(check.status, 200);
  const { customToken, uid } = await check.json();
  assert.equal(uid, "user" + n);
  const exchange = await f.request("/auth/session", { body: { customToken } });
  assert.equal(exchange.status, 200);
  return (await exchange.json()).token;
}

test("Frozen-copy export checks identity, file ownership, membership and confirmed totals before import", async () => {
  const source = await sampleCopy();
  assert.equal(source.files.length, 11);
  assert.equal(source.tables.circleMemberships.length, 6);
  assert.ok(source.auth.every((r) => !("passwordHash" in r)));
  await assert.rejects(
    readIsolatedProject({ MIGRATION_COPY_PROJECT_ID: "production" }),
    /confirmed frozen/,
  );
  for (const [mutate, why] of [
    [(s) => (s.auth[0].emailVerified = false), /identity/],
    [(s) => (s.auth[0].email = "other@example.test"), /identity/],
    [(s) => s.auth.pop(), /Profile/],
    [
      (s) => (s.tables.circleMemberships[0].confirmedAmount = 20),
      /Member confirmed/,
    ],
    [
      (s) => (s.tables.circles[0].contributedAmount = 90000),
      /Circle confirmed/,
    ],
    [(s) => (s.tables.receipts[0].uploadedBy.id = "user3"), /Orphan/],
    [(s) => (s.files[0].data[0] ^= 1), /verified safe JPEG/],
    [(s) => s.files.pop(), /Missing source file/],
    [
      (s) => {
        s.storage = "absent";
        s.files = [];
      },
      /Missing source bucket/,
    ],
    [
      (s) => s.files.push({ ...s.files[0], name: "orphan.jpg" }),
      /Unreferenced/,
    ],
  ]) {
    const copy = structuredClone(source);
    mutate(copy);
    await assert.rejects(mapCopy(copy), why);
  }
});

test("Interrupted R2 copy resumes by hash, mismatches and nonempty DB are refused; a failed insert rolls back rows and triggers", async (t) => {
  const f = await create(t);
  const source = await sampleCopy();
  const mapped = await mapCopy(source);
  let n = 0;
  await assert.rejects(
    install({
      ...mapped,
      target: f,
      source: (r) => {
        if (++n === 3) throw Error("Interrupted");
        return mapped.source(r);
      },
    }),
    /Interrupted/,
  );
  assert.equal((await f.files.list()).objects.length, 2);
  assert.equal(await f.db.prepare("SELECT id FROM users").first(), null);
  const first = mapped.rows.uploads[0];
  await f.files.put("private/" + first.id, new Uint8Array([1, 2, 3]));
  await assert.rejects(importCopy(source, f), /invalid file/);
  await f.files.put("private/" + first.id, mapped.source(first), {
    httpMetadata: { contentType: "image/jpeg" },
  });
  const report = await importCopy(source, f);
  assert.equal(report.reused, 2);
  assert.equal(report.confirmed, 70000);
  await assert.rejects(importCopy(source, f), /isolated database/);
  const g = await create(t);
  const initial = await snapshot(g.db, "test");
  mapped.rows.receipts[0].amount = -1;
  await assert.rejects(install({ ...mapped, target: g }));
  const final = await snapshot(g.db, "test");
  assert.deepEqual(final, initial);
  await g.signup();
  assert.equal(
    (await g.db.prepare("SELECT count(*) n FROM consent_events").first()).n,
    3,
  );
});

test("Actual scheduled backup restores into new D1 and R2 and the original account, receipts, privacy and balance survive", async (t) => {
  const target = await create(t);
  const report = await rehearse(target);
  t.diagnostic(JSON.stringify(report));
  const { imported, restored } = report;
  assert.deepEqual(imported.counts, restored.counts);
  assert.equal(imported.digest, restored.digest);
  assert.equal(restored.confirmed, 70000);
  assert.equal(restored.counts.users, 3);
  assert.equal(restored.counts.circles, 3);
  assert.equal(restored.counts.memberships, 6);
  assert.equal(restored.counts.receipts, 3);
  assert.equal(restored.counts.orders, 1);
  assert.equal(restored.counts.consent_events, 6);
  assert.equal(restored.counts.outbox, 0);
  assert.equal(restored.files, 11);
  assert.equal(
    (
      await target.db
        .prepare("SELECT provider_reference FROM historical_activations")
        .first()
    ).provider_reference,
    "synthetic-legacy",
  );
  assert.equal(
    await target.db.prepare("SELECT * FROM fee_attempts").first(),
    null,
  );
  assert.equal(await target.db.prepare("SELECT * FROM session").first(), null);
  const token = await session(target, 2);
  const me = await (await target.request("/me", { token })).json();
  assert.equal(me.user.id, "user2");
  assert.equal(me.user.preferences.marketingCommunication, false);
  await session(target, 3);
  const path = "/circles/" + cid(1);
  const balance = await (
    await target.request(path + "/balance", { token })
  ).json();
  assert.equal(balance.currentAmount, 70000);
  assert.equal(balance.members.find((m) => m.id === "user2").remaining, 30000);
  assert.equal(
    balance.members.find((m) => m.id === "user2").receiptUploaded,
    true,
  );
  assert.equal(
    (
      await (
        await target.request("/circles/" + cid(2) + "/balance", { token })
      ).json()
    ).currentAmount,
    null,
  );
  const url = path + "/receipts/" + cid(10) + "/image";
  assert.equal((await target.request(url)).status, 401);
  const image = await target.request(url, { token });
  assert.equal(image.status, 200);
  const expected = await target.db
    .prepare(
      "SELECT sha256 FROM uploads JOIN receipts r ON r.upload_id=uploads.id WHERE r.id=?",
    )
    .bind(cid(10))
    .first();
  assert.equal(
    await sha256(new Uint8Array(await image.arrayBuffer())),
    expected.sha256,
  );
  const exp = await (await target.request("/account/export", { token })).json();
  assert.equal(exp.receipts.length, 3);
  assert.equal(exp.orders.length, 1);
  assert.equal(exp.orders[0].address, null);
  assert.equal(exp.orders[0].yards, null);
  assert.equal(exp.orders[0].price, 15000);
  const ordersUrl = "/circles/" + cid(3) + "/aso-ebi/orders";
  assert.equal((await target.request(ordersUrl, { token })).status, 403);
  const owner = await session(target, 1);
  const list = await target.request(ordersUrl, { token: owner });
  assert.equal(list.status, 200);
  const { orders } = await list.json();
  assert.equal(orders.length, 1);
  assert.equal(orders[0].id, exp.orders[0].id);
  assert.equal(orders[0].address, null);
  assert.equal(orders[0].yards, null);
  assert.equal(orders[0].category, "Friends");
  const tierPhoto = "/circles/" + cid(3) + "/aso-ebi-image?asset=gift&tierId=";
  assert.equal((await target.request(tierPhoto + cid(20))).status, 401);
  assert.equal(
    (await target.request(tierPhoto + cid(25), { token })).status,
    404,
  );
  const gift = await target.request(tierPhoto + cid(20), { token });
  assert.equal(gift.status, 200);
  const giftHash = await sha256(new Uint8Array(await gift.arrayBuffer()));
  const tier = await target.db
    .prepare(
      "SELECT a.sha256 FROM uploads a JOIN categories k ON k.gift_upload_id=a.id WHERE k.id=?",
    )
    .bind(cid(20))
    .first();
  assert.equal(giftHash, tier.sha256);
  const csv = await target.request(ordersUrl + "?format=csv", { token: owner });
  assert.equal(csv.status, 200);
  assert.ok((await csv.text()).includes(exp.orders[0].id));
  assert.equal(target.push.length, 0);
});

test("Daily archives authenticate content, omit credentials, fail closed on schema drift and replay later erasures", async (t) => {
  const secret = randomBytes(32).toString("base64");
  const f = await create(t, { bindings: { BACKUP_KEY_B64: secret } });
  const target = await create(t);
  await importCopy(await sampleCopy(), f);
  const token = await session(f, 2);
  const scheduled = Date.UTC(2027, 1, 3, 0, 0),
    day = "2027-02-03";
  const key = await archiveKey(secret),
    bucket = await f.mf.getR2Bucket("BACKUPS");
  assert.equal((await f.cron(scheduled)).outcome, "ok");
  const path = "d1/v1/" + day + ".json.aes";
  const ciphertext = Buffer.from(await (await bucket.get(path)).arrayBuffer());
  assert.equal(ciphertext.includes("user2@example.test"), false);
  const archive = await readArchive(bucket, key, day);
  // All legacy assets, including tier gifts, must survive the daily orphan sweep.
  assert.equal(archive.rows.uploads.length, 11);
  assert.equal(archive.rows.recovery_erasures.length, 0);
  assert.equal("session" in archive.rows, false);
  assert.equal("verification" in archive.rows, false);
  assert.equal("otp_challenges" in archive.rows, false);
  assert.equal("devices" in archive.rows, false);
  assert.equal(JSON.stringify(archive).includes(token), false);
  assert.equal((await f.cron(scheduled + 900000)).outcome, "ok");
  assert.deepEqual(
    Buffer.from(await (await bucket.get(path)).arrayBuffer()),
    ciphertext,
  );
  await assert.rejects(
    readArchive(
      bucket,
      await archiveKey(randomBytes(32).toString("base64")),
      day,
    ),
  );
  const tampered = Buffer.from(ciphertext);
  tampered[33] ^= 1;
  await bucket.put(path, tampered);
  await assert.rejects(readArchive(bucket, key, day));
  await bucket.put(path, ciphertext);
  const tomorrow = scheduled + 86400000;
  assert.equal((await f.cron(tomorrow)).outcome, "ok");
  const nextArchive = await readArchive(bucket, key, "2027-02-04");
  assert.equal(nextArchive.rows.uploads.length, 11);
  assert.equal((await bucket.list({ prefix: "d1/v1/" })).objects.length, 2);
  // A later journal must prevent resurrection even when an old backup is intact.
  await f.db.prepare("DELETE FROM circles WHERE id=?").bind(cid(3)).run();
  await f.db
    .prepare("UPDATE circles SET purged_at=? WHERE id=?")
    .bind(tomorrow + 1, cid(1))
    .run();
  await f.db.prepare("DELETE FROM users WHERE id='user3'").run();
  const watermark = (
    await f.db.prepare("SELECT max(seq) n FROM recovery_erasures").first()
  ).n;
  assert.ok(watermark >= 3);
  const task = { target, bucket, key, day, files: f.files, watermark };
  await assert.rejects(restore(task), /Archive missing/);
  assert.equal(await target.db.prepare("SELECT 1 FROM users").first(), null);
  await syncErasures({
    DB: f.db,
    FILES: f.files,
    BACKUPS: bucket,
    BACKUP_KEY_B64: secret,
  });
  await assert.rejects(
    restore({ ...task, watermark: 0 }),
    /Stale erasure watermark/,
  );
  const result = await restore(task);
  assert.equal(result.erasureEvents, watermark);
  assert.equal(result.counts.circles, 2);
  assert.equal(result.counts.users, 2);
  assert.equal(result.counts.receipts, 0);
  assert.equal(result.counts.orders, 0);
  assert.equal(result.counts.uploads, 4);
  assert.equal((await target.files.list()).objects.length, 4);
  assert.equal((await target.request("/me", { token })).status, 401);
  await target.db
    .prepare("CREATE TABLE unexpected_fixture_table (example TEXT)")
    .run();
  await assert.rejects(snapshot(target.db, day), /Unclassified/);
});

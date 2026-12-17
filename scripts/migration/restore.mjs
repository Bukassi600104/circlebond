// Operator code. This is not reachable through the public Worker.
// Input is data, never exported SQL. Only trusted local migrations supply triggers.
import assert from "node:assert/strict";
import {
  durable,
  transient,
  readArchive,
  readErasureJournal,
  schemaHash,
  schemaQuery,
  sha256,
  snapshot,
} from "../../worker/src/jobs/backup.ts";
import { validJpeg } from "../../worker/src/jpeg.ts";

function checkedName(id) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(id)) throw Error("Unexpected column");
  return '"' + id + '"';
}
function records(db, name, rows) {
  // Bind rows as JSON arrays. A single D1 statement can bind at most 100 variables.
  // No row values are interpolated into SQL.
  const inserts = [];
  for (let i = 0; i < rows.length; ) {
    const columns = Object.keys(rows[i]).sort();
    const keys = JSON.stringify(columns);
    const values = [];
    let bytes = 0;
    while (
      i < rows.length &&
      JSON.stringify(Object.keys(rows[i]).sort()) === keys &&
      values.length < 100
    ) {
      const value = columns.map((c) => rows[i][c]);
      if (
        value.some(
          (v) =>
            v !== null && typeof v !== "string" && !Number.isSafeInteger(v),
        )
      )
        throw Error("Invalid scalar");
      const size = Buffer.byteLength(JSON.stringify(value));
      if (size > 1024 * 1024) throw Error("Oversize database row");
      if (bytes + size > 1024 * 1024) break;
      bytes += size;
      values.push(value);
      i++;
    }
    const sel = columns
      .map((_, index) => "json_extract(value,'$[" + index + "]')")
      .join(",");
    const q =
      "INSERT INTO " +
      checkedName(name) +
      "(" +
      columns.map(checkedName).join(",") +
      ") SELECT " +
      sel +
      " FROM json_each(?)";
    inserts.push(db.prepare(q).bind(JSON.stringify(values)));
  }
  return inserts;
}
async function fresh(db) {
  const schema = (await db.prepare(schemaQuery).all()).results;
  const hash = await schemaHash(schema);
  // D1 enforces a much smaller compound SELECT limit than desktop SQLite.
  const tables = [...durable, ...transient];
  const probes = [];
  for (let i = 0; i < tables.length; i += 5) {
    const statement =
      tables
        .slice(i, i + 5)
        .map((t) => "SELECT 1 FROM " + checkedName(t))
        .join(" UNION ALL ") + " LIMIT 1";
    probes.push(db.prepare(statement));
  }
  if ((await db.batch(probes)).some((result) => result.results.length))
    throw Error("A new isolated database is required");
  return { hash, triggers: schema.filter((r) => r.type === "trigger") };
}
const anomalySQL = [
  "SELECT 1 FROM receipts r LEFT JOIN uploads a ON a.id=r.upload_id WHERE a.id IS NULL OR a.status!='ready' OR a.purpose!='receipt' OR a.circle_id!=r.circle_id OR (r.user_id IS NOT NULL AND a.user_id!=r.user_id)",
  "SELECT 1 FROM users u WHERE u.photo_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM uploads a WHERE a.id=u.photo_id AND a.user_id=u.id AND a.purpose='profile' AND a.status='ready')",
  "SELECT 1 FROM circles c WHERE NOT EXISTS (SELECT 1 FROM memberships m WHERE m.circle_id=c.id AND m.user_id=c.creator_id AND m.role='creator' AND m.status='joined') OR NOT EXISTS (SELECT 1 FROM memberships m WHERE m.circle_id=c.id AND m.user_id=c.collector_id AND m.status='joined')",
  "SELECT 1 FROM circles c WHERE c.member_count!=(SELECT COUNT(*) FROM memberships m WHERE m.circle_id=c.id AND m.status='joined')",
  ...[
    ["circles", "id", "cover_id", "cover"],
    ["circles", "id", "gift_id", "gift"],
    ["fabrics", "circle_id", "photo_id", "fabric"],
    ["categories", "circle_id", "gift_upload_id", "gift"],
  ].map(
    ([table, ref, field, purpose]) =>
      "SELECT 1 FROM " +
      table +
      " t WHERE t." +
      field +
      " IS NOT NULL AND NOT EXISTS (SELECT 1 FROM uploads a WHERE a.id=t." +
      field +
      " AND a.circle_id=t." +
      ref +
      " AND a.purpose='" +
      purpose +
      "' AND a.status='ready')",
  ),
  "SELECT 1 FROM session",
  "SELECT 1 FROM outbox WHERE sent_at IS NULL AND skipped_at IS NULL AND attempts>5",
  "SELECT 1 FROM account WHERE accessToken IS NOT NULL OR refreshToken IS NOT NULL OR idToken IS NOT NULL OR password IS NOT NULL",
];
export async function reconcile(db) {
  if ((await db.prepare("PRAGMA foreign_key_check").all()).results.length)
    throw Error("Foreign key violations");
  if (
    await db
      .prepare(
        "SELECT 1 WHERE " +
          anomalySQL.map((q) => "EXISTS(" + q + ")").join(" OR ") +
          " LIMIT 1",
      )
      .first()
  )
    throw Error("Reference reconciliation failed");
  return (
    await db
      .prepare(
        "SELECT c.id,coalesce(sum(r.amount),0) AS confirmed FROM circles c LEFT JOIN receipts r ON r.circle_id=c.id AND r.status='confirmed' GROUP BY c.id ORDER BY c.id",
      )
      .all()
  ).results;
}
const privateKey = (id) => "private/" + id;
export async function readVerified(files, row) {
  const blob = await files.get(privateKey(row.id));
  if (
    !blob ||
    blob.size !== row.bytes ||
    blob.size > 8388608 ||
    blob.httpMetadata?.contentType !== "image/jpeg"
  )
    throw Error("Missing or invalid file");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if ((await sha256(bytes)) !== row.sha256 || !validJpeg(bytes))
    throw Error("File integrity check failed");
  return bytes;
}
async function copyFiles(dst, uploads, source) {
  const allowed = new Set(uploads.map((row) => privateKey(row.id)));
  let cursor;
  do {
    const page = await dst.list({ cursor });
    if (page.objects.some((o) => !allowed.has(o.key)))
      throw Error("Unrelated objects in the recovery bucket");
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  let reused = 0;
  for (const row of uploads) {
    const key = privateKey(row.id);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(row.id))
      throw Error("Invalid upload identifier");
    if (!(await dst.head(key))) {
      const bytes = await source(row);
      if (
        bytes.length !== row.bytes ||
        (await sha256(bytes)) !== row.sha256 ||
        !validJpeg(bytes)
      )
        throw Error("Source file integrity check failed");
      await dst.put(key, bytes, {
        onlyIf: new Headers({ "If-None-Match": "*" }),
        httpMetadata: { contentType: "image/jpeg" },
        customMetadata: { sha256: row.sha256 },
      });
    } else reused++;
    // Includes retries: never adopt an existing object by name alone.
    await readVerified(dst, row);
  }
  return {
    files: uploads.length,
    bytes: uploads.reduce((n, r) => n + r.bytes, 0),
    reused,
  };
}
function replay(db, updates) {
  // Replay after restoring the local lifecycle triggers so cascades and 6-month
  // purges also clear related orders, amounts, receipts and notification rows.
  const q = {
    circle: "DELETE FROM circles WHERE id=?1",
    retention:
      "UPDATE circles SET purged_at=?2,bank_name=NULL,account_name=NULL,account_number=NULL WHERE id=?1 AND purged_at IS NULL",
    account: "DELETE FROM users WHERE id=?1",
    upload: "DELETE FROM uploads WHERE id=?1",
  };
  const ops = [];
  for (const kind of ["circle", "retention", "account", "upload"]) {
    for (const marker of updates.filter((r) => r.kind === kind)) {
      const id = marker.subject_id;
      if (kind === "upload") {
        for (const [table, field] of [
          ["users", "photo_id"],
          ["circles", "cover_id"],
          ["circles", "gift_id"],
          ["categories", "gift_upload_id"],
        ]) {
          ops.push(
            db
              .prepare(
                "UPDATE " +
                  table +
                  " SET " +
                  field +
                  "=NULL WHERE " +
                  field +
                  "=?",
              )
              .bind(id),
          );
        }
      }
      ops.push(
        db
          .prepare(q[kind])
          .bind(id, ...(kind === "retention" ? [marker.occurred_at] : [])),
      );
    }
  }
  return ops;
}
export async function install({
  target,
  rows,
  source,
  schema,
  updates = [],
  expected,
}) {
  // Only an isolated new target can be admitted. No public API route or production
  // credentials are used. Retry failed file copies with the same target and input.
  const { db, files } = target;
  const { hash, triggers } = await fresh(db);
  if (schema && schema !== hash) throw Error("Schema mismatch");
  if (
    Object.keys(rows).some((t) => !durable.includes(t)) ||
    durable.some((t) => !Array.isArray(rows[t]))
  )
    throw Error("Unexpected table manifest");
  const erased = new Set(updates.map((u) => u.kind + ":" + u.subject_id));
  const surviving = rows.uploads.filter(
    (a) =>
      !erased.has("circle:" + a.circle_id) &&
      !erased.has("account:" + a.user_id) &&
      !erased.has("upload:" + a.id) &&
      !(a.purpose === "receipt" && erased.has("retention:" + a.circle_id)),
  );
  const fileReport = await copyFiles(files, surviving, source);
  const names = triggers.map((row) => row.name);
  // D1 batch is atomic. Suppress only local triggers while loading history:
  // otherwise pending receipts and announcements would send again, consents
  // would be duplicated and closed donations would be rejected.
  const batch = [
    db.prepare("PRAGMA defer_foreign_keys=ON"),
    ...names.map((name) => db.prepare("DROP TRIGGER " + checkedName(name))),
    ...durable.flatMap((t) =>
      records(
        db,
        t,
        t === "recovery_erasures" ? [...rows[t], ...updates] : rows[t],
      ),
    ),
    ...triggers.map((t) => db.prepare(t.sql)),
    ...replay(db, updates),
    db.prepare(
      "SELECT CASE WHEN EXISTS(" +
        "SELECT 1 WHERE " +
        anomalySQL.map((q) => "EXISTS(" + q + ")").join(" OR ") +
        ") THEN abs(-9223372036854775808) ELSE 0 END AS consistent",
    ),
  ];
  if (batch.length > 900)
    throw Error("Launch-sized import exceeded transaction bound");
  await db.batch(batch);
  const totals = await reconcile(db);
  if (expected) assert.deepEqual(totals, expected, "Confirmed totals changed");
  const result = await snapshot(db, "verified");
  assert.equal(result.schema, hash, "Trigger set changed");
  for (const [table, listed] of Object.entries(rows)) {
    if (!updates.length && result.counts[table] !== listed.length)
      throw Error("Count mismatch: " + table);
  }
  assert.equal(
    result.counts.uploads,
    fileReport.files,
    "Unexpected upload count",
  );
  for (const file of result.rows.uploads) await readVerified(files, file);
  return {
    counts: result.counts,
    digest: result.digest,
    confirmed: totals.reduce((n, r) => n + r.confirmed, 0),
    ...fileReport,
    erasureEvents: updates.length,
  };
}
export async function restore({ target, bucket, key, day, files, watermark }) {
  const archive = await readArchive(bucket, key, day);
  const journal = await readErasureJournal(bucket, key, watermark);
  const prior = archive.rows.recovery_erasures;
  assert.deepEqual(
    journal.slice(0, prior.length),
    prior,
    "Older or unrelated erasure journal",
  );
  if (
    journal.some(
      (r, i) =>
        r.seq !== i + 1 ||
        !["account", "upload", "retention", "circle"].includes(r.kind),
    )
  )
    throw Error("Broken erasure journal");
  const updates = journal.slice(prior.length);
  const restored = await install({
    target,
    rows: archive.rows,
    schema: archive.schema,
    source: (r) => readVerified(files, r),
    updates,
  });
  if (!updates.length)
    assert.equal(restored.digest, archive.digest, "Restored database changed");
  return restored;
}

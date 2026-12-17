import type { Bindings } from "../shared.ts";

// Explicit policy. A new table cannot be silently skipped by a successful backup.
// Transient challenges, old access credentials, devices and unverified PUTs expire;
// Durable Object chat never enters this database or this archive.
export const durable = [
  "users",
  "account",
  "preferences",
  "consent_events",
  "circles",
  "categories",
  "fabrics",
  "yard_prices",
  "invitations",
  "memberships",
  "orders",
  "order_contacts",
  "donation_links",
  "donors",
  "uploads",
  "receipts",
  "notifications",
  "outbox",
  "announcements",
  "comments",
  "chat_blocks",
  "message_reports",
  "deletion_votes",
  "privacy_requests",
  "legal_versions",
  "admin_events",
  "vendor_waitlist",
  "vendor_contacts",
  "vendor_consents",
  "fee_attempts",
  "historical_activations",
  "historical_acceptances",
  "upload_deletions",
  "recovery_erasures",
] as const;
export const transient = [
  "session",
  "verification",
  "devices",
  "otp_challenges",
  "auth_exchanges",
  "auth_budgets",
  "google_nonces",
  "request_limits",
] as const;
type Value = string | number | null;
type Row = Record<string, Value>;
export type Rows = Record<string, Row[]>;
type Archive = {
  format: "bondcircle-d1-v1";
  day: string;
  schema: string;
  rows: Rows;
  counts: Record<string, number>;
  digest: string;
};
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
export const encode = (s: string) => encoder.encode(s);
export async function sha256(bytes: Uint8Array<ArrayBuffer> | string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    typeof bytes === "string" ? encode(bytes) : bytes,
  );
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
export async function archiveKey(secret: string) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(secret))
    throw Error("A separate base64 32-byte key is required");
  const bytes = Uint8Array.from(atob(secret), (c) => c.charCodeAt(0));
  if (bytes.byteLength !== 32) throw Error("Invalid archive key");
  return crypto.subtle.importKey("raw", bytes, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}
export async function seal(
  key: CryptoKey,
  path: string,
  bytes: Uint8Array<ArrayBuffer>,
) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encode(path) },
    key,
    bytes,
  );
  const out = new Uint8Array(iv.length + payload.byteLength);
  out.set(iv);
  out.set(new Uint8Array(payload), iv.length);
  return out;
}
export async function openSealed(
  key: CryptoKey,
  path: string,
  cipher: Uint8Array<ArrayBuffer>,
) {
  if (cipher.length < 28) throw Error("Truncated archive");
  return new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: cipher.subarray(0, 12),
        additionalData: encode(path),
      },
      key,
      cipher.subarray(12),
    ),
  );
}
export const schemaQuery =
  "SELECT type,name,sql FROM sqlite_schema WHERE type IN ('table','index','trigger','view') AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name NOT IN ('d1_migrations','_cf_KV','cf_migrations','stage_migrations') AND sql IS NOT NULL ORDER BY type,name";
export async function schemaHash(schema: Row[]) {
  const known = new Set<string>([...durable, ...transient]);
  for (const row of schema)
    if (row.type === "table" && !known.delete(String(row.name)))
      throw Error("Unclassified D1 table");
  if (known.size) throw Error("Missing D1 migration");
  return sha256(JSON.stringify(schema.map((r) => [r.type, r.name, r.sql])));
}
const select = (name: string) => {
  if (name === "account")
    return "SELECT id,accountId,providerId,userId,createdAt,updatedAt FROM account ORDER BY id";
  if (name === "uploads")
    return "SELECT * FROM uploads WHERE status='ready' ORDER BY id";
  return "SELECT * FROM " + name + " ORDER BY rowid";
};
function checkFile(row: Row) {
  if (
    typeof row.id !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(row.id) ||
    typeof row.sha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(row.sha256) ||
    typeof row.bytes !== "number" ||
    row.bytes < 1 ||
    row.bytes > 8388608
  )
    throw Error("Missing verified upload metadata");
}
export async function snapshot(db: D1Database, day: string): Promise<Archive> {
  // A single D1 transaction. Do not combine independent pages from a moving source.
  const [schema, fk, ...results] = await db.batch<Row>(
    [schemaQuery, "PRAGMA foreign_key_check", ...durable.map(select)].map((q) =>
      db.prepare(q),
    ),
  );
  const version = await schemaHash(schema.results);
  if (fk.results.length) throw Error("Foreign key violations");
  const rows: Rows = {},
    counts: Record<string, number> = {};
  durable.forEach((name, i) => {
    rows[name] = results[i].results;
    counts[name] = rows[name].length;
  });
  for (const file of rows.uploads) checkFile(file);
  const raw = encode(JSON.stringify(rows));
  // This launch-sized path must never truncate. Larger data needs a streamed export.
  if (raw.length > 8 * 1024 * 1024)
    throw Error("Snapshot too large for the launch backup job");
  return {
    format: "bondcircle-d1-v1",
    day,
    schema: version,
    counts,
    rows,
    digest: await sha256(raw),
  };
}
const backupName = (day: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error("Invalid archive date");
  return "d1/v1/" + day + ".json.aes";
};
async function readObject(bucket: R2Bucket, key: CryptoKey, path: string) {
  const object = await bucket.get(path);
  if (!object) throw Error("Archive missing");
  if (object.size > 10 * 1024 * 1024) throw Error("Archive too large");
  return JSON.parse(
    decoder.decode(
      await openSealed(key, path, new Uint8Array(await object.arrayBuffer())),
    ),
  );
}
export async function readArchive(
  bucket: R2Bucket,
  key: CryptoKey,
  day: string,
): Promise<Archive> {
  const archive: Archive = await readObject(bucket, key, backupName(day));
  if (
    archive.format !== "bondcircle-d1-v1" ||
    archive.day !== day ||
    Object.keys(archive.rows).length !== durable.length ||
    durable.some(
      (name) =>
        !Array.isArray(archive.rows[name]) ||
        archive.rows[name].length !== archive.counts[name],
    ) ||
    (await sha256(JSON.stringify(archive.rows))) !== archive.digest
  )
    throw Error("Invalid archive manifest");
  return archive;
}
export async function readCurrentErasures(db: D1Database) {
  return (
    await db
      .prepare(
        "SELECT seq,kind,subject_id,occurred_at FROM recovery_erasures ORDER BY seq",
      )
      .all<Row>()
  ).results;
}
export async function syncErasures(env: Bindings) {
  const bucket = env.BACKUPS;
  if (!bucket && !env.BACKUP_KEY_B64) return;
  if (!bucket || !env.BACKUP_KEY_B64 || bucket === env.FILES)
    throw Error("Incomplete private backup configuration");
  const key = await archiveKey(env.BACKUP_KEY_B64);
  const rows = await readCurrentErasures(env.DB);
  // Never roll the journal back, even when two scheduled events finish out of order.
  const seq = Number(rows.at(-1)?.seq ?? 0);
  const path = "erasures/v1/" + String(seq).padStart(16, "0") + ".json.aes";
  if (!(await bucket.head(path))) {
    await bucket.put(
      path,
      await seal(key, path, encode(JSON.stringify(rows))),
      { onlyIf: { etagDoesNotMatch: "*" } },
    );
  }
}
export async function readErasureJournal(
  bucket: R2Bucket,
  key: CryptoKey,
  watermark: number,
): Promise<Row[]> {
  if (!Number.isSafeInteger(watermark) || watermark < 0)
    throw Error("Current erasure watermark required");
  const path =
    "erasures/v1/" + String(watermark).padStart(16, "0") + ".json.aes";
  // The operator must prove the current source sequence. Also reject any
  // supplied watermark known to be stale, even if its older key still exists.
  let cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list({
      prefix: "erasures/v1/",
      cursor,
    });
    if (page.objects.some((o) => o.key > path))
      throw Error("Stale erasure watermark");
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const journal: Row[] = await readObject(bucket, key, path);
  if (!Array.isArray(journal) || Number(journal.at(-1)?.seq ?? 0) !== watermark)
    throw Error("Incomplete erasure journal");
  return journal;
}
export async function backupDaily(env: Bindings, now: number) {
  if (!env.BACKUPS && !env.BACKUP_KEY_B64) {
    if (env.ENVIRONMENT === "production")
      throw Error("Private backups have not been configured");
    return;
  }
  if (!env.BACKUPS || !env.BACKUP_KEY_B64 || env.BACKUPS === env.FILES)
    throw Error("Incomplete private backup configuration");
  const day = new Date(now).toISOString().slice(0, 10);
  const path = backupName(day);
  const key = await archiveKey(env.BACKUP_KEY_B64);
  await syncErasures(env);
  if (await env.BACKUPS.head(path)) return;
  const archive = await snapshot(env.DB, day);
  // The authenticated encrypted object contains its own table counts, row digest
  // and verified R2 object manifest. Files stay in FILES, never in the backup bucket.
  const encrypted = await seal(key, path, encode(JSON.stringify(archive)));
  const created = await env.BACKUPS.put(path, encrypted, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType: "application/octet-stream" },
  });
  const readback = await readArchive(env.BACKUPS, key, day);
  if (created && readback.digest !== archive.digest)
    throw Error("Backup readback failed");
  console.log("Daily recovery checkpoint", day, readback.digest);
}

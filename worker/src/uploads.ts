import { AwsV4Signer } from "aws4fetch";
import type { Api, Bindings, Ctx } from "./shared";
import {
  hash,
  actor,
  all,
  body,
  denied,
  fail,
  field,
  invalid,
  missing,
  one,
  quota,
  sql,
  uid,
} from "./shared";

const MiB = 1024 * 1024;
const DAY = 86_400_000;
const TTL = 300;
const JPEG = "image/jpeg";
const purposes = ["profile", "receipt", "cover", "gift", "fabric"] as const;
type Purpose = (typeof purposes)[number];
type Upload = {
  id: string;
  user_id: string;
  purpose: Purpose;
  circle_id: string | null;
  bytes: number;
  sha256: string;
  status: "pending" | "ready";
  expires_at: number;
};

const pending = (id: string) => "pending/" + id;
const verified = (id: string) => "private/" + id;
const clientHeaders = { "Content-Type": JPEG, "If-None-Match": "*" };

async function signedPut(env: Bindings, id: string, bytes: number) {
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const bucket = env.R2_BUCKET_NAME;
  const accessKeyId = env.R2_ACCESS_KEY_ID;
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY;
  if (
    !account ||
    !/^[0-9a-f]{32}$/i.test(account) ||
    !bucket ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
    !accessKeyId ||
    !secretAccessKey
  )
    fail(
      503,
      "UPLOAD_UNAVAILABLE",
      "We cannot save photos just now. Please try again later.",
    );

  const url = new URL(
    `https://${account}.r2.cloudflarestorage.com/${bucket}/${pending(id)}`,
  );
  url.searchParams.set("X-Amz-Expires", String(TTL));
  // Sign the browser's automatic Content-Length. The client sends the exact blob.
  const signer = new AwsV4Signer({
    method: "PUT",
    url: url.href,
    accessKeyId,
    secretAccessKey,
    service: "s3",
    region: "auto",
    signQuery: true,
    allHeaders: true,
    headers: { ...clientHeaders, "Content-Length": String(bytes) },
  });
  return (await signer.sign()).url.href;
}

async function issue(c: Ctx) {
  return reserve(c, actor(c), await body(c), null);
}
export async function issueDonation(
  c: Ctx,
  circleId: string,
  owner: string,
  digest: string,
) {
  return reserve(
    c,
    owner,
    { ...(await body(c)), circleId, purpose: "receipt" },
    digest,
  );
}
async function reserve(
  c: Ctx,
  userId: string,
  data: Record<string, unknown>,
  digest: string | null,
) {
  const purpose = field(data.purpose) as Purpose;
  const circleId = data.circleId == null ? null : field(data.circleId);
  const bytes = data.bytes;
  const sha256 = field(data.sha256).toLowerCase();
  if (
    !purposes.includes(purpose) ||
    (purpose === "profile") !== (circleId === null)
  )
    invalid();
  if (
    data.contentType !== JPEG ||
    !/^[a-f0-9]{64}$/.test(sha256) ||
    typeof bytes !== "number" ||
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > 8 * MiB
  )
    invalid("Please prepare this photo again.");

  const now = Date.now();
  if (!digest) await canUpload(c.env.DB, userId, purpose, circleId, now);
  const proof = uid() + uid();
  const id = uid();
  const url = await signedPut(c.env, id, bytes);
  const expiresAt = now + TTL * 1000;
  // One database statement reserves space even for concurrent requests.
  const row = await one(
    c.env.DB,
    `
    INSERT INTO uploads(id,user_id,circle_id,purpose,bytes,sha256,created_at,expires_at,donation_digest)
    SELECT ?,?,?,?,?,?,?,?,?
    WHERE (SELECT count(*) FROM uploads WHERE user_id=? AND created_at>=?) < 10
      AND (SELECT coalesce(sum(bytes),0) FROM uploads WHERE user_id=? AND created_at>=?) + ? <= ?
      AND (SELECT coalesce(sum(bytes),0) FROM uploads WHERE created_at>=?) + ? <= ?
    RETURNING id`,
    id,
    userId,
    circleId,
    purpose,
    bytes,
    sha256,
    now,
    expiresAt,
    digest ? await hash(digest + proof) : null,
    userId,
    now - 60_000,
    userId,
    now - DAY,
    bytes,
    64 * MiB,
    now - DAY,
    bytes,
    256 * MiB,
  );
  if (!row)
    fail(
      429,
      "UPLOAD_LIMIT",
      "Please wait a while before sending another photo.",
    );
  c.header("Cache-Control", "private, no-store");
  return c.json(
    {
      ...(digest ? { proof } : {}),
      uploadId: id,
      url,
      method: "PUT",
      headers: clientHeaders,
      expiresAt,
    },
    201,
  );
}

// Structural checks for baseline and progressive JPEGs produced by the clients.
// Never trust the S3 Content-Type. Refuse EXIF, comments and trailing payloads.
function validJpeg(data: Uint8Array): boolean {
  if (data[0] !== 0xff || data[1] !== 0xd8) return false;
  const word = (offset: number) => data[offset] * 256 + data[offset + 1];
  let p = 2,
    frame = false,
    quantization = false,
    huffman = false,
    scanned = false;
  while (p < data.length) {
    if (data[p++] !== 0xff) return false;
    while (data[p] === 0xff) p++;
    const marker = data[p++];
    if (marker === 0xd9) return scanned && p === data.length;
    const size = word(p);
    if (!(size >= 2 && p + size <= data.length)) return false;
    switch (marker) {
      case 0xc0:
      case 0xc1:
      case 0xc2: {
        if (
          frame ||
          size < 11 ||
          size !== 8 + 3 * data[p + 7] ||
          data[p + 2] !== 8
        )
          return false;
        const h = word(p + 3),
          w = word(p + 5);
        if (!h || !w || h > 4096 || w > 4096) return false;
        frame = true;
        break;
      }
      case 0xdb:
        quantization = size >= 67;
        break;
      case 0xc4:
        huffman = size >= 20;
        break;
      case 0xda: {
        if (
          !frame ||
          !quantization ||
          !huffman ||
          size < 8 ||
          size !== 6 + 2 * data[p + 2]
        )
          return false;
        p += size;
        const start = p;
        while (p < data.length) {
          if (data[p] !== 0xff) {
            p++;
            continue;
          }
          const next = data[p + 1];
          if (next !== 0 && !(next >= 0xd0 && next <= 0xd7)) break;
          p += 2;
        }
        if (start === p) return false;
        scanned = true;
        continue;
      }
      case 0xdd:
      case 0xe0:
      case 0xe2:
      case 0xee:
        break;
      default:
        return false;
    }
    p += size;
  }
  return false;
}

async function validateAndCopy(env: Bindings, row: Upload) {
  const object = await env.FILES.get(pending(row.id));
  if (!object)
    fail(409, "UPLOAD_MISSING", "Please finish sending the photo first.");
  if (object.size !== row.bytes || object.httpMetadata?.contentType !== JPEG) {
    await object.body.cancel();
    invalid("Please send the photo again.");
  }
  const bytes = await object.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(digest, (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  if (sha256 !== row.sha256 || !validJpeg(new Uint8Array(bytes)))
    invalid("Please choose a clear photo and try again.");

  // A retry after an interrupted D1 update can only adopt the same checked file.
  const key = verified(row.id);
  const stored = await env.FILES.put(key, bytes, {
    onlyIf: new Headers({ "If-None-Match": "*" }),
    httpMetadata: { contentType: JPEG },
    customMetadata: { sha256 },
  });
  if (!stored) {
    const copy = await env.FILES.head(key);
    if (copy?.customMetadata?.sha256 !== sha256 || copy.size !== row.bytes)
      fail(409, "UPLOAD_CONFLICT", "Please send the photo again.");
  }
}

async function complete(c: Ctx) {
  const userId = actor(c);
  const db = c.env.DB;
  const id = field(c.req.param("id"));
  const row = await one<Upload>(
    db,
    "SELECT * FROM uploads WHERE id=? AND user_id=? AND donation_digest IS NULL",
    id,
    userId,
  );
  if (!row) missing();
  const now = Date.now();
  await canUpload(db, userId, row.purpose, row.circle_id, now);
  if (row.status === "pending") {
    if (row.expires_at <= now) expired();
    await quota(db, "upload-finish:" + userId, 20, 60_000, now);
    await validateAndCopy(c.env, row);
    const saved = await one(
      db,
      `UPDATE uploads SET status='ready'
      WHERE id=? AND user_id=? AND (status='ready' OR expires_at>?) RETURNING id`,
      id,
      userId,
      Date.now(),
    );
    if (!saved) expired();
  }
  return c.json({ uploadId: id, status: "ready" });
}

function expired(): never {
  return fail(410, "UPLOAD_EXPIRED", "Please start the upload again.");
}

type Circle = {
  creator_id: string;
  collector_id: string | null;
  type: string;
  status: string;
  deadline: number;
  joined: number;
};

async function circleFor(
  db: D1Database,
  id: string,
  user: string,
): Promise<Circle> {
  const circle = await one<Circle>(
    db,
    `
    SELECT c.creator_id,c.collector_id,c.type,c.status,c.deadline,
    EXISTS (SELECT 1 FROM memberships m WHERE m.circle_id=c.id AND m.user_id=? AND m.status='joined') AS joined
    FROM circles c WHERE c.id=? AND c.status<>'DELETED'`,
    user,
    id,
  );
  if (!circle || (circle.creator_id !== user && !circle.joined)) missing();
  return circle;
}

async function canUpload(
  db: D1Database,
  user: string,
  purpose: Purpose,
  id: string | null,
  now: number,
) {
  if (purpose === "profile") return;
  if (!id) invalid();
  const circle = await circleFor(db, id, user);
  if (purpose === "receipt") {
    if (!circle.joined || circle.status !== "ACTIVE" || circle.deadline <= now)
      denied();
    return;
  }
  if (
    circle.creator_id !== user ||
    !["DRAFT", "ACTIVE"].includes(circle.status)
  )
    denied();
  if (purpose === "fabric" && circle.type !== "ASO_EBI") invalid();
  if (purpose === "gift" && circle.type === "SUPPORT") invalid();
}

async function setPhoto(c: Ctx) {
  const user = actor(c);
  const id = field((await body(c)).uploadId);
  const row = await one(
    c.env.DB,
    `
    UPDATE users SET photo_id=?
    WHERE id=? AND status='active' AND EXISTS (
      SELECT 1 FROM uploads WHERE id=? AND user_id=users.id AND purpose='profile' AND status='ready'
    ) RETURNING id`,
    id,
    user,
    id,
  );
  if (!row) missing();
  return c.json({
    uploadId: id,
    photoUrl: `/api/v1/users/${encodeURIComponent(user)}/profile-image`,
  });
}

// Only internal, scoped queries may select an image. Never serve a raw object key.
type Asset = { id: string };
async function serve(env: Bindings, asset: Asset | null): Promise<Response> {
  if (!asset) missing();
  const file = await env.FILES.get(verified(asset.id));
  if (!file) missing();
  return new Response(file.body, {
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": JPEG,
      "Content-Length": String(file.size),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}

async function profileImage(c: Ctx) {
  const viewer = actor(c);
  const owner = field(c.req.param("userId"));
  return serve(
    c.env,
    await one<Asset>(
      c.env.DB,
      `
    SELECT a.id FROM users u JOIN uploads a ON a.id=u.photo_id AND a.user_id=u.id
    WHERE u.id=? AND u.status='active' AND a.status='ready' AND a.purpose='profile'
      AND (u.id=? OR EXISTS(
        SELECT 1 FROM memberships m JOIN memberships v ON v.circle_id=m.circle_id
        WHERE m.user_id=u.id AND v.user_id=? AND m.status='joined' AND v.status='joined'
      ))`,
      owner,
      viewer,
      viewer,
    ),
  );
}

async function receiptImage(c: Ctx) {
  const viewer = actor(c);
  const circleId = field(c.req.param("id"));
  const receipt = field(c.req.param("receiptId"));
  const circle = await circleFor(c.env.DB, circleId, viewer);
  const reviewer =
    circle.collector_id === viewer || circle.creator_id === viewer;
  return serve(
    c.env,
    await one<Asset>(
      c.env.DB,
      `
    SELECT a.id FROM receipts r JOIN uploads a ON a.id=r.upload_id
      AND a.circle_id=r.circle_id AND (a.user_id=r.user_id OR (r.donor_id IS NOT NULL AND a.donation_digest IS NOT NULL AND a.user_id=(SELECT creator_id FROM circles WHERE id=r.circle_id) AND ?=(SELECT collector_id FROM circles WHERE id=r.circle_id)))
    WHERE r.circle_id=? AND r.id=? AND a.status='ready' AND a.purpose='receipt'
      AND (r.user_id=? OR ?=1)`,
      viewer,
      circleId,
      receipt,
      viewer,
      Number(reviewer),
    ),
  );
}

// The invitation handler must verify its guest token before calling readCover.
export async function readCover(
  env: Bindings,
  circleId: string,
): Promise<Response> {
  return serve(
    env,
    await one<Asset>(
      env.DB,
      `
    SELECT a.id FROM circles c JOIN uploads a ON a.id=c.cover_id
      AND a.user_id=c.creator_id AND a.circle_id=c.id
    WHERE c.id=? AND c.status<>'DELETED' AND a.purpose='cover' AND a.status='ready'`,
      circleId,
    ),
  );
}

function circleImage(type?: string) {
  return async (c: Ctx) => {
    const viewer = actor(c);
    const id = field(c.req.param("id"));
    const circle = await circleFor(c.env.DB, id, viewer);
    if (type && type !== circle.type) missing();
    const asset =
      type === "ASO_EBI"
        ? c.req.query("asset") || "event"
        : type === "GIFT"
          ? "gift"
          : "event";
    if (asset === "event") return readCover(c.env, id);
    if (asset === "gift")
      return serve(
        c.env,
        await one<Asset>(
          c.env.DB,
          `
      SELECT a.id FROM circles c JOIN uploads a ON a.id=c.gift_id
        AND a.user_id=c.creator_id AND a.circle_id=c.id
      WHERE c.id=? AND a.purpose='gift' AND a.status='ready'`,
          id,
        ),
      );
    if (asset !== "fabric") missing();
    const fabric = field(c.req.query("fabricId") || c.req.query("tierId"));
    return serve(
      c.env,
      await one<Asset>(
        c.env.DB,
        `
      SELECT a.id FROM fabrics f JOIN uploads a ON a.id=f.photo_id AND a.circle_id=f.circle_id
      WHERE f.circle_id=? AND f.id=? AND a.user_id=? AND a.purpose='fabric' AND a.status='ready'`,
        id,
        fabric,
        circle.creator_id,
      ),
    );
  };
}

export function registerUploads(app: Api): void {
  app.post("/uploads", issue);
  app.post("/uploads/:id/complete", complete);
  app.post("/profile/photo", setPhoto);
  app.get("/users/:userId/profile-image", profileImage);
  app.get("/circles/:id/receipts/:receiptId/image", receiptImage);
  app.get("/circles/:id/cover-image", circleImage());
  app.get("/circles/:id/gift-image", circleImage("GIFT"));
  app.get("/circles/:id/aso-ebi-image", circleImage("ASO_EBI"));
  app.get("/circles/:id/support-image", circleImage("SUPPORT"));
}

export async function cleanUploads(env: Bindings, now: number) {
  const db = env.DB;
  // Keep the pending key until the signature has expired so a repeated PUT fails.
  const staged = await all<Asset>(
    db,
    `SELECT id FROM uploads
    WHERE staged_cleaned=0 AND expires_at<=? ORDER BY expires_at LIMIT 80`,
    now - 60_000,
  );
  if (staged.length) {
    await env.FILES.delete(staged.map((row) => pending(row.id)));
    await sql(
      db,
      `UPDATE uploads SET staged_cleaned=1 WHERE id IN (${staged.map(() => "?")})`,
      ...staged.map((row) => row.id),
    ).run();
  }

  // Retain reservations for the full rolling quota window. Deleting rows queues
  // both keys, including the private copy of any interrupted completion.
  const removed = await sql(
    db,
    `DELETE FROM uploads WHERE id IN (
    SELECT u.id FROM uploads u WHERE u.created_at<?
    AND NOT EXISTS (SELECT 1 FROM users WHERE photo_id=u.id)
    AND NOT EXISTS (SELECT 1 FROM circles WHERE cover_id=u.id OR gift_id=u.id)
    AND NOT EXISTS (SELECT 1 FROM fabrics WHERE photo_id=u.id)
    AND NOT EXISTS (SELECT 1 FROM receipts WHERE upload_id=u.id)
    ORDER BY u.created_at LIMIT 80
  )`,
    now - DAY,
  ).run();

  const queued = await all<Asset>(
    db,
    `
    SELECT id FROM upload_deletions WHERE delete_after<=? ORDER BY delete_after LIMIT 80`,
    now,
  );
  if (queued.length) {
    await env.FILES.delete(
      queued.flatMap((row) => [pending(row.id), verified(row.id)]),
    );
    await sql(
      db,
      `DELETE FROM upload_deletions WHERE id IN (${queued.map(() => "?")})`,
      ...queued.map((row) => row.id),
    ).run();
  }
  return {
    staged: staged.length,
    unreferenced: removed.meta.changes,
    deleted: queued.length,
  };
}

export async function checkDonation(
  c: Ctx,
  id: string,
  circle: string,
  proof: string,
) {
  const db = c.env.DB;
  const row = await one<Upload>(
    db,
    "SELECT * FROM uploads WHERE id=? AND circle_id=? AND donation_digest=? AND purpose='receipt' AND expires_at>? AND NOT EXISTS(SELECT 1 FROM receipts WHERE upload_id=uploads.id)",
    id,
    circle,
    proof,
    Date.now(),
  );
  if (!row) missing();
  if (row.status === "pending") {
    await validateAndCopy(c.env, row);
    await sql(
      db,
      "UPDATE uploads SET status='ready' WHERE id=? AND donation_digest=? AND expires_at>?",
      id,
      proof,
      Date.now(),
    ).run();
  }
}

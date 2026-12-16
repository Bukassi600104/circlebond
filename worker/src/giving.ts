import { parsePhoneNumberFromString } from "libphonenumber-js";
import {
  actor,
  body,
  conflict,
  denied,
  field,
  flag,
  hash,
  invalid,
  missing,
  money,
  one,
  quota,
  sql,
  uid,
  type Api,
  type Ctx,
} from "./shared";
import { member } from "./ledger";
import { deliverNotices } from "./jobs";
import { issueDonation, checkDonation } from "./uploads";
const path = "/donations/:token";
async function link(c: Ctx) {
  const digest = await hash(field(c.req.param("token")));
  const circle = await one<{
    id: string;
    creator_id: string;
    name: string;
    bank_name: string;
    account_number: string;
    account_name: string;
    deadline: number;
  }>(
    c.env.DB,
    `SELECT c.id,c.creator_id,c.name,c.bank_name,c.account_number,c.account_name,c.deadline FROM circles c JOIN donation_links l ON l.circle_id=c.id WHERE l.digest=? AND c.type='SUPPORT' AND c.status='ACTIVE' AND c.donations_enabled=1 AND c.deletion_at IS NULL AND c.deadline>?`,
    digest,
    Date.now(),
  );
  if (!circle) missing();
  return { ...circle, digest };
}
export function registerGiving(app: Api) {
  app.post("/circles/:id/donation-link", async (c) => {
    const circle = await member(c),
      input = await body(c);
    if (circle.type !== "SUPPORT" || circle.creator_id !== actor(c)) denied();
    if (typeof input.enabled !== "boolean") invalid();
    const token = uid() + uid(),
      db = c.env.DB;
    const [r] = await db.batch([
      sql(
        db,
        "UPDATE circles SET donations_enabled=? WHERE id=? AND status='ACTIVE' AND deletion_at IS NULL",
        flag(input.enabled),
        circle.id,
      ),
      sql(db, "DELETE FROM donation_links WHERE circle_id=?", circle.id),
      sql(
        db,
        "INSERT INTO donation_links SELECT ?,id,? FROM circles WHERE id=? AND donations_enabled=1 AND status='ACTIVE' AND deletion_at IS NULL",
        await hash(token),
        Date.now(),
        circle.id,
      ),
    ]);
    if (!r.meta.changes) conflict();
    return c.json({ token: input.enabled ? token : null });
  });
  app.get(path, async (c) => {
    const row = await link(c);
    return c.json({
      name: row.name,
      bank: row.bank_name,
      accountName: row.account_name,
      accountNumber: row.account_number,
      deadline: row.deadline,
    });
  });
  app.post(path + "/uploads", async (c) => {
    const row = await link(c);
    await quota(c.env.DB, "giving:" + row.id, 40, 60000);
    return issueDonation(c, row.id, row.creator_id, row.digest);
  });
  app.post(path, async (c) => {
    const row = await link(c),
      input = await body(c),
      phone = field(input.phone, 16),
      parsed = parsePhoneNumberFromString(phone, { extract: false }),
      email = field(input.email, 254).toLowerCase();
    if (
      !parsed?.isValid() ||
      parsed.number !== phone ||
      !/^\S+@[^@\s]+\.[^@\s]+$/.test(email)
    )
      invalid();
    const db = c.env.DB,
      id = uid(),
      upload = field(input.uploadId),
      proof = await hash(row.digest + field(input.proof)),
      receipt = uid(),
      name = field(input.name, 120),
      amount = money(input.amount, 1),
      anonymous = flag(input.anonymous);
    await checkDonation(c, upload, row.id, proof);
    const [r] = await db.batch([
      sql(
        db,
        `INSERT INTO donors(id,circle_id,name,email,phone,anonymous) SELECT ?,c.id,?,?,?,? FROM circles c JOIN donation_links l ON l.circle_id=c.id JOIN uploads u ON u.circle_id=c.id WHERE c.id=? AND l.digest=? AND u.id=? AND u.donation_digest=? AND u.status='ready' AND NOT EXISTS(SELECT 1 FROM receipts WHERE upload_id=u.id)`,
        id,
        name,
        email,
        phone,
        anonymous,
        row.id,
        row.digest,
        upload,
        proof,
      ),
      sql(
        db,
        "INSERT INTO receipts(id,circle_id,donor_id,upload_id,amount,created_at) SELECT ?,circle_id,id,?,?,? FROM donors WHERE id=?",
        receipt,
        upload,
        amount,
        Date.now(),
        id,
      ),
    ]);
    if (!r.meta.changes) conflict();
    c.executionCtx.waitUntil(deliverNotices(c.env, Date.now(), row.id));
    return c.json({ status: "pending" }, 201);
  });
}

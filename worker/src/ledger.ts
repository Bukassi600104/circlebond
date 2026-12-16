import { supportAmountVisibility } from "../../server/circles/support.ts";
import {
  actor,
  all,
  body,
  conflict,
  denied,
  field,
  invalid,
  missing,
  money,
  one,
  sql,
  uid,
  type Api,
  type Ctx,
} from "./shared";
import { deliverNotices } from "./jobs";

export type CircleAccess = {
  id: string;
  creator_id: string;
  collector_id: string;
  type: string;
  target: number;
  show_target: number;
  show_total: number;
  hide_amounts: number;
  status: string;
  deadline: number;
  role: string;
  muted: number;
  reminder_first: number;
  reminder_last: number;
  reminders_enabled: number;
  comments_enabled: number;
  slow_seconds: number;
};
export async function member(c: Ctx) {
  const row = await one<CircleAccess>(
    c.env.DB,
    `SELECT c.*,m.role,m.muted FROM memberships m JOIN circles c ON c.id=m.circle_id
 WHERE m.circle_id=? AND m.user_id=? AND m.status='joined' AND c.status<>'PURGED'`,
    c.req.param("id"),
    actor(c),
  );
  if (!row) missing();
  return row;
}
export function notify(c: Ctx) {
  c.executionCtx.waitUntil(
    deliverNotices(c.env, Date.now(), field(c.req.param("id"))),
  );
}
function visible(circle: CircleAccess, user: string, self: boolean) {
  return supportAmountVisibility({
    isManager:
      circle.type !== "SUPPORT" ||
      [circle.creator_id, circle.collector_id].includes(user),
    isSelf: self,
    showTargetToMembers: !!circle.show_target,
    showConfirmedTotalToMembers: !!circle.show_total,
    hideIndividualAmounts: !!circle.hide_amounts,
  });
}
async function balance(c: Ctx) {
  const circle = await member(c),
    user = actor(c),
    db = c.env.DB;
  const flags = visible(circle, user, false);
  const [people, total] = await db.batch<Record<string, unknown>>([
    sql(
      db,
      `SELECT m.user_id id,m.role,u.display_name name,m.share,
 coalesce(sum(CASE WHEN r.status='confirmed' THEN r.amount ELSE 0 END),0) confirmed,
 max(CASE WHEN r.status='pending' THEN 1 ELSE 0 END) pending
 FROM memberships m JOIN users u ON u.id=m.user_id LEFT JOIN receipts r ON r.circle_id=m.circle_id AND r.user_id=m.user_id
 WHERE m.circle_id=? AND m.status='joined' GROUP BY m.user_id ORDER BY m.role='creator' DESC,m.joined_at,m.user_id`,
      circle.id,
    ),
    sql(
      db,
      "SELECT coalesce(sum(amount),0) paid FROM receipts WHERE circle_id=? AND status='confirmed'",
      circle.id,
    ),
  ]);
  const paid = Number(total.results[0].paid);
  const members = people.results.map((p) => {
    const reveal = visible(circle, user, p.id === user).individualAmount;
    const share = Number(p.share),
      confirmed = Number(p.confirmed);
    return {
      id: p.id,
      name: p.name,
      role: p.role,
      isCollector: circle.collector_id === p.id,
      profileImageUrl: "/api/v1/users/" + p.id + "/profile-image",
      share: reveal ? share : null,
      confirmed: reveal ? confirmed : null,
      remaining: reveal ? Math.max(0, share - confirmed) : null,
      progress: reveal && share ? Math.min(1, confirmed / share) : null,
      receiptUploaded:
        (p.id === user ||
          circle.collector_id === user ||
          circle.creator_id === user) &&
        !!p.pending,
    };
  });
  return c.json({
    members,
    donations: await all(
      db,
      "SELECT CASE WHEN d.anonymous=1 AND ?1=0 THEN 'Anonymous' ELSE d.name END name,CASE WHEN ?2=1 THEN r.amount ELSE NULL END amount FROM donors d JOIN receipts r ON r.donor_id=d.id WHERE d.circle_id=?3 AND r.status='confirmed'",
      Number(circle.collector_id === user),
      Number(flags.individualAmount),
      circle.id,
    ),
    targetAmount: flags.target ? circle.target : null,
    currentAmount: flags.confirmedTotal ? paid : null,
    remaining:
      flags.target && flags.confirmedTotal
        ? Math.max(0, circle.target - paid)
        : null,
  });
}
export function registerLedger(app: Api) {
  const path = "/circles/:id";
  app.get(path + "/balance", balance);
  app.get(path + "/members", balance);
  app.post(path + "/collector", async (c) => {
    const circle = await member(c),
      input = await body(c);
    if (circle.creator_id !== actor(c)) denied();
    const selected = field(input.userId);
    if (circle.type === "ASO_EBI" && selected !== circle.creator_id) invalid();
    const number = field(input.paymentAccountNumber, 10, 10);
    if (!/^\d{10}$/.test(number)) invalid();
    const saved = await sql(
      c.env.DB,
      `UPDATE circles SET collector_id=?1,bank_name=?2,account_name=?3,account_number=?4,updated_at=?5,version=version+1
 WHERE id=?6 AND creator_id=?7 AND status IN ('ACTIVE','DRAFT') AND deletion_at IS NULL
 AND EXISTS(SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id WHERE circle_id=?6 AND user_id=?1 AND m.status='joined' AND u.status='active')
 AND NOT EXISTS(SELECT 1 FROM fee_attempts WHERE circle_id=?6 AND status IN ('creating','pending','applying','review'))
 AND NOT EXISTS(SELECT 1 FROM receipts WHERE circle_id=?6 AND status='pending')`,
      selected,
      field(input.paymentBankName, 90),
      field(input.paymentAccountName, 140),
      number,
      Date.now(),
      circle.id,
      actor(c),
    ).run();
    if (!saved.meta.changes) conflict();
    return c.json({ collectorId: selected });
  });
  app.get(path + "/payment-account", async (c) => {
    const circle = await member(c);
    if (!["ACTIVE", "TARGET_REACHED"].includes(circle.status)) denied();
    const account = await one(
      c.env.DB,
      "SELECT bank_name bankName,account_name accountName,account_number accountNumber,collector_id collectorId FROM circles WHERE id=?",
      circle.id,
    );
    return c.json({ account });
  });
  app.post(path + "/receipts", async (c) => {
    const circle = await member(c),
      user = actor(c),
      input = await body(c),
      id = uid();
    const data = await sql(
      c.env.DB,
      `INSERT INTO receipts(id,circle_id,user_id,upload_id,amount,created_at)
 SELECT ?1,c.id,m.user_id,a.id,?2,?3 FROM circles c
 JOIN memberships m ON m.circle_id=c.id AND m.status='joined' AND m.user_id=?4
 JOIN uploads a ON a.id=?5 AND a.circle_id=c.id AND a.user_id=m.user_id AND a.donation_digest IS NULL AND a.status='ready' AND a.purpose='receipt'
 WHERE c.id=?6 AND c.status='ACTIVE' AND c.deadline>?3 AND c.deletion_at IS NULL
 ON CONFLICT(upload_id) DO NOTHING`,
      id,
      money(input.amount, 1),
      Date.now(),
      user,
      field(input.uploadId),
      circle.id,
    ).run();
    if (!data.meta.changes)
      conflict(
        "Check that this receipt is ready and has not already been sent.",
      );
    notify(c);
    return c.json({ id, status: "pending" }, 201);
  });
  app.get(path + "/receipts", async (c) => {
    const circle = await member(c),
      user = actor(c);
    return c.json({
      receipts: await all(
        c.env.DB,
        `SELECT id,user_id userId, (SELECT CASE WHEN anonymous=1 AND ?=0 THEN 'Anonymous' ELSE name END FROM donors WHERE id=receipts.donor_id) donorName,amount,status,reason rejectionReason,created_at createdAt,reviewed_at reviewedAt FROM receipts WHERE circle_id=? AND (user_id=? OR ?=1) ORDER BY created_at DESC,id`,
        Number(circle.collector_id === user),
        circle.id,
        user,
        Number([circle.collector_id, circle.creator_id].includes(user)),
      ),
    });
  });
  app.post(path + "/receipts/:receiptId/review", async (c) => {
    const circle = await member(c),
      user = actor(c);
    if (user !== circle.collector_id) denied();
    const input = await body(c),
      id = field(c.req.param("receiptId"));
    if (
      !["approve", "confirm", "reject"].includes(String(input.decision)) ||
      typeof input.decision !== "string"
    )
      invalid();
    const reject = input.decision === "reject",
      status = reject ? "rejected" : "confirmed",
      reason = reject
        ? field(input.rejectionReason ?? input.reason, 250)
        : null;
    const result = await sql(
      c.env.DB,
      `UPDATE receipts SET status=?1,reason=?2,reviewer_id=?3,reviewed_at=?4
 WHERE id=?5 AND circle_id=?6 AND status='pending' AND EXISTS(SELECT 1 FROM circles WHERE id=?6 AND collector_id=?3 AND status IN ('ACTIVE','TARGET_REACHED') AND deletion_at IS NULL)`,
      status,
      reason,
      user,
      Date.now(),
      id,
      circle.id,
    ).run();
    if (!result.meta.changes)
      conflict("This receipt is no longer waiting for review.");
    notify(c);
    return c.json({ id, status, reason });
  });
}

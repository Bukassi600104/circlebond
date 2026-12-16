import { calculateEqualAllocations } from "../../server/circles/gift.ts";
import { SUPPORT_TYPES } from "../../server/circles/support.ts";
import {
  actor,
  body,
  conflict,
  denied,
  field,
  flag,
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

export async function profile(c: Ctx, creator = false) {
  const id = actor(c);
  const user = await one<{ country: string; phone: string; email: string }>(
    c.env.DB,
    `SELECT u.email,u.country,u.phone FROM users u JOIN uploads a ON a.id=u.photo_id AND a.user_id=u.id AND a.status='ready' AND a.purpose='profile'
 WHERE u.id=? AND u.status='active' AND u.emailVerified=1 AND u.terms_at IS NOT NULL AND u.privacy_at IS NOT NULL`,
    id,
  );
  if (!user) denied();
  if (
    creator &&
    (user.country !== "NG" ||
      (c.env.ENVIRONMENT !== "local" && c.req.raw.cf?.country !== "NG"))
  )
    denied();
  return user;
}
type Row = Record<string, unknown>;
function text(v: unknown, max: number) {
  return v == null ? null : field(v, max, 0) || null;
}
function date(v: unknown) {
  if (v == null) return null;
  if (typeof v === "string") {
    const date = Date.parse(
      /^\d{4}-\d\d-\d\d$/.test(v) ? v + "T23:59:59.999+01:00" : v,
    );
    if (!Number.isFinite(date)) invalid();
    return date;
  }
  return money(v, 1, 8640000000000000);
}
function read(input: Row, previous: Row, type: string) {
  if (input.currency !== undefined && input.currency !== "NGN") invalid();
  if (input.type !== undefined && input.type !== type) invalid();
  if (!["GIFT", "SUPPORT", "ASO_EBI"].includes(type)) invalid();
  const aso = type === "ASO_EBI",
    support = type === "SUPPORT";
  const capacity = money(
    input.memberLimit ??
      input.memberCapacity ??
      previous.member_limit ??
      (aso ? 25 : 10),
    1,
    aso ? 100000 : 100,
  );
  const target = money(input.targetAmount ?? previous.target ?? 0);
  const name = field(input.name ?? input.circleName ?? previous.name, 130);
  const split = input.contributionMode ?? previous.split ?? "equal";
  if (split !== "equal" && split !== "custom") invalid();
  const share = aso
    ? 0
    : split === "equal"
      ? target
        ? calculateEqualAllocations(
            target,
            Array.from({ length: capacity }, (_, i) => String(i)),
          )[0].expectedAmount
        : 0
      : money(input.creatorAmount ?? previous.share ?? 0, 0, target);
  const bankNumber = text(
    input.paymentAccountNumber ?? previous.account_number,
    10,
  );
  if (bankNumber && !/^\d{10}$/.test(bankNumber)) invalid();
  const subtype = support
    ? text(input.supportType ?? previous.support_type, 50)
    : null;
  if (subtype && !SUPPORT_TYPES.some((k) => k === subtype && k !== "other"))
    invalid();
  const boolean = (key: string, column: string, d = 0) =>
    flag(input[key], Number(previous[column] ?? d));
  const data = {
    name,
    description: text(input.description ?? previous.description, 3000) ?? "",
    member_limit: capacity,
    target,
    split,
    deadline: date(input.deadline ?? previous.deadline),
    bank_name: text(input.paymentBankName ?? previous.bank_name, 90),
    account_name: text(input.paymentAccountName ?? previous.account_name, 140),
    account_number: bankNumber,
    gift_title:
      type === "GIFT"
        ? text(input.giftTitle ?? previous.gift_title, 160)
        : null,
    gift_id:
      "giftId" in input ? text(input.giftId, 100) : (previous.gift_id ?? null),
    cover_id:
      "coverId" in input
        ? text(input.coverId, 100)
        : (previous.cover_id ?? null),
    support_type: subtype,
    beneficiary: support
      ? text(input.beneficiary ?? previous.beneficiary, 200)
      : null,
    private_beneficiary: support
      ? boolean("privateBeneficiary", "private_beneficiary")
      : 0,
    show_target: support ? boolean("showTargetToMembers", "show_target", 1) : 1,
    show_total: support
      ? boolean("showConfirmedTotalToMembers", "show_total", 1)
      : 1,
    hide_amounts: support
      ? boolean("hideIndividualAmounts", "hide_amounts")
      : 0,
    approval: boolean("requireApproval", "approval"),
  };
  return { data, share };
}
async function save(c: Ctx, routeType?: string, edit = false) {
  const user = actor(c),
    db = c.env.DB;
  await profile(c, true);
  const input = await body(c),
    id = edit ? field(c.req.param("id")) : uid();
  const prev = edit
    ? await one(
        db,
        `SELECT c.*,m.share FROM circles c JOIN memberships m ON m.circle_id=c.id AND m.user_id=c.creator_id WHERE c.id=? AND c.creator_id=?`,
        id,
        user,
      )
    : {};
  if (!prev) missing();
  if (
    edit &&
    (prev.status !== "DRAFT" || prev.version !== money(input.version, 1))
  )
    conflict();
  if (!edit) await quota(db, "draft:" + user, 10, 3600000);
  const type = field(routeType ?? prev.type ?? input.type);
  const { data, share } = read(input, prev, type);
  for (const [asset, purpose] of [
    [data.cover_id, "cover"],
    [data.gift_id, "gift"],
  ]) {
    if (
      asset &&
      (!edit ||
        !(await one(
          db,
          "SELECT 1 FROM uploads WHERE id=? AND user_id=? AND circle_id=? AND status='ready' AND purpose=?",
          asset,
          user,
          id,
          purpose,
        )))
    )
      invalid();
  }
  const now = Date.now(),
    keys = Object.keys(data),
    values = Object.values(data);
  if (!edit) {
    await db.batch([
      sql(
        db,
        `INSERT INTO circles(id,creator_id,collector_id,type,created_at,updated_at,${keys.join(",")}) VALUES(?,?,?,?,?,?,${keys.map(() => "?")})`,
        id,
        user,
        user,
        type,
        now,
        now,
        ...values,
      ),
      sql(
        db,
        "INSERT INTO memberships(circle_id,user_id,role,share,joined_at) VALUES(?,?,'creator',?,?)",
        id,
        user,
        share,
        now,
      ),
    ]);
  } else {
    const [saved] = await db.batch([
      sql(
        db,
        `UPDATE circles SET ${keys.map((k) => k + "=?")},version=version+1,updated_at=? WHERE id=? AND creator_id=? AND status='DRAFT' AND version=? AND NOT EXISTS(SELECT 1 FROM fee_attempts WHERE circle_id=? AND status IN ('creating','pending','applying','review'))`,
        ...values,
        now,
        id,
        user,
        prev.version,
        id,
      ),
      sql(
        db,
        `UPDATE memberships SET share=? WHERE circle_id=? AND user_id=? AND changes()=1`,
        share,
        id,
        user,
      ),
    ]);
    if (!saved.meta.changes) conflict();
  }
  return c.json(
    {
      id,
      circleId: id,
      status: "DRAFT",
      version: Number(prev.version ?? 0) + 1,
      creatorAmount: share,
    },
    edit ? 200 : 201,
  );
}
export function registerDrafts(app: Api) {
  app.post("/circles", (c) => save(c));
  app.post("/circles/gift", (c) => save(c, "GIFT"));
  app.post("/circles/support", (c) => save(c, "SUPPORT"));
  app.post("/circles/aso-ebi", (c) => save(c, "ASO_EBI"));
  app.patch("/circles/:id/draft", (c) => save(c, undefined, true));
  app.get("/circles/:id/draft", async (c) => {
    const row = await one(
      c.env.DB,
      `SELECT c.id,c.type,c.name,c.description,c.target targetAmount,c.member_limit memberLimit,c.deadline,c.bank_name paymentBankName,c.account_name paymentAccountName,c.account_number paymentAccountNumber,c.split contributionMode,c.gift_title giftTitle,c.cover_id coverId,c.gift_id giftId,c.support_type supportType,c.beneficiary,c.private_beneficiary privateBeneficiary,c.show_target showTargetToMembers,c.show_total showConfirmedTotalToMembers,c.hide_amounts hideIndividualAmounts,c.approval requireApproval,c.version,m.share creatorAmount
 FROM circles c JOIN memberships m ON m.circle_id=c.id AND m.user_id=c.creator_id WHERE c.id=? AND c.creator_id=? AND c.status='DRAFT'`,
      c.req.param("id"),
      actor(c),
    );
    if (!row) missing();
    for (const key of [
      "privateBeneficiary",
      "showTargetToMembers",
      "showConfirmedTotalToMembers",
      "hideIndividualAmounts",
      "requireApproval",
    ])
      row[key] = !!row[key];
    return c.json({ draft: row });
  });
}

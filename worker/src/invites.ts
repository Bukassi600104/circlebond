import { parsePhoneNumberFromString } from "libphonenumber-js";
import { profile } from "./drafts";
import { readCover } from "./uploads";
import {
  actor,
  body,
  conflict,
  denied,
  field,
  hash,
  invalid,
  missing,
  money,
  one,
  all,
  sql,
  uid,
  type Api,
  type Ctx,
} from "./shared";
type Invitation = {
  id: string;
  circle_id: string;
  category: string | null;
  email: string | null;
  phone: string | null;
  name: string;
  description: string;
  inviter: string;
  type: string;
  approval: number;
  cover_id: string | null;
  deadline: number;
  member_count: number;
  allocation: number | null;
  hide_amounts: number;
};
async function lookup(c: Ctx) {
  const digest = await hash(field(c.req.param("token"), 160));
  const row = await one<Invitation>(
    c.env.DB,
    `SELECT i.id,i.circle_id,i.email,i.phone,c.name,c.description,c.type,c.approval,c.cover_id,c.deadline,c.member_count,c.hide_amounts,u.display_name inviter,k.name category,
 CASE WHEN c.type='ASO_EBI' THEN k.price WHEN c.split='custom' THEN i.share ELSE
 (c.target-(SELECT coalesce(sum(share),0) FROM memberships WHERE circle_id=c.id AND status='joined')+c.member_limit-c.member_count-1)/(c.member_limit-c.member_count) END allocation
 FROM invitations i JOIN circles c ON c.id=i.circle_id JOIN users u ON u.id=i.invited_by
 LEFT JOIN categories k ON k.id=i.category_id AND k.circle_id=c.id
 WHERE i.digest=?1 AND i.status='open' AND i.expires_at>?2 AND c.status='ACTIVE' AND c.deadline>?2 AND c.deletion_at IS NULL AND (c.type='ASO_EBI' OR c.member_count<c.member_limit)`,
    digest,
    Date.now(),
  );
  if (!row) missing();
  return row;
}
function guest(row: Invitation) {
  return {
    name: row.name,
    type: row.type,
    description: row.description,
    invitedBy: row.inviter,
    category: row.category,
    hasCover: Boolean(row.cover_id),
    share: row.allocation,
    deadline: new Date(row.deadline).toISOString(),
    memberCount: row.member_count,
    approvalRequired: !!row.approval,
  };
}
async function managed(c: Ctx) {
  const id = field(c.req.param("id")),
    user = actor(c);
  const circle = await one<{
    deadline: number;
    type: string;
    split: string;
    target: number;
  }>(
    c.env.DB,
    "SELECT deadline,type,split,target FROM circles WHERE id=? AND creator_id=? AND status IN ('DRAFT','ACTIVE') AND deletion_at IS NULL",
    id,
    user,
  );
  if (!circle) missing();
  return { id, user, circle };
}
async function transition(
  c: Ctx,
  invId: string,
  circle: string,
  prior: string,
  status: string,
  user: string | null,
) {
  try {
    const saved = await sql(
      c.env.DB,
      `UPDATE invitations SET status=?,claimed_by=coalesce(?,claimed_by) WHERE id=? AND circle_id=? AND status=? AND expires_at>?`,
      status,
      user,
      invId,
      circle,
      prior,
      Date.now(),
    ).run();
    if (!saved.meta.changes) conflict();
  } catch (e) {
    if (String(e).includes("invite_conflict"))
      conflict("This invitation or share is no longer available.");
    throw e;
  }
  return c.json({
    circleId: circle,
    status: status === "used" ? "joined" : status,
  });
}
export function registerInvites(api: Api) {
  const base = "/circles/:id/invitations";
  api.post(base, async (c) => {
    const { id, user, circle } = await managed(c),
      input = await body(c);
    const email = input.email ? field(input.email, 254).toLowerCase() : null;
    if (email && !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email)) invalid();
    const phone = input.phone ? field(input.phone, 16) : null;
    if (phone) {
      const p = parsePhoneNumberFromString(phone, { extract: false });
      if (!p?.isValid() || p.number !== phone) invalid();
    }
    const category = input.categoryId ? field(input.categoryId) : null;
    if (circle.type === "ASO_EBI") {
      if (
        !category ||
        !(await one(
          c.env.DB,
          "SELECT 1 FROM categories WHERE id=? AND circle_id=?",
          category,
          id,
        ))
      )
        invalid();
    } else if (category) invalid();
    const share =
      input.share == null ? null : money(input.share, 0, circle.target);
    if (share !== null && circle.split !== "custom") invalid();
    if (circle.type === "GIFT" && circle.split === "custom" && share === null)
      invalid();
    const token = uid() + uid(),
      invId = uid(),
      now = Date.now();
    await sql(
      c.env.DB,
      `INSERT INTO invitations(id,circle_id,digest,invited_by,email,phone,category_id,share,expires_at,created_at)
 VALUES(?,?,?,?,?,?,?,?,?,?)`,
      invId,
      id,
      await hash(token),
      user,
      email,
      phone,
      category,
      share,
      circle.deadline ?? now + 30 * 86400000,
      now,
    ).run();
    return c.json({ id: invId, token }, 201);
  });
  api.get(base, async (c) => {
    const { id } = await managed(c);
    return c.json({
      invitations: await all(
        c.env.DB,
        "SELECT id,email,phone,category_id categoryId,share,status,expires_at expiresAt FROM invitations WHERE circle_id=? ORDER BY created_at DESC,id",
        id,
      ),
    });
  });
  api.get("/invitations/:token", async (c) =>
    c.json({ circle: guest(await lookup(c)) }),
  );
  api.get("/invitations/:token/cover", async (c) =>
    readCover(c.env, (await lookup(c)).circle_id),
  );
  api.post("/invitations/:token/respond", async (c) => {
    const row = await lookup(c),
      input = await body(c);
    if (input.action === "open") return c.json({ circle: guest(row) });
    const user = await profile(c);
    if (
      (row.email && row.email.toLowerCase() !== user.email.toLowerCase()) ||
      (row.phone && row.phone !== user.phone)
    )
      denied();
    if (input.action !== "accept" && input.action !== "decline") invalid();
    if (
      await one(
        c.env.DB,
        "SELECT 1 FROM memberships WHERE circle_id=? AND user_id=?",
        row.circle_id,
        actor(c),
      )
    )
      conflict();
    return transition(
      c,
      row.id,
      row.circle_id,
      "open",
      input.action === "decline"
        ? "declined"
        : row.approval
          ? "pending"
          : "used",
      actor(c),
    );
  });
  const decide = async (c: Ctx) => {
    const { id } = await managed(c),
      input = await body(c);
    const invite = field(c.req.param("invitationId") ?? input.invitationId);
    if (input.action === "revoke")
      return transition(c, invite, id, "open", "revoked", null);
    if (input.action !== "approve" && input.action !== "reject") invalid();
    return transition(
      c,
      invite,
      id,
      "pending",
      input.action === "approve" ? "used" : "declined",
      null,
    );
  };
  api.patch(base + "/:invitationId", decide);
  api.post("/circles/:id/members", decide);
}

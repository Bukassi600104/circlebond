import {
  actor,
  one,
  all,
  invalid,
  denied,
  missing,
  conflict,
  type Api,
  type Ctx,
} from "./shared";
import { supportAmountVisibility } from "../../server/circles/support.ts";

export async function requirePublishable(c: Ctx, id: string) {
  const user = actor(c);
  const row = await one(
    c.env.DB,
    `SELECT c.*,u.country,u.terms_at,u.privacy_at,u.photo_id,
 EXISTS(SELECT 1 FROM uploads a WHERE a.id=c.cover_id AND a.circle_id=c.id AND a.purpose='cover' AND a.status='ready') AS covered
 FROM circles c JOIN users u ON u.id=c.creator_id WHERE c.id=? AND c.creator_id=?`,
    id,
    user,
  );
  if (!row) missing();
  if (row.country !== "NG" || !row.terms_at || !row.privacy_at || !row.photo_id)
    denied();
  if (c.env.ENVIRONMENT !== "local" && c.req.raw.cf?.country !== "NG") denied();
  if (row.status !== "DRAFT") conflict();
  if (
    !row.name ||
    !row.bank_name ||
    !row.account_name ||
    !/^\d{10}$/.test(String(row.account_number)) ||
    Number(row.deadline) <= Date.now()
  )
    invalid();
  if (row.type === "ASO_EBI" ? !row.covered : !row.target) invalid();
}

const summaryQuery = `SELECT c.*,m.role,
 (SELECT coalesce(sum(amount),0) FROM receipts r WHERE r.circle_id=c.id AND r.status='confirmed') AS paid
 FROM memberships m JOIN circles c ON c.id=m.circle_id WHERE m.user_id=? AND m.status='joined'`;
function summary(r: Record<string, unknown>) {
  const visibility = supportAmountVisibility({
    isManager:
      r.type !== "SUPPORT" || r.role === "creator" || r.role === "co_admin",
    isSelf: false,
    showTargetToMembers: Boolean(r.show_target),
    showConfirmedTotalToMembers: Boolean(r.show_total),
    hideIndividualAmounts: Boolean(r.hide_amounts),
  });
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    status: r.status,
    memberCount: r.member_count,
    memberLimit: r.member_limit,
    role: r.role,
    targetAmount: visibility.target ? r.target : null,
    currentAmount: visibility.confirmedTotal ? r.paid : null,
    deadline: r.deadline ? new Date(Number(r.deadline)).toISOString() : null,
    imageUrl: r.cover_id ? "/api/v1/circles/" + r.id + "/cover-image" : null,
  };
}
function page(value: string, min: number) {
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < min
  )
    invalid();
  return Number(value);
}
export function registerCircles(api: Api) {
  api.get("/circles", async (c) => {
    const user = actor(c),
      cursor = page(c.req.query("cursor") ?? "0", 0),
      limit = Math.min(50, page(c.req.query("limit") ?? "20", 1));
    const rows = await all(
      c.env.DB,
      summaryQuery + " ORDER BY c.created_at DESC,c.id ASC LIMIT ? OFFSET ?",
      user,
      limit + 1,
      cursor,
    );
    return c.json({
      circles: rows.slice(0, limit).map(summary),
      nextCursor: rows.length > limit ? String(cursor + limit) : undefined,
    });
  });
  api.get("/circles/:id", async (c) => {
    const row = await one(
      c.env.DB,
      summaryQuery + " AND c.id=?",
      actor(c),
      c.req.param("id"),
    );
    if (!row) missing();
    return c.json({ circle: summary(row) });
  });
}

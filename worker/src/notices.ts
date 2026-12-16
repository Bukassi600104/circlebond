import {
  actor,
  all,
  body,
  denied,
  field,
  flag,
  invalid,
  missing,
  money,
  sql,
  type Api,
  type Ctx,
} from "./shared";
import { member, notify } from "./ledger";
import { queueManual } from "./jobs";
import { assertReminderRecipients } from "../../server/notifications/rules.ts";
const path = "/circles/:id";
export function registerNotices(app: Api) {
  app.get("/notifications", async (c) => {
    const before = c.req.query("before");
    const limit = money(Number(c.req.query("limit") ?? 50), 1, 100);
    const rows = await all(
      c.env.DB,
      `SELECT id,circle_id circleId,kind,body,created_at createdAt,read_at readAt FROM notifications WHERE user_id=?1 AND dismissed_at IS NULL AND (?2 IS NULL OR (created_at,id)<(SELECT created_at,id FROM notifications WHERE id=?2 AND user_id=?1)) ORDER BY created_at DESC,id DESC LIMIT ?3`,
      actor(c),
      before ?? null,
      limit,
    );
    return c.json({ notifications: rows });
  });
  app.post("/notifications/read-all", async (c) => {
    await sql(
      c.env.DB,
      "UPDATE notifications SET read_at=? WHERE user_id=? AND read_at IS NULL",
      Date.now(),
      actor(c),
    ).run();
    return c.json({ ok: true });
  });
  app.patch("/notifications/:notificationId", async (c) => {
    const user = actor(c),
      { action } = await body(c);
    if (action !== "read" && action !== "dismiss") invalid();
    const result = await sql(
      c.env.DB,
      `UPDATE notifications SET read_at=coalesce(read_at,?1),dismissed_at=CASE WHEN ?2='dismiss' THEN ?1 ELSE dismissed_at END WHERE id=?3 AND user_id=?4`,
      Date.now(),
      action,
      c.req.param("notificationId"),
      user,
    ).run();
    if (!result.meta.changes) missing();
    return c.json({ ok: true });
  });
  app.patch(path + "/notifications/mute", async (c) => {
    const circle = await member(c),
      { muted } = await body(c);
    if (typeof muted !== "boolean") invalid();
    await sql(
      c.env.DB,
      "UPDATE memberships SET muted=? WHERE circle_id=? AND user_id=?",
      flag(muted),
      circle.id,
      actor(c),
    ).run();
    return c.json({ ok: true });
  });
  app.get(path + "/settings", async (c) => {
    const row = await member(c);
    return c.json({
      muted: !!row.muted,
      remindersEnabled: !!row.reminders_enabled,
      firstDays: row.reminder_first,
      lastDays: row.reminder_last,
      slowSeconds: row.slow_seconds,
      commentsEnabled: !!row.comments_enabled,
    });
  });
  const change = async (c: Ctx) => {
    const row = await member(c);
    if (row.creator_id !== actor(c)) denied();
    const input = await body(c);
    const allowed = [
      "remindersEnabled",
      "firstDays",
      "lastDays",
      ...(c.req.path.endsWith("/settings")
        ? ["slowSeconds", "commentsEnabled"]
        : []),
    ];
    if (
      !Object.keys(input).length ||
      Object.keys(input).some((k) => !allowed.includes(k) || input[k] === null)
    )
      invalid();
    const first = money(input.firstDays ?? row.reminder_first, 1, 365),
      last = money(input.lastDays ?? row.reminder_last, 0, 364);
    if (first <= last) invalid();
    const result = await sql(
      c.env.DB,
      `UPDATE circles SET reminders_enabled=coalesce(?,reminders_enabled),reminder_first=coalesce(?,reminder_first),reminder_last=coalesce(?,reminder_last),slow_seconds=coalesce(?,slow_seconds),comments_enabled=coalesce(?,comments_enabled),updated_at=? WHERE id=? AND creator_id=? AND deletion_at IS NULL AND coalesce(?,reminder_first)>coalesce(?,reminder_last)`,
      input.remindersEnabled === undefined
        ? null
        : flag(input.remindersEnabled),
      input.firstDays ?? null,
      input.lastDays ?? null,
      input.slowSeconds === undefined ? null : money(input.slowSeconds, 0, 60),
      input.commentsEnabled === undefined ? null : flag(input.commentsEnabled),
      Date.now(),
      row.id,
      actor(c),
      input.firstDays ?? null,
      input.lastDays ?? null,
    ).run();
    if (!result.meta.changes) invalid();
    return c.json({ ok: true });
  };
  app.patch(path + "/settings", change);
  app.patch(path + "/reminders", change);
  app.post(path + "/reminders", async (c) => {
    const circle = await member(c);
    if (circle.creator_id !== actor(c)) denied();
    const { recipientIds } = await body(c);
    let ids: string[];
    try {
      ids = assertReminderRecipients(recipientIds);
    } catch {
      invalid();
    }
    const result = await queueManual(
      c.env.DB,
      circle.id,
      ids.map((id) => field(id)),
      Date.now(),
    );
    if (result.results.length) notify(c);
    return c.json({ sent: result.results.length });
  });
}

import {
  actor,
  body,
  conflict,
  denied,
  field,
  invalid,
  one,
  sql,
  type Api,
  type Bindings,
} from "./shared";
import { member, notify } from "./ledger";
import { syncErasures } from "./jobs/backup";
const day = 86400000;
function sixMonths(now: number) {
  const d = new Date(now + 3600000),
    date = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + 7, 0);
  d.setUTCDate(Math.min(date, d.getUTCDate()));
  return d.getTime() - 3600000;
}
async function erase(db: D1Database, now: number, id: string | null) {
  return sql(
    db,
    `DELETE FROM circles WHERE id IN (SELECT c.id FROM circles c WHERE c.deletion_at IS NOT NULL AND (?2 IS NULL OR c.id=?2)
 AND NOT EXISTS(SELECT 1 FROM deletion_votes WHERE circle_id=c.id AND response='object')
 AND (c.deletion_at<=?1 OR NOT EXISTS(SELECT 1 FROM memberships m WHERE m.circle_id=c.id AND m.status='joined' AND NOT EXISTS(SELECT 1 FROM deletion_votes v WHERE v.circle_id=c.id AND v.user_id=m.user_id AND response='ok')))
 LIMIT 10)`,
    now,
    id,
  ).run();
}
export async function lifetimeJobs(env: Bindings, now: number) {
  const db = env.DB;
  await erase(db, now, null);
  await db.batch([
    sql(
      db,
      `UPDATE circles SET purged_at=?1,bank_name=NULL,account_name=NULL,account_number=NULL,version=version+1 WHERE id IN (SELECT id FROM circles WHERE closed_at IS NOT NULL AND purge_at<=?1 AND purged_at IS NULL AND deletion_at IS NULL LIMIT 20)`,
      now,
    ),
    sql(
      db,
      `INSERT INTO notifications(id,user_id,circle_id,kind,body,event_key,created_at)
 SELECT lower(hex(randomblob(16))),m.user_id,c.id,'retention','Your circle records will be cleared on '||date(c.purge_at/1000,'unixepoch','+1 hour')||'. Download your records from your account settings.','retention:'||c.id,?1
 FROM circles c JOIN memberships m ON m.circle_id=c.id AND m.status='joined'
 WHERE c.closed_at IS NOT NULL AND c.purged_at IS NULL AND c.deletion_at IS NULL AND c.purge_at>?1 AND c.purge_at<=?2 ON CONFLICT DO NOTHING`,
      now,
      now + 30 * day,
    ),
    sql(
      db,
      `INSERT INTO notifications(id,user_id,circle_id,kind,body,event_key,created_at)
 SELECT lower(hex(randomblob(16))),creator_id,id,'deadline','Your deadline has passed. Extend your circle or close it with what you have collected.','deadline:'||id||':'||deadline,?1 FROM circles WHERE status='ACTIVE' AND deadline<=?1 AND deletion_at IS NULL ON CONFLICT DO NOTHING`,
      now,
    ),
  ]);
}
export function registerLifetime(app: Api) {
  const path = "/circles/:id";
  app.get(path + "/lifecycle", async (c) => {
    const circle = await member(c);
    return c.json(
      await one(
        c.env.DB,
        `SELECT status,deletion_at deletionAt,closed_at closedAt,purge_at purgeAt,purged_at purgedAt,(SELECT count(*) FROM deletion_votes WHERE circle_id=?1 AND response='object') objections,(SELECT response FROM deletion_votes WHERE circle_id=?1 AND user_id=?2) response FROM circles WHERE id=?1`,
        circle.id,
        actor(c),
      ),
    );
  });
  app.post(path + "/lifecycle", async (c) => {
    const circle = await member(c),
      input = await body(c),
      user = actor(c),
      id = circle.id,
      db = c.env.DB,
      now = Date.now(),
      action = field(input.action);
    if (["ok", "object", "withdraw"].includes(action)) {
      const result = await sql(
        db,
        `INSERT INTO deletion_votes(circle_id,user_id,response,reason,created_at)
 SELECT ?1,?2,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM circles WHERE id=?1 AND deletion_at IS NOT NULL AND (deletion_at>?5 OR ?6='withdraw'))
 AND (?6<>'withdraw' OR EXISTS(SELECT 1 FROM deletion_votes WHERE circle_id=?1 AND user_id=?2 AND response='object'))
 ON CONFLICT(circle_id,user_id) DO UPDATE SET response=excluded.response,reason=excluded.reason,created_at=excluded.created_at WHERE deletion_votes.response<>'object' OR ?6='withdraw'`,
        id,
        user,
        action === "object" ? "object" : "ok",
        action === "object" && input.reason ? field(input.reason, 500) : null,
        now,
        action,
      ).run();
      if (!result.meta.changes) conflict();
      const deleted = !!(await erase(db, now, id)).meta.changes;
      if (deleted && c.env.BACKUPS)
        c.executionCtx.waitUntil(syncErasures(c.env));
      return c.json({ ok: true, deleted });
    }
    if (user !== circle.creator_id) denied();
    if (action === "delete") {
      const r = await sql(
        db,
        "UPDATE circles SET deletion_at=?,version=version+1 WHERE id=? AND deletion_at IS NULL AND NOT EXISTS(SELECT 1 FROM fee_attempts WHERE circle_id=? AND status IN ('creating','pending','applying','review'))",
        now + 3 * day,
        id,
        id,
      ).run();
      if (!r.meta.changes) conflict();
      notify(c);
      return c.json({ deletionAt: now + 3 * day });
    }
    if (action === "archive") {
      if (
        !(
          await sql(
            db,
            "UPDATE circles SET status='ARCHIVED' WHERE id=? AND status IN ('COMPLETED','CANCELLED') AND deletion_at IS NULL",
            id,
          ).run()
        ).meta.changes
      )
        conflict();
      return c.json({ ok: true });
    }
    if (!["complete", "cancel", "close"].includes(action)) invalid();
    const result = await sql(
      db,
      `UPDATE circles SET status=?,closed_at=?,purge_at=?,reminders_enabled=0,updated_at=?,version=version+1 WHERE id=? AND status IN ('ACTIVE','TARGET_REACHED','FULFILMENT') AND deletion_at IS NULL AND closed_at IS NULL`,
      action === "cancel" ? "CANCELLED" : "COMPLETED",
      now,
      sixMonths(now),
      now,
      id,
    ).run();
    if (!result.meta.changes) conflict();
    return c.json({ ok: true, purgeAt: sixMonths(now) });
  });
  app.post(path + "/support/complete", async (c) => {
    const row = await member(c);
    if (row.type !== "SUPPORT" || row.creator_id !== actor(c)) denied();
    const now = Date.now();
    if (
      !(
        await sql(
          c.env.DB,
          "UPDATE circles SET status='COMPLETED',closed_at=?,purge_at=?,reminders_enabled=0,updated_at=?,version=version+1 WHERE id=? AND status IN ('ACTIVE','TARGET_REACHED') AND deletion_at IS NULL",
          now,
          sixMonths(now),
          now,
          row.id,
        ).run()
      ).meta.changes
    )
      conflict();
    return c.json({ ok: true });
  });
}

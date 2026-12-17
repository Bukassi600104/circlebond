import {
  assertAdminPurpose,
  assertSuspensionReason,
  assertOperationalReport,
  csvCell,
} from "../../server/owner/rules.ts";
import {
  actor,
  all,
  body,
  conflict,
  denied,
  field,
  invalid,
  missing,
  one,
  quota,
  sql,
  uid,
  type Api,
  type Ctx,
} from "./shared";
export async function admin(c: Ctx) {
  const id = actor(c);
  if (
    !(await one(
      c.env.DB,
      "SELECT 1 FROM users WHERE id=? AND is_admin=1 AND status='active'",
      id,
    ))
  )
    denied();
  await quota(c.env.DB, "admin:" + id, 60, 60000);
  return id;
}
function audit(c: Ctx, action: string, target: string) {
  return sql(
    c.env.DB,
    "INSERT INTO admin_events(id,admin_id,action,subject_id,created_at) VALUES(?,?,?,?,?)",
    uid(),
    actor(c),
    action,
    target,
    Date.now(),
  );
}
export function csv(rows: Record<string, unknown>[], columns: string[]) {
  return [
    columns.join(","),
    ...rows.map((r) => columns.map((k) => csvCell(r[k])).join(",")),
  ].join("\r\n");
}
const exportsForUser = {
  profile:
    "SELECT id,display_name,email,phone,photo_id,country,currency,terms_at,privacy_at,marketing,created_at FROM users WHERE id=?",
  memberships:
    "SELECT m.circle_id,c.name,m.role,m.share,m.joined_at,m.status FROM memberships m JOIN circles c ON c.id=m.circle_id WHERE m.user_id=?",
  receipts:
    "SELECT circle_id,id,upload_id,amount,status,reason,created_at,reviewed_at FROM receipts WHERE user_id=?",
  orders:
    "SELECT o.id,o.circle_id,o.price,o.yards,o.status,o.created_at,d.name,d.address,d.phone,d.email FROM orders o LEFT JOIN order_contacts d ON d.order_id=o.id WHERE o.user_id=?",
  notices:
    "SELECT kind,body,created_at,read_at FROM notifications WHERE user_id=?",
  comments: "SELECT circle_id,body,created_at FROM comments WHERE user_id=?",
  preferences: "SELECT * FROM preferences WHERE user_id=?",
  consents: "SELECT * FROM consent_events WHERE user_id=?",
  requests:
    "SELECT purpose,status,created_at FROM privacy_requests WHERE user_id=?",
  fees: "SELECT circle_id,purpose,amount_naira,status,created_at,settled_at FROM fee_attempts WHERE creator_id=?",
};
export function registerAccounts(app: Api) {
  app.get("/account/export", async (c) => {
    const id = actor(c);
    await quota(c.env.DB, "export:" + id, 5, 3600000);
    const results = await c.env.DB.batch(
      Object.values(exportsForUser).map((q) => sql(c.env.DB, q, id)),
    );
    c.header(
      "Content-Disposition",
      'attachment; filename="bondcircle-records.json"',
    );
    return c.json(
      Object.fromEntries(
        Object.keys(exportsForUser).map((k, i) => [k, results[i].results]),
      ),
    );
  });
  const privacy = "/account/privacy-requests";
  app.get(privacy, async (c) =>
    c.json({
      requests: await all(
        c.env.DB,
        "SELECT id,purpose kind,status,created_at createdAt,updated_at updatedAt FROM privacy_requests WHERE user_id=? ORDER BY created_at DESC",
        actor(c),
      ),
    }),
  );
  app.post(privacy, async (c) => {
    const user = actor(c),
      { kind } = await body(c),
      now = Date.now();
    if (kind !== "export" && kind !== "deletion") invalid();
    await quota(c.env.DB, "privacy:" + user, 10, 3600000);
    const request = await one(
      c.env.DB,
      `INSERT INTO privacy_requests(id,user_id,email,purpose,created_at,updated_at)
 SELECT ?1,id,email,?2,?3,?3 FROM users WHERE id=?4 AND NOT EXISTS(SELECT 1 FROM privacy_requests WHERE user_id=?4 AND purpose=?2 AND status IN ('open','processing'))
 RETURNING id,purpose kind,status`,
      uid(),
      kind,
      now,
      user,
    );
    if (!request) conflict();
    return c.json({ request }, 201);
  });
  app.get("/owner/privacy-requests", async (c) => {
    await admin(c);
    await audit(c, "privacy_list", "queue").run();
    return c.json({
      requests: await all(
        c.env.DB,
        "SELECT id,user_id,email,purpose,status,created_at FROM privacy_requests WHERE status IN ('open','processing') ORDER BY created_at LIMIT 100",
      ),
    });
  });
  app.post("/owner/privacy-requests", async (c) => {
    await admin(c);
    const id = field((await body(c)).id);
    const [r] = await c.env.DB.batch([
      sql(
        c.env.DB,
        "UPDATE privacy_requests SET status='processing',updated_at=? WHERE id=? AND status='open'",
        Date.now(),
        id,
      ),
      audit(c, "privacy_processing", id),
    ]);
    if (!r.meta.changes) conflict();
    return c.json({ status: "processing" });
  });
  app.get("/owner/reports", async (c) => {
    await admin(c);
    await audit(c, "reports_list", "queue").run();
    return c.json({
      reports: await all(
        c.env.DB,
        `SELECT r.id,r.circle_id,r.message_id,r.source,r.reason,r.status,r.created_at,m.body,m.user_id FROM message_reports r LEFT JOIN comments m ON r.source='comment' AND r.message_id=m.id AND r.circle_id=m.circle_id WHERE r.status IN ('open','reviewing') ORDER BY r.created_at LIMIT 100`,
      ),
    });
  });
  async function authorized(c: Ctx) {
    await admin(c);
    const input = await body(c);
    try {
      assertAdminPurpose(input.purpose);
    } catch {
      invalid();
    }
    return input;
  }
  app.post("/owner/user-search", async (c) => {
    const input = await authorized(c),
      id = field(input.identifier, 254);
    const user = await one(
      c.env.DB,
      "SELECT id,display_name,email,status FROM users WHERE id=?1 OR email=?1 OR phone=?1 LIMIT 1",
      id,
    );
    await audit(c, "search:" + input.purpose, String(user?.id ?? "none")).run();
    if (!user) missing();
    return c.json({ user });
  });
  app.post("/owner/export", async (c) => {
    const input = await authorized(c);
    const report = input.report;
    try {
      assertOperationalReport(report);
    } catch {
      invalid();
    }
    const q = {
      platform_summary:
        "SELECT status label,count(*) total FROM circles GROUP BY status",
      abuse_operations:
        "SELECT status label,count(*) total FROM message_reports GROUP BY status",
      retention_operations:
        "SELECT status label,count(*) total FROM circles WHERE purge_at IS NOT NULL GROUP BY status",
    }[report];
    await audit(c, "export:" + input.purpose, report).run();
    return new Response(csv(await all(c.env.DB, q), ["label", "total"]), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="bondcircle-' + report + '.csv"',
      },
    });
  });
  app.post("/owner/actions", async (c) => {
    const input = await authorized(c),
      action = field(input.action),
      db = c.env.DB;
    const id = field(
      action === "suspend_user"
        ? input.userId
        : action === "revoke_invite"
          ? input.invitationId
          : input.reportId,
    );
    const statements: D1PreparedStatement[] = [];
    switch (action) {
      case "suspend_user":
        try {
          assertSuspensionReason(input.reason);
        } catch {
          invalid();
        }
        statements.push(
          sql(
            db,
            "UPDATE users SET status='suspended' WHERE id=? AND status='active' AND is_admin=0",
            id,
          ),
          sql(
            db,
            "DELETE FROM session WHERE userId IN (SELECT id FROM users WHERE id=? AND status='suspended' AND is_admin=0)",
            id,
          ),
        );
        break;
      case "revoke_invite":
        statements.push(
          sql(
            db,
            "UPDATE invitations SET status='revoked' WHERE id=? AND status IN ('open','pending')",
            id,
          ),
        );
        break;
      case "hide_reported_comment":
        statements.push(
          sql(
            db,
            "UPDATE comments SET hidden=1 WHERE EXISTS(SELECT 1 FROM message_reports WHERE id=? AND source='comment' AND circle_id=comments.circle_id AND message_id=comments.id AND status IN ('open','reviewing'))",
            id,
          ),
          sql(
            db,
            "UPDATE message_reports SET status='removed' WHERE id=? AND source='comment' AND status IN ('open','reviewing')",
            id,
          ),
        );
        break;
      case "review_report":
      case "dismiss_report":
        statements.push(
          sql(
            db,
            "UPDATE message_reports SET status=? WHERE id=? AND status IN ('open','reviewing')",
            action === "review_report" ? "reviewing" : "dismissed",
            id,
          ),
        );
        break;
      default:
        invalid();
    }
    const [r] = await db.batch([
      ...statements,
      audit(
        c,
        action +
          ":" +
          input.purpose +
          (action === "suspend_user" ? ":" + input.reason : ""),
        id,
      ),
    ]);
    if (!r.meta.changes) conflict();
    return c.json({ ok: true });
  });
}

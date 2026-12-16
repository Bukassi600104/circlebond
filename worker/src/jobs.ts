import { lifetimeJobs } from "./lifetime";
import { sendEmail } from "./auth";
import { cleanUploads } from "./uploads";
import { all, one, sql, type Bindings } from "./shared";
const day = 86400000;
type Delivery = {
  kind: string;
  body: string;
  notification_id: string;
  channel: "email" | "push";
  attempts: number;
  user_id: string;
  email: string;
  remaining: number;
  circle_id: string;
  deadline: number;
};
const outstanding = `m.share-coalesce((SELECT SUM(amount) FROM receipts r WHERE r.circle_id=c.id AND r.user_id=m.user_id AND r.status='confirmed'),0)`;
const eligible = `c.status='ACTIVE' AND c.deletion_at IS NULL AND c.reminders_enabled=1 AND m.status='joined' AND m.muted=0 AND u.status='active' AND c.deadline>?1 AND NOT EXISTS(SELECT 1 FROM preferences p WHERE p.user_id=m.user_id AND p.contribution_reminders=0)`;
function reminder(amount: number) {
  return (
    "You have ₦" +
    amount.toLocaleString("en-NG") +
    " left to pay. Please transfer it to your circle collector."
  );
}
async function push(env: Bindings, row: Delivery, text: string) {
  const devices = await all<{ token: string }>(
    env.DB,
    "SELECT token FROM devices WHERE user_id=? AND provider='expo' ORDER BY updated_at DESC LIMIT 100",
    row.user_id,
  );
  if (!devices.length) return false;
  const mock = env.ENVIRONMENT === "local" ? env.PUSH_TEST : undefined;
  if (!mock && !env.EXPO_ACCESS_TOKEN) throw Error("Push unavailable");
  const req = new Request("https://exp.host/--/api/v2/push/send", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(mock ? {} : { Authorization: "Bearer " + env.EXPO_ACCESS_TOKEN }),
    },
    body: JSON.stringify(
      devices.map(({ token }) => ({
        to: token,
        title: "BondCircle",
        body: text,
        data: { circleId: row.circle_id, notificationId: row.notification_id },
      })),
    ),
  });
  const res = await (mock ? mock.fetch(req) : fetch(req));
  if (!res.ok) throw Error("Push delivery failed");
  const tickets = await res.json<{ data?: { status: string }[] }>();
  if (
    tickets.data?.length !== devices.length ||
    tickets.data.some((t) => t.status !== "ok")
  )
    throw Error("Push not accepted");
  return true;
}
export async function runScheduled(env: Bindings, now: number) {
  const db = env.DB;
  const start = Math.floor((now + 3600000) / day) * day - 3600000;
  await lifetimeJobs(env, now);
  // Start at 08:00 in Lagos. Subsequent ticks catch missed runs, including retries.
  if (now >= start + 8 * 3600000) {
    await sql(
      db,
      `INSERT INTO notifications(id,user_id,circle_id,kind,body,event_key,created_at)
 SELECT lower(hex(randomblob(16))),m.user_id,c.id,'reminder',
 'You have ₦'||printf('%,d',${outstanding})||' left to pay. Please transfer it to your circle collector.',
 'reminder:'||c.id||':'||c.deadline||':'||?2,?1
 FROM circles c JOIN memberships m ON m.circle_id=c.id JOIN users u ON u.id=m.user_id
 WHERE ${eligible} AND CAST((c.deadline-?2)/86400000 AS INTEGER) IN(c.reminder_first,c.reminder_last)
 AND (${outstanding})>0 ON CONFLICT(user_id,event_key) DO NOTHING`,
      now,
      start,
    ).run();
  }
  await deliverNotices(env, now);
  await db.batch(
    [
      "request_limits",
      "otp_challenges",
      "auth_exchanges",
      "google_nonces",
      "auth_budgets",
    ].map((table) =>
      sql(db, "DELETE FROM " + table + " WHERE expires_at<=?", now),
    ),
  );
  await cleanUploads(env, now);
}

export async function deliverNotices(
  env: Bindings,
  now: number,
  circleId: string | null = null,
) {
  const db = env.DB;
  const start = Math.floor((now + 3600000) / day) * day - 3600000;
  // Claim each channel before sending. Recheck the balance and deadline on retries.
  const pending = await all<Delivery>(
    db,
    `SELECT o.notification_id,o.channel,o.attempts,n.user_id,n.circle_id,u.email,c.deadline,n.kind,n.body,
 CASE WHEN ${eligible} AND (n.kind='manual_reminder' OR n.event_key='reminder:'||c.id||':'||c.deadline||':'||?2) THEN ${outstanding} ELSE 0 END AS remaining
 FROM outbox o JOIN notifications n ON n.id=o.notification_id JOIN users u ON u.id=n.user_id
 JOIN circles c ON c.id=n.circle_id LEFT JOIN memberships m ON m.circle_id=c.id AND m.user_id=u.id
 WHERE o.sent_at IS NULL AND o.skipped_at IS NULL AND o.next_at<=?1 AND o.attempts<5 AND u.status='active' AND (?3 IS NULL OR n.circle_id=?3) AND m.status='joined' AND n.kind IN ('reminder','receipt_uploaded','receipt_reviewed','target_reached','announcement','manual_reminder','deadline','retention','deletion') ORDER BY o.next_at,o.notification_id LIMIT 6`,
    now,
    start,
    circleId,
  );
  for (const row of pending) {
    const ids = [row.notification_id, row.channel];
    if (
      ["reminder", "manual_reminder"].includes(row.kind) &&
      row.remaining <= 0
    ) {
      await sql(
        db,
        "DELETE FROM outbox WHERE notification_id=? AND channel=? AND sent_at IS NULL",
        ...ids,
      ).run();
      continue;
    }
    const claim = await one(
      db,
      `UPDATE outbox SET attempts=attempts+1,next_at=? WHERE notification_id=? AND channel=? AND sent_at IS NULL AND attempts=? AND next_at<=? RETURNING attempts`,
      now + 900000,
      ...ids,
      row.attempts,
      now,
    );
    if (!claim) continue;
    const text = ["reminder", "manual_reminder"].includes(row.kind)
      ? reminder(row.remaining)
      : row.body;
    try {
      if (row.channel === "email")
        await sendEmail(
          env,
          row.email,
          row.kind === "retention"
            ? "Download your BondCircle records"
            : "Your BondCircle reminder",
          text,
          row.notification_id,
        );
      else if (!(await push(env, row, text))) {
        await sql(
          db,
          "UPDATE outbox SET skipped_at=? WHERE notification_id=? AND channel=? AND sent_at IS NULL",
          now,
          ...ids,
        ).run();
        continue;
      }
    } catch {
      console.warn("Notification delivery pending", row.channel);
      continue;
    }
    await sql(
      db,
      "UPDATE outbox SET sent_at=? WHERE notification_id=? AND channel=?",
      now,
      ...ids,
    ).run();
  }
}

export function queueManual(
  db: D1Database,
  circle: string,
  ids: string[],
  now: number,
) {
  const start = Math.floor((now + 3600000) / day) * day - 3600000;
  return sql(
    db,
    `INSERT INTO notifications(id,user_id,circle_id,kind,body,event_key,created_at)
 SELECT lower(hex(randomblob(16))),m.user_id,c.id,'manual_reminder',
 'You have ₦'||printf('%,d',${outstanding})||' left to pay. Please transfer it to your circle collector.',
 'manual:'||c.id||':'||?2,?1
 FROM circles c JOIN memberships m ON m.circle_id=c.id JOIN users u ON u.id=m.user_id
 WHERE ${eligible} AND c.id=?3 AND m.user_id IN (SELECT value FROM json_each(?4))
 AND (${outstanding})>0 ON CONFLICT(user_id,event_key) DO NOTHING RETURNING id`,
    now,
    start,
    circle,
    JSON.stringify(ids),
  ).all();
}

import {
  actor,
  all,
  body,
  conflict,
  denied,
  field,
  flag,
  invalid,
  missing,
  one,
  quota,
  sql,
  uid,
  type Api,
  type Ctx,
} from "./shared";
import { member, notify } from "./ledger";
const path = "/circles/:id",
  posts = path + "/announcements",
  comments = path + "/comments";
async function writable(c: Ctx, owner = true) {
  const circle = await member(c);
  if (owner && circle.creator_id !== actor(c)) denied();
  if (!["ACTIVE", "TARGET_REACHED", "FULFILMENT"].includes(circle.status))
    conflict();
  return circle;
}
export function registerDiscussion(app: Api) {
  app.get(posts, async (c) => {
    const circle = await member(c);
    return c.json({
      announcements: await all(
        c.env.DB,
        "SELECT id,title,body,pinned,important,comments_enabled commentsEnabled,created_at createdAt FROM announcements WHERE circle_id=? ORDER BY pinned DESC,created_at DESC,id",
        circle.id,
      ),
    });
  });
  async function publish(c: Ctx) {
    const circle = await writable(c),
      input = await body(c),
      id = uid(),
      support = c.req.path.endsWith("/support/updates");
    if (support && circle.type !== "SUPPORT") invalid();
    await quota(c.env.DB, "announcement:" + circle.id, 10, 60000);
    await sql(
      c.env.DB,
      "INSERT INTO announcements(id,circle_id,title,body,pinned,important,comments_enabled,created_at) VALUES(?,?,?,?,?,?,?,?)",
      id,
      circle.id,
      support ? "Support update" : field(input.title, 120),
      field(input.body, 4000),
      flag(input.pinned),
      flag(input.important),
      flag(input.commentsEnabled, 1),
      Date.now(),
    ).run();
    notify(c);
    return c.json({ ok: true, id }, 201);
  }
  app.post(posts, publish);
  app.post(path + "/support/updates", publish);
  app.patch(posts + "/:post", async (c) => {
    const circle = await writable(c),
      input = await body(c);
    const change = (v: unknown) => (v === undefined ? null : flag(v));
    const result = await sql(
      c.env.DB,
      `UPDATE announcements SET title=coalesce(?,title),body=coalesce(?,body),pinned=coalesce(?,pinned),important=coalesce(?,important),comments_enabled=coalesce(?,comments_enabled) WHERE circle_id=? AND id=?`,
      input.title === undefined ? null : field(input.title, 120),
      input.body === undefined ? null : field(input.body, 4000),
      change(input.pinned),
      change(input.important),
      change(input.commentsEnabled),
      circle.id,
      c.req.param("post"),
    ).run();
    if (!result.meta.changes) missing();
    return c.json({ ok: true });
  });
  app.delete(posts + "/:post", async (c) => {
    const circle = await writable(c);
    if (
      !(
        await sql(
          c.env.DB,
          "DELETE FROM announcements WHERE circle_id=? AND id=?",
          circle.id,
          c.req.param("post"),
        ).run()
      ).meta.changes
    )
      missing();
    return c.json({ ok: true });
  });
  app.patch(comments + "/settings", async (c) => {
    const circle = await writable(c),
      input = await body(c);
    if (typeof input.commentsEnabled !== "boolean") invalid();
    await sql(
      c.env.DB,
      "UPDATE circles SET comments_enabled=? WHERE id=?",
      flag(input.commentsEnabled),
      circle.id,
    ).run();
    return c.json({ ok: true });
  });
  app.get(comments, async (c) => {
    const circle = await member(c);
    return c.json({
      comments: await all(
        c.env.DB,
        "SELECT id,user_id userId,body,announcement_id announcementId,parent_id parentCommentId,created_at createdAt FROM comments WHERE circle_id=? AND hidden=0 ORDER BY created_at,id",
        circle.id,
      ),
    });
  });
  app.post(comments, async (c) => {
    const circle = await writable(c, false),
      input = await body(c),
      id = uid();
    await quota(c.env.DB, "comments:" + actor(c), 20, 60000);
    const result = await sql(
      c.env.DB,
      `INSERT INTO comments(id,circle_id,user_id,body,announcement_id,parent_id,created_at)
 SELECT ?1,?2,?3,?4,?5,?6,?7 WHERE EXISTS(SELECT 1 FROM circles WHERE id=?2 AND comments_enabled=1 AND deletion_at IS NULL)
 AND (?5 IS NULL OR EXISTS(SELECT 1 FROM announcements WHERE circle_id=?2 AND id=?5 AND comments_enabled=1))
 AND (?6 IS NULL OR EXISTS(SELECT 1 FROM comments WHERE circle_id=?2 AND id=?6 AND hidden=0 AND announcement_id IS ?5))`,
      id,
      circle.id,
      actor(c),
      field(input.body, 2000),
      input.announcementId == null ? null : field(input.announcementId),
      input.parentCommentId == null ? null : field(input.parentCommentId),
      Date.now(),
    ).run();
    if (!result.meta.changes) conflict();
    return c.json({ ok: true, id }, 201);
  });
  app.delete(comments + "/:comment", async (c) => {
    const circle = await member(c);
    if (
      !(
        await sql(
          c.env.DB,
          "UPDATE comments SET hidden=1,body='' WHERE circle_id=? AND id=? AND user_id=? AND hidden=0",
          circle.id,
          c.req.param("comment"),
          actor(c),
        ).run()
      ).meta.changes
    )
      missing();
    return c.json({ ok: true });
  });
  app.post(comments + "/:comment/moderate", async (c) => {
    const circle = await writable(c);
    if (
      !(
        await sql(
          c.env.DB,
          "UPDATE comments SET hidden=1,moderation_reason=? WHERE circle_id=? AND id=?",
          field((await body(c)).reason, 500),
          circle.id,
          c.req.param("comment"),
        ).run()
      ).meta.changes
    )
      missing();
    return c.json({ ok: true });
  });
  app.post(comments + "/:comment/report", async (c) => {
    const circle = await member(c),
      id = c.req.param("comment");
    if (
      !(await one(
        c.env.DB,
        "SELECT 1 FROM comments WHERE id=? AND circle_id=? AND hidden=0",
        id,
        circle.id,
      ))
    )
      missing();
    await sql(
      c.env.DB,
      "INSERT INTO message_reports(id,circle_id,reporter,source,message_id,reason,created_at) VALUES(?,?,?,'comment',?,?,?) ON CONFLICT DO NOTHING",
      uid(),
      circle.id,
      actor(c),
      id,
      field((await body(c)).reason, 500),
      Date.now(),
    ).run();
    return c.json({ ok: true });
  });
}

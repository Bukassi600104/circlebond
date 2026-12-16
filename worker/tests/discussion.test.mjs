import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.mjs";
test("Announcements reach opted-out members, replies stay in their circle and moderation hides reports", async (t) => {
  const f = await fixture();
  t.after(f.close);
  const a = await f.creator(),
    b = await f.creator(),
    id = await f.draft(a, { status: "ACTIVE" }),
    other = await f.draft(b, { status: "ACTIVE" });
  await f.db
    .prepare(
      "INSERT INTO memberships(circle_id,user_id,joined_at) VALUES(?,?,?)",
    )
    .bind(id, b.id, Date.now())
    .run();
  const call = (user, path, body, method, circle = id) =>
    f.request("/circles/" + circle + path, {
      token: user.token,
      body,
      ...(method ? { method } : {}),
    });
  const p = "/announcements",
    q = "/comments",
    post = { title: "News", body: "Hello", important: true };
  assert.equal((await call(b, p, post)).status, 403);
  const r = await call(a, p, post);
  assert.equal(r.status, 201);
  const { id: announcementId } = await r.json();
  assert.equal(
    (
      await f.db
        .prepare(
          "SELECT count(*) n FROM notifications WHERE kind='announcement'",
        )
        .first()
    ).n,
    2,
  );
  const msg = { announcementId, body: "Thanks" };
  assert.equal((await call(b, q, msg, "POST", other)).status, 409);
  const comment = await call(b, q, msg);
  assert.equal(comment.status, 201);
  const { id: parentCommentId } = await comment.json();
  assert.equal((await call(a, q, { ...msg, parentCommentId })).status, 201);
  const route = q + "/" + parentCommentId,
    reason = { reason: "Spam" };
  for (let i = 0; i < 2; i++)
    assert.equal((await call(a, route + "/report", reason)).status, 200);
  assert.equal(
    (await f.db.prepare("SELECT count(*) n FROM message_reports").first()).n,
    1,
  );
  assert.equal((await call(b, route + "/moderate", reason)).status, 403);
  assert.equal((await call(a, route + "/moderate", reason)).status, 200);
  assert.equal((await (await call(b, q)).json()).comments.length, 1);
  assert.equal(
    (
      await call(
        a,
        p + "/" + announcementId,
        { commentsEnabled: false },
        "PATCH",
      )
    ).status,
    200,
  );
  assert.equal((await call(b, q, msg)).status, 409);
  assert.equal(
    (await call(a, q + "/settings", { commentsEnabled: false }, "PATCH"))
      .status,
    200,
  );
  assert.equal((await call(b, q, { body: "Test" })).status, 409);
  assert.equal(
    (await call(a, p + "/" + announcementId, undefined, "DELETE")).status,
    200,
  );
  assert.equal((await (await call(b, p)).json()).announcements.length, 0);
});

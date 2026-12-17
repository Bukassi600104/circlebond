import { parsePhoneNumberFromString } from "libphonenumber-js";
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
  sql,
  uid,
  type Api,
  type Ctx,
} from "./shared";
import { member } from "./ledger";
import { csv } from "./accounts";
const path = "/circles/:id",
  aso = path + "/aso-ebi";
async function ceremony(c: Ctx, owner = false) {
  const row = await member(c);
  if (row.type !== "ASO_EBI") missing();
  if (owner && row.creator_id !== actor(c)) denied();
  return row.id;
}
export function registerOrders(app: Api) {
  app.post(path + "/support/pledge", async (c) => {
    const circle = await member(c);
    if (circle.type !== "SUPPORT") missing();
    const amount = money((await body(c)).amount, 1);
    const r = await sql(
      c.env.DB,
      `UPDATE memberships SET share=?1 WHERE circle_id=?2 AND user_id=?3 AND status='joined'
 AND EXISTS(SELECT 1 FROM circles WHERE id=?2 AND status='ACTIVE' AND deadline>?4 AND deletion_at IS NULL)
 AND ?1>=(SELECT coalesce(sum(amount),0) FROM receipts WHERE circle_id=?2 AND user_id=?3 AND status='confirmed')`,
      amount,
      circle.id,
      actor(c),
      Date.now(),
    ).run();
    if (!r.meta.changes) conflict();
    return c.json({ ok: true });
  });
  app.post(aso + "/categories", async (c) => {
    const circle = await ceremony(c, true),
      input = await body(c),
      id = uid();
    const result = await sql(
      c.env.DB,
      `INSERT INTO categories(id,circle_id,name,price,gift) SELECT ?,id,?,?,? FROM circles WHERE id=? AND status='DRAFT' AND deletion_at IS NULL ON CONFLICT DO NOTHING`,
      id,
      field(input.name, 90),
      money(input.price),
      input.gift ? field(input.gift) : null,
      circle,
    ).run();
    if (!result.meta.changes) conflict();
    return c.json({ id }, 201);
  });
  app.post(aso + "/fabrics", async (c) => {
    const circle = await ceremony(c, true),
      input = await body(c),
      id = uid();
    if (
      !Array.isArray(input.options) ||
      !input.options.length ||
      input.options.length > 30
    )
      invalid();
    const prices = new Map<number, number>();
    for (const option of input.options) {
      if (!option || typeof option !== "object") invalid();
      const yards = money(option.yards, 1, 1000);
      if (prices.has(yards)) invalid();
      prices.set(yards, money(option.price, 1));
    }
    const db = c.env.DB;
    const [r] = await db.batch<{ price: number }>([
      sql(
        db,
        `INSERT INTO fabrics(id,circle_id,category_id,photo_id,name)
 SELECT ?1,c.id,k.id,a.id,?2 FROM circles c JOIN categories k ON k.circle_id=c.id AND k.id=?3 JOIN uploads a ON a.circle_id=c.id AND a.user_id=c.creator_id AND a.purpose='fabric' AND a.status='ready' AND a.id=?4 WHERE c.id=?5 AND c.status='DRAFT' AND c.deletion_at IS NULL`,
        id,
        field(input.name),
        field(input.categoryId),
        field(input.photoId),
        circle,
      ),
      ...[...prices].map(([yards, price]) =>
        sql(
          db,
          "INSERT INTO yard_prices SELECT id,?,? FROM fabrics WHERE id=?",
          yards,
          price,
          id,
        ),
      ),
    ]);
    if (!r.meta.changes) conflict();
    return c.json({ id }, 201);
  });
  app.get(aso + "/categories", async (c) => {
    const id = await ceremony(c);
    return c.json({
      options: await all(
        c.env.DB,
        `SELECT k.id categoryId,k.name,k.price,k.gift,k.gift_upload_id giftPhotoId,f.id fabricId,f.name fabricName,f.photo_id photoId,y.yards,y.price yardPrice FROM categories k JOIN circles c ON c.id=k.circle_id JOIN memberships m ON m.circle_id=k.circle_id AND m.user_id=? LEFT JOIN fabrics f ON f.category_id=k.id LEFT JOIN yard_prices y ON y.fabric_id=f.id WHERE c.id=? AND (c.creator_id=m.user_id OR m.category_id IS NULL OR k.id=m.category_id) ORDER BY k.name,f.name,y.yards`,
        actor(c),
        id,
      ),
    });
  });
  app.post(aso + "/tier", async (c) => {
    const circle = await ceremony(c),
      input = await body(c);
    const r = await sql(
      c.env.DB,
      `UPDATE memberships SET category_id=?1,interested=1 WHERE circle_id=?2 AND user_id=?3 AND (category_id IS NULL OR category_id=?1) AND EXISTS(SELECT 1 FROM categories k JOIN circles c ON c.id=k.circle_id WHERE k.id=?1 AND c.id=?2 AND c.status='ACTIVE' AND c.deadline>?4 AND c.deletion_at IS NULL)`,
      field(input.tierId),
      circle,
      actor(c),
      Date.now(),
    ).run();
    if (!r.meta.changes) conflict();
    return c.json({ ok: true });
  });
  app.post(aso + "/orders", async (c) => {
    const circle = await ceremony(c),
      input = await body(c),
      db = c.env.DB,
      id = uid(),
      user = actor(c);
    const phone = field(input.phone, 16),
      parsed = parsePhoneNumberFromString(phone, { extract: false }),
      email = field(input.email, 254).toLowerCase();
    if (
      !parsed?.isValid() ||
      parsed.number !== phone ||
      !/^\S+@[^@\s]+\.[^@\s]+$/.test(email)
    )
      invalid();
    const [r] = await db.batch<{ price: number }>([
      sql(
        db,
        `INSERT INTO orders(id,circle_id,user_id,category_id,fabric_id,yards,price,created_at)
 SELECT ?1,c.id,m.user_id,m.category_id,f.id,y.yards,y.price,?2 FROM circles c JOIN memberships m ON m.circle_id=c.id AND m.status='joined' AND m.user_id=?3
 JOIN fabrics f ON f.circle_id=c.id AND f.category_id=m.category_id AND f.id=?4 JOIN yard_prices y ON y.fabric_id=f.id AND y.yards=?5
 WHERE c.id=?6 AND c.status='ACTIVE' AND c.deadline>?2 AND c.deletion_at IS NULL AND (c.fee_tier='large' OR (c.fee_tier='typical' AND (SELECT count(*) FROM orders WHERE circle_id=c.id AND status<>'cancelled')<25))
 ON CONFLICT DO NOTHING RETURNING price`,
        id,
        Date.now(),
        user,
        field(input.fabricId),
        money(input.yards, 1, 1000),
        circle,
      ),
      sql(
        db,
        "INSERT INTO order_contacts SELECT id,?,?,?,? FROM orders WHERE id=?",
        field(input.name, 120),
        field(input.address, 500),
        phone,
        email,
        id,
      ),
    ]);
    if (!r.results.length)
      conflict("Check the order deadline, fabric and ceremony limit.");
    return c.json({ id, ...r.results[0] }, 201);
  });
  app.post(aso + "/fulfilment", async (c) => {
    const circle = await ceremony(c, true),
      input = await body(c),
      status = field(input.status);
    if (!["dispatched", "delivered"].includes(status)) invalid();
    const r = await sql(
      c.env.DB,
      `UPDATE orders SET status=? WHERE circle_id=? AND user_id=? AND status=? AND price<=(SELECT coalesce(sum(amount),0) FROM receipts WHERE circle_id=orders.circle_id AND user_id=orders.user_id AND status='confirmed')`,
      status,
      circle,
      field(input.memberId),
      status === "dispatched" ? "placed" : "dispatched",
    ).run();
    if (!r.meta.changes) conflict();
    return c.json({ ok: true });
  });
  app.get(aso + "/orders", async (c) => {
    const circle = await ceremony(c, true);
    const orders = await all(
      c.env.DB,
      `SELECT o.id,o.user_id userId,d.name,d.address,d.phone,d.email,k.name category,k.gift,f.name fabric,o.yards,o.price,o.status FROM orders o LEFT JOIN order_contacts d ON d.order_id=o.id JOIN categories k ON k.id=o.category_id LEFT JOIN fabrics f ON f.id=o.fabric_id WHERE o.circle_id=? ORDER BY o.created_at,o.id`,
      circle,
    );
    if (c.req.query("format") === "csv")
      return new Response(
        csv(orders, [
          "id",
          "userId",
          "name",
          "address",
          "phone",
          "email",
          "category",
          "gift",
          "fabric",
          "yards",
          "price",
          "status",
        ]),
        {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="orders.csv"',
          },
        },
      );
    return c.json({ orders });
  });
}

import { requirePublishable } from "./circles";
import { matchesPayment, monnify, type Payment } from "./monnify";
import {
  actor,
  body,
  fail,
  one,
  quota,
  sql,
  type Api,
  type Ctx,
} from "./shared";

const DAY = 86_400_000;
const MONTH = 30 * DAY;
const CHECKOUT_LIFETIME = 40 * 60_000;
const pricing = {
  GIFT: { "10": 1500, "30": 3500, "100": 7500 },
  SUPPORT: { "10": 1000, "30": 2500, "100": 5000 },
  ASO_EBI: { typical: 10000, large: 25000 },
};
const typicalLimit = 25;
const upgradeNaira = pricing.ASO_EBI.large - pricing.ASO_EBI.typical;
type Purpose = "publish" | "extension" | "upgrade";
type Tier = keyof typeof pricing.GIFT | keyof typeof pricing.ASO_EBI;
type Circle = {
  id: string;
  creator_id: string;
  email: string;
  display_name: string;
  type: keyof typeof pricing;
  status: string;
  member_limit: number;
  member_count: number;
  fee_tier: Tier | null;
  fee_naira: number | null;
  orders: number;
  deadline: number;
  version: number;
};
type Attempt = Payment & {
  mode: string;
  circle_id: string;
  creator_id: string;
  version: number;
  purpose: Purpose;
  base_naira: number;
  tier: Tier;
  months: number;
  deadline: number;
  status: string;
  checkout_url: string | null;
  created_at: number;
};

function rate(type: Circle["type"], tier: Tier) {
  const amount = (pricing[type] as Partial<Record<Tier, number>>)[tier];
  if (typeof amount !== "number")
    fail(409, "INVALID_TIER", "Please check the size of your circle.");
  return amount;
}

function publishTier(circle: Circle): Tier {
  const size = Math.max(
    circle.member_limit,
    circle.type === "ASO_EBI" ? circle.orders : circle.member_count,
  );
  if (!Number.isSafeInteger(size) || size < 1)
    fail(400, "MISSING_SIZE", "Choose a size for your circle.");
  if (circle.type === "ASO_EBI")
    return size > typicalLimit ? "large" : "typical";
  if (size > 100)
    fail(
      400,
      "CIRCLE_TOO_LARGE",
      "Gift and Support circles can have up to 100 members.",
    );
  return size <= 10 ? "10" : size <= 30 ? "30" : "100";
}

function quote(
  circle: Circle,
  purpose: unknown,
  input: Record<string, unknown>,
) {
  if (input.version !== undefined && input.version !== circle.version) {
    fail(
      409,
      "STALE_CIRCLE",
      "This circle has changed. Please check the fee again.",
    );
  }
  let tier: Tier;
  let extraMonths = 0;
  const now = Date.now();
  if (purpose === "publish") {
    if (
      circle.status !== "DRAFT" ||
      !circle.deadline ||
      circle.deadline <= now
    ) {
      fail(409, "NOT_PUBLISHABLE", "Choose a future deadline for your draft.");
    }
    tier = publishTier(circle);
    extraMonths = Math.ceil((circle.deadline - now) / MONTH) - 1;
  } else if (purpose === "extension") {
    if (
      circle.status !== "ACTIVE" ||
      !circle.fee_tier ||
      circle.deadline > now
    ) {
      fail(
        409,
        "CANNOT_EXTEND",
        "You can extend a published circle after its deadline.",
      );
    }
    if (
      typeof input.months !== "number" ||
      !Number.isSafeInteger(input.months) ||
      input.months < 1 ||
      now + input.months * MONTH > 8.64e15
    ) {
      fail(400, "INVALID_MONTHS", "Choose how many months to add.");
    }
    tier = circle.fee_tier;
    extraMonths = input.months;
  } else if (purpose === "upgrade") {
    if (
      circle.type !== "ASO_EBI" ||
      circle.status !== "ACTIVE" ||
      circle.fee_tier !== "typical" ||
      circle.orders < typicalLimit ||
      circle.deadline <= now
    ) {
      fail(
        409,
        "CANNOT_UPGRADE",
        "You can upgrade a typical ceremony when it reaches 25 orders.",
      );
    }
    tier = "large";
  } else {
    fail(
      400,
      "INVALID_FEE",
      "Choose a publish fee, extension or ceremony upgrade.",
    );
  }
  const baseFeeNaira = rate(circle.type, tier);
  const monthlyFeeNaira = baseFeeNaira / 5;
  const totalNaira =
    purpose === "upgrade"
      ? upgradeNaira
      : (purpose === "publish" ? baseFeeNaira : 0) +
        monthlyFeeNaira * extraMonths;
  return {
    purpose,
    version: circle.version,
    tier,
    currency: "NGN",
    baseFeeNaira,
    extraMonths,
    monthlyFeeNaira,
    totalNaira,
  };
}

async function creatorCircle(c: Ctx): Promise<Circle> {
  const user = actor(c);
  const circle = await one<Circle>(
    c.env.DB,
    `SELECT c.id,c.type,c.status,c.creator_id,c.member_limit,
      c.member_count,c.deadline,c.version,c.fee_tier,c.fee_naira,u.email,u.display_name,
      (SELECT count(*) FROM orders WHERE circle_id=c.id AND status<>'cancelled') AS orders
    FROM circles c JOIN users u ON u.id=c.creator_id WHERE c.id=?`,
    c.req.param("id"),
  );
  if (!circle) fail(404, "NOT_FOUND", "We could not find this circle.");
  if (circle.creator_id !== user)
    fail(403, "CREATOR_ONLY", "Only the creator can pay a circle fee.");
  return circle;
}

async function inputFor(c: Ctx): Promise<Record<string, unknown>> {
  return c.req.raw.body ? body(c) : {};
}

async function checkout(c: Ctx, purpose: Purpose) {
  const circle = await creatorCircle(c);
  const input = await inputFor(c);
  if (purpose === "publish") await requirePublishable(c, circle.id);
  const fee = quote(circle, purpose, input);
  const api = monnify(c.env);
  const db = c.env.DB;
  const now = Date.now();
  await quota(db, "checkout:" + circle.creator_id, 10, 15 * 60_000);
  const reference = "BC-" + crypto.randomUUID();
  // A crashed request can leave a reservation without a URL. No URL has been issued in that case.
  await sql(
    db,
    `UPDATE fee_attempts SET status='failed'
    WHERE circle_id=? AND status='creating' AND created_at<?`,
    circle.id,
    now - 120_000,
  ).run();
  const reserved = await sql(
    db,
    `INSERT OR IGNORE INTO fee_attempts
    (circle_id, creator_id, version, deadline, payment_reference, mode, purpose, tier, base_naira,
     months, amount_naira, status, created_at)
    SELECT id, creator_id, version, deadline, ?, ?, ?, ?, ?, ?, ?, 'creating', ?
    FROM circles WHERE id=? AND creator_id=? AND version=? AND status=? AND deadline=?`,
    reference,
    api.mode,
    purpose,
    fee.tier,
    fee.baseFeeNaira,
    fee.extraMonths,
    fee.totalNaira,
    now,
    circle.id,
    circle.creator_id,
    circle.version,
    circle.status,
    circle.deadline,
  ).run();
  if (!reserved.meta.changes) {
    const existing = await one<Attempt>(
      db,
      `SELECT * FROM fee_attempts
      WHERE circle_id=? AND creator_id=? AND mode=? AND status='pending'`,
      circle.id,
      circle.creator_id,
      api.mode,
    );
    if (
      existing &&
      existing.version === circle.version &&
      existing.purpose === purpose &&
      existing.months === fee.extraMonths &&
      existing.amount_naira === fee.totalNaira &&
      existing.tier === fee.tier &&
      existing.created_at > now - CHECKOUT_LIFETIME
    ) {
      return c.json({
        ...fee,
        paymentReference: existing.payment_reference,
        checkoutUrl: existing.checkout_url,
      });
    }
    fail(409, "CHECK_PAYMENT", "Check your last payment before you try again.");
  }
  try {
    const started = await api.start(reference, fee.totalNaira, purpose, circle);
    const saved = await sql(
      db,
      `UPDATE fee_attempts SET transaction_reference=?,checkout_url=?,status='pending'
      WHERE payment_reference=? AND status='creating' AND EXISTS
      (SELECT 1 FROM circles WHERE id=? AND version=? AND status=?)`,
      started.transactionReference,
      started.checkoutUrl,
      reference,
      circle.id,
      circle.version,
      circle.status,
    ).run();
    if (!saved.meta.changes)
      fail(
        409,
        "STALE_CIRCLE",
        "Your circle has changed. Please check the fee again.",
      );
    return c.json({
      ...fee,
      paymentReference: reference,
      checkoutUrl: started.checkoutUrl,
    });
  } catch (error) {
    await sql(
      db,
      "UPDATE fee_attempts SET status='failed' WHERE payment_reference=? AND status='creating'",
      reference,
    ).run();
    throw error;
  }
}

async function settle(
  db: D1Database,
  attempt: Attempt,
): Promise<"active" | "review"> {
  const now = Date.now();
  // D1 runs every statement in a batch in order within a single transaction.
  // A second callback can only see 'paid' or 'review' after the winner commits.
  const [, , result] = await db.batch([
    sql(
      db,
      `UPDATE fee_attempts SET checkout_url=NULL, status=CASE WHEN EXISTS (
        SELECT 1 FROM circles c JOIN users u ON u.id=c.creator_id
        WHERE c.id=fee_attempts.circle_id AND c.creator_id=fee_attempts.creator_id
          AND c.version=fee_attempts.version AND c.deadline=fee_attempts.deadline
          AND u.status='active' AND u.country='NG'
          AND ((purpose='publish' AND c.status='DRAFT' AND c.deadline>?)
            OR (purpose='extension' AND c.status='ACTIVE' AND c.deadline<=? AND c.fee_tier=fee_attempts.tier)
            OR (purpose='upgrade' AND c.status='ACTIVE' AND c.type='ASO_EBI' AND c.fee_tier='typical'
              AND c.deadline>? AND (SELECT count(*) FROM orders WHERE circle_id=c.id AND status<>'cancelled')>=?))
      ) THEN 'applying' ELSE 'review' END
      WHERE payment_reference=? AND status='pending'`,
      now,
      now,
      now,
      typicalLimit,
      attempt.payment_reference,
    ),
    sql(
      db,
      `UPDATE circles SET status='ACTIVE', fee_tier=?, fee_naira=?, version=version+1, updated_at=?,
        published_at=CASE WHEN ?='publish' THEN ? ELSE published_at END, deadline=?
      WHERE id=? AND EXISTS (SELECT 1 FROM fee_attempts WHERE payment_reference=? AND status='applying')`,
      attempt.tier,
      attempt.base_naira,
      now,
      attempt.purpose,
      now,
      attempt.purpose === "extension"
        ? now + attempt.months * MONTH
        : attempt.deadline,
      attempt.circle_id,
      attempt.payment_reference,
    ),
    sql(
      db,
      `UPDATE fee_attempts SET status='paid',settled_at=?
      WHERE payment_reference=? AND status='applying'`,
      now,
      attempt.payment_reference,
    ),
  ]);
  if (result.meta.changes) return "active";
  const latest = await one<{ status: string }>(
    db,
    "SELECT status FROM fee_attempts WHERE payment_reference=?",
    attempt.payment_reference,
  );
  return latest?.status === "paid" ? "active" : "review";
}

async function verify(
  db: D1Database,
  api: ReturnType<typeof monnify>,
  attempt: Attempt,
) {
  if (attempt.status === "paid") return "active";
  if (attempt.status === "review") return "review";
  if (attempt.status === "failed") return "failed";
  if (attempt.status !== "pending") return "pending";
  const result = await api.query(attempt.payment_reference);
  if (
    result.paymentReference !== attempt.payment_reference ||
    result.transactionReference !== attempt.transaction_reference
  ) {
    fail(
      502,
      "PAYMENT_MISMATCH",
      "We could not confirm this payment. Please contact support.",
    );
  }
  if (result.paymentStatus === "EXPIRED" || result.paymentStatus === "FAILED") {
    await sql(
      db,
      `UPDATE fee_attempts SET status='failed',checkout_url=NULL
      WHERE payment_reference=? AND status='pending'`,
      attempt.payment_reference,
    ).run();
    return "failed";
  }
  if (result.paymentStatus !== "PAID") return "pending";
  if (!matchesPayment(result, attempt, result.currencyCode)) {
    fail(
      502,
      "PAYMENT_MISMATCH",
      "We could not confirm the payment amount. Please contact support.",
    );
  }
  return settle(db, attempt);
}

async function verifyForCreator(c: Ctx) {
  const circle = await creatorCircle(c);
  const api = monnify(c.env);
  const { paymentReference } = await inputFor(c);
  if (
    paymentReference !== undefined &&
    (typeof paymentReference !== "string" || !paymentReference)
  ) {
    fail(400, "INVALID_REFERENCE", "Please check the payment reference.");
  }
  const db = c.env.DB;
  await quota(db, "verify:" + circle.creator_id, 30, 60_000);
  const attempt = await one<Attempt>(
    db,
    `SELECT * FROM fee_attempts
    WHERE circle_id=? AND creator_id=? AND mode=? AND (? IS NULL OR payment_reference=?)
    ORDER BY created_at DESC LIMIT 1`,
    circle.id,
    circle.creator_id,
    api.mode,
    paymentReference ?? null,
    paymentReference ?? null,
  );
  if (!attempt) return c.json({ status: "no_pending_payment" });
  const status = await verify(db, api, attempt);
  return c.json({
    status,
    paymentReference: attempt.payment_reference,
    purpose: attempt.purpose,
  });
}

async function webhook(c: Ctx) {
  const api = monnify(c.env);
  const event = await api.event(c.req.raw);
  if (!event) return c.json({ received: true });
  const db = c.env.DB;
  const attempt = await one<Attempt>(
    db,
    "SELECT * FROM fee_attempts WHERE payment_reference=? AND mode=?",
    event.paymentReference,
    api.mode,
  );
  if (!attempt) return c.json({ received: true });
  if (
    event.paymentStatus !== "PAID" ||
    !matchesPayment(event, attempt, event.currency)
  ) {
    fail(400, "PAYMENT_MISMATCH", "The payment details do not match.");
  }
  const status = await verify(db, api, attempt);
  if (status === "pending")
    fail(503, "VERIFY_LATER", "We are waiting for the payment update.");
  return c.json({ received: true });
}

export function registerFees(app: Api): void {
  app.get("/pricing", (c) =>
    c.json({
      currency: "NGN",
      feesNaira: pricing,
      includedDays: 30,
      extensionDays: 30,
      extensionPercent: 20,
      typicalOrderLimit: typicalLimit,
      upgradeNaira,
    }),
  );
  app.post("/circles/:id/quote", async (c) => {
    const circle = await creatorCircle(c);
    const input = await inputFor(c);
    return c.json(quote(circle, input.purpose ?? "publish", input));
  });
  app.post("/circles/:id/activation", (c) => checkout(c, "publish"));
  app.post("/circles/:id/extensions", (c) => checkout(c, "extension"));
  app.post("/circles/:id/upgrade", (c) => checkout(c, "upgrade"));
  app.post("/circles/:id/activation/verify", verifyForCreator);
  app.post("/payments/monnify/webhook", webhook);
}

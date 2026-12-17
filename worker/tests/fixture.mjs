import { Response } from "miniflare";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readdir, readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { bundle } from "../scripts/build.mjs";
let script;
export async function fixture(options = {}) {
  const mail = [],
    push = [];
  const capture = (out, reply) => async (req) => {
    out.push(await req.json());
    return Response.json(reply);
  };
  const origin = "https://app.example.test";
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: options.script ?? (script ??= await bundle()),
      compatibilityDate: "2026-10-01",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: ["DB"],
      r2Buckets: options.bindings?.BACKUP_KEY_B64
        ? ["FILES", "BACKUPS"]
        : ["FILES"],
      bindings: {
        ENVIRONMENT: "local",
        BETTER_AUTH_URL: origin,
        BETTER_AUTH_SECRET: crypto.randomUUID() + crypto.randomUUID(),
        RESEND_FROM: "notify@example.test",
        ...options.bindings,
      },
      serviceBindings: {
        MAILBOX: capture(mail, { id: crypto.randomUUID() }),
        PUSH_TEST: capture(push, { data: [{ status: "ok" }] }),
        ...options.serviceBindings,
      },
      outboundService:
        options.outboundService ?? (() => new Response(null, { status: 502 })),
    }),
  );
  try {
    const db = await mf.getD1Database("DB"),
      bucket = await mf.getR2Bucket("FILES");
    const dir = new URL("../migrations/", import.meta.url);
    for (const name of (await readdir(dir))
      .filter((s) => s.endsWith(".sql"))
      .sort()) {
      const file = await readFile(new URL(name, dir), "utf8");
      const statements = [];
      let statement = "";
      for (const line of file.split(/\r?\n/)) {
        if (/^\s*(?:--.*)?$/.test(line)) continue;
        statement += line + "\n";
        if (
          !/;\s*$/.test(line) ||
          (/^CREATE TRIGGER/i.test(statement.trim()) &&
            !/^\s*END;\s*$/i.test(line))
        )
          continue;
        statements.push(db.prepare(statement.trim()));
        statement = "";
      }
      assert.equal(statement.trim(), "", name);
      if (statements.length) await db.batch(statements);
    }
    const request = (path, init = {}) => {
      const { token, body, headers, ...rest } = init;
      const h = new Headers(headers);
      if (token) h.set("Authorization", "Bearer " + token);
      const json =
        body &&
        typeof body === "object" &&
        !(body instanceof ArrayBuffer) &&
        !ArrayBuffer.isView(body);
      if (json) h.set("Content-Type", "application/json");
      const url = path.startsWith("/api/") ? path : "/api/v1" + path;
      return mf.dispatchFetch(origin + url, {
        method: body === undefined ? "GET" : "POST",
        ...rest,
        body: json ? JSON.stringify(body) : body,
        headers: Object.fromEntries(h),
      });
    };
    async function post(path, body, status) {
      const res = await request(path, { body });
      const data = await res.json();
      assert.equal(
        res.status,
        status,
        JSON.stringify({ path, code: data.code, error: data.error }),
      );
      return data;
    }
    async function signup(
      email = crypto.randomUUID() + "@example.test",
      displayName = "Kemi",
    ) {
      const { challengeId } = await post(
        "/auth/email-otp/request",
        {
          email,
          displayName,
          purpose: "register",
          termsAccepted: true,
          privacyAccepted: true,
        },
        202,
      );
      const code = mail
        .findLast((m) => m.to.includes(email))
        .text.match(/\b\d{6}\b/)[0];
      const { customToken } = await post(
        "/auth/email-otp/verify",
        { challengeId, code },
        200,
      );
      const { uid, token } = await post("/auth/session", { customToken }, 200);
      return { id: uid, uid, token, email };
    }
    async function creator(...args) {
      const user = await signup(...args);
      const photo = crypto.randomUUID();
      await db
        .prepare(
          "INSERT INTO uploads(id,user_id,purpose,status) VALUES(?,?,'profile','ready')",
        )
        .bind(photo, user.id)
        .run();
      await db
        .prepare("UPDATE users SET country='NG',phone=?,photo_id=? WHERE id=?")
        .bind(
          "+234803" + String(Math.floor(1000000 + Math.random() * 9000000)),
          photo,
          user.id,
        )
        .run();
      return user;
    }
    async function draft(user, overrides = {}) {
      const owner = user.id ?? user,
        now = Date.now();
      const fields = {
        id: crypto.randomUUID(),
        creator_id: owner,
        collector_id: owner,
        name: "Wedding",
        type: "GIFT",
        status: "DRAFT",
        target: 30000,
        member_limit: 3,
        member_count: 1,
        deadline: now + 7 * 86400000,
        bank_name: "Test bank",
        account_name: "Kemi",
        account_number: "0000000000",
        created_at: now,
        updated_at: now,
        ...overrides,
      };
      const keys = Object.keys(fields);
      await db
        .prepare(
          "INSERT INTO circles(" +
            keys.join(",") +
            ") VALUES(" +
            keys.map(() => "?").join(",") +
            ")",
        )
        .bind(...Object.values(fields))
        .run();
      await db
        .prepare(
          "INSERT INTO memberships(circle_id,user_id,role,share,joined_at) VALUES(?,?,'creator',?,?)",
        )
        .bind(
          fields.id,
          owner,
          Math.ceil(fields.target / fields.member_limit),
          now,
        )
        .run();
      return fields.id;
    }
    const cron = async (scheduledTime) =>
      (await mf.getWorker()).scheduled({ scheduledTime, cron: "*/15 * * * *" });
    return {
      mf,
      db,
      bucket,
      files: bucket,
      mail,
      push,
      request,
      signup,
      creator,
      draft,
      cron,
      close: () => mf.dispose(),
      dispose: () => mf.dispose(),
    };
  } catch (error) {
    await mf.dispose();
    throw error;
  }
}

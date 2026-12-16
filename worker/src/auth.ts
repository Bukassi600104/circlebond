import { betterAuth } from "better-auth";
import { bearer } from "better-auth/plugins/bearer";
import { emailOTP } from "better-auth/plugins/email-otp";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
  isSupportedCountry,
  parsePhoneNumberFromString,
} from "libphonenumber-js";
import type { Api, Ctx, Bindings } from "./shared";
import {
  actor,
  body,
  conflict,
  denied,
  fail,
  field,
  flag,
  hash,
  invalid,
  one,
  sql,
  uid,
} from "./shared";

type Registration = {
  displayName: string;
  marketing: number;
  acceptedAt: number;
};
type User = {
  id: string;
  email: string;
  display_name: string;
  phone: string | null;
  photo_id: string | null;
  country: string | null;
  currency: string;
  terms_at: number | null;
  privacy_at: number | null;
  marketing: number;
  status: string;
};
type Challenge = {
  id: string;
  expiresAt: number;
  purpose: string;
  registration?: Registration;
};
const challengeLifetime = 600;
const sessionLifetime = 7 * 24 * 3600;
const message = "Check your email for a six digit code.";
const cookie = "__session";

function unavailable(): never {
  fail(
    503,
    "AUTH_UNAVAILABLE",
    "We could not sign you in just now. Please try again later.",
  );
}
function unauthorised(): never {
  fail(401, "AUTHENTICATION_REQUIRED", "Please sign in again.");
}
function badCode(): never {
  invalid("Check the code or ask for a new one.");
}
function throttled(): never {
  fail(429, "RATE_LIMITED", "Please wait a little and try again.");
}
function secret(env: Bindings): string {
  if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32)
    unavailable();
  return env.BETTER_AUTH_SECRET;
}
function origin(env: Bindings): string {
  const url = new URL(env.BETTER_AUTH_URL || unavailable());
  if (url.protocol !== "https:" && env.ENVIRONMENT !== "local") unavailable();
  return url.origin;
}
async function mac(env: Bindings, data: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret(env)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bytes = await crypto.subtle.sign("HMAC", key, encoder.encode(data));
  return Array.from(new Uint8Array(bytes), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}

// One D1 statement reserves an attempt across every isolate. Hash all identifiers at rest.
async function reserve(env: Bindings, id: string, max: number) {
  const now = Date.now();
  return !!(await one(
    env.DB,
    "INSERT INTO auth_budgets(digest,attempts,expires_at) VALUES(?,1,?) " +
      "ON CONFLICT(digest) DO UPDATE SET attempts=CASE WHEN expires_at<=? THEN 1 ELSE attempts+1 END, " +
      "expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END " +
      "WHERE expires_at<=? OR attempts<? RETURNING attempts",
    await mac(env, "budget:" + id),
    now + 900000,
    now,
    now,
    now,
    max,
  ));
}
async function byIp(c: Ctx, action: string) {
  if (
    !(await reserve(
      c.env,
      action + ":" + (c.req.header("CF-Connecting-IP") || "unknown"),
      300,
    ))
  )
    throttled();
}

function consent(input: Record<string, unknown>) {
  if (input.termsAccepted !== true || input.privacyAccepted !== true)
    invalid("Please accept the Terms and Privacy Policy to continue.");
  return Date.now();
}
function registration(input: Record<string, unknown>): Registration {
  return {
    displayName: field(input.displayName, 100),
    marketing: flag(input.marketingCommunication),
    acceptedAt: consent(input),
  };
}

export async function sendEmail(
  env: Bindings,
  to: string,
  subject: string,
  text: string,
  idempotencyKey: string,
): Promise<void> {
  const from =
    env.RESEND_FROM ||
    (env.ENVIRONMENT === "local" ? "support@bondcircles.com" : unavailable());
  if (
    env.ENVIRONMENT !== "local" &&
    !(env.ENVIRONMENT === "sandbox" && from === "onboarding@resend.dev") &&
    !/^(?:[^<>\r\n]*<)?[\w+.-]+@bondcircles\.com>?$/i.test(from)
  )
    unavailable();
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": idempotencyKey,
  });
  if (env.ENVIRONMENT !== "local")
    headers.set(
      "Authorization",
      "Bearer " + (env.RESEND_API_KEY || unavailable()),
    );
  const request = new Request("https://api.resend.com/emails", {
    method: "POST",
    headers,
    body: JSON.stringify({
      from,
      to: [to],
      subject,
      text,
    }),
  });
  const response =
    env.ENVIRONMENT === "local"
      ? await (env.MAILBOX || unavailable()).fetch(request)
      : await fetch(request);
  if (!response.ok) unavailable();
}

async function sendCode(
  env: Bindings,
  challenge: Challenge,
  email: string,
  code: string,
) {
  const r = challenge.registration;
  await sql(
    env.DB,
    "INSERT OR REPLACE INTO otp_challenges(id,email,purpose,display_name,marketing,accepted_at,proof,expires_at) VALUES(?,?,?,?,?,?,?,?)",
    challenge.id,
    email,
    challenge.purpose,
    r?.displayName ?? null,
    r?.marketing ?? 0,
    r?.acceptedAt ?? null,
    await mac(env, "otp:" + challenge.id + ":" + code),
    challenge.expiresAt,
  ).run();
  try {
    await sendEmail(
      env,
      email,
      "Your BondCircle sign in code",
      "Your BondCircle code is " +
        code +
        ". It expires in 10 minutes. Please keep it private. If you did not ask for this code, ignore this email.",
      challenge.id,
    );
  } catch {
    await sql(
      env.DB,
      "DELETE FROM otp_challenges WHERE id=?",
      challenge.id,
    ).run();
    unavailable();
  }
}

// Only the routes below can call Better Auth. There is no unrestricted plugin route.
function auth(
  env: Bindings,
  options: { challenge?: Challenge; registration?: Registration } = {},
) {
  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? {
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
          disableImplicitSignUp: true,
        }
      : undefined;
  return betterAuth({
    appName: "BondCircle",
    baseURL: origin(env),
    basePath: "/api/v1/auth",
    database: env.DB,
    secret: secret(env),
    logger: { disabled: true },
    user: {
      modelName: "users",
      fields: { name: "display_name" },
      additionalFields: {
        termsAt: {
          type: "number",
          fieldName: "terms_at",
          input: false,
          required: false,
        },
        privacyAt: {
          type: "number",
          fieldName: "privacy_at",
          input: false,
          required: false,
        },
        marketing: { type: "number", input: false, required: false },
        status: { type: "string", input: false, required: false },
      },
    },
    session: { expiresIn: sessionLifetime, disableSessionRefresh: true },
    account: { encryptOAuthTokens: true },
    socialProviders: google ? { google } : {},
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const r = options.registration;
            if (!r || !user.emailVerified) return false;
            return {
              data: {
                ...user,
                name: r.displayName,
                marketing: r.marketing,
                termsAt: r.acceptedAt,
                privacyAt: r.acceptedAt,
              },
            };
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const user = await one(
              env.DB,
              "SELECT status FROM users WHERE id=?",
              session.userId,
            );
            return user?.status === "active" ? { data: session } : false;
          },
        },
      },
    },
    plugins: [
      bearer({ requireSignature: true }),
      emailOTP({
        otpLength: 6,
        expiresIn: challengeLifetime,
        allowedAttempts: 5,
        storeOTP: "hashed",
        sendVerificationOTP: async ({ email, otp, type }) => {
          if (type !== "sign-in" || !options.challenge) unavailable();
          await sendCode(env, options.challenge, email, otp);
        },
      }),
    ],
  });
}

// Public authentication and browser requests share a single configured origin.
function browser(c: Ctx) {
  const source = c.req.header("Origin");
  if (source === undefined) {
    if (c.req.header("Sec-Fetch-Site")) denied();
    return false;
  }
  if (source !== origin(c.env)) denied();
  return true;
}
function credentials(c: Ctx) {
  const authorization = c.req.header("Authorization");
  if (authorization !== undefined) {
    const token = /^Bearer ([^\s,]{1,512})$/i.exec(authorization)?.[1];
    if (!token) unauthorised();
    return { token, fromCookie: false };
  }
  const session = getCookie(c, cookie);
  return session ? { token: session, fromCookie: true } : null;
}
function signedHeaders(token: string) {
  return new Headers({ authorization: "Bearer " + token });
}
async function userForSession(env: Bindings, token: string) {
  const data = await auth(env).api.getSession({
    headers: signedHeaders(token),
    query: { disableRefresh: true },
  });
  if (!data?.user.emailVerified) return null;
  if (data.user.status !== "active") denied();
  return data.user.id;
}
export async function identify(c: Ctx): Promise<string | null> {
  const credential = credentials(c);
  if (!credential) return null;
  const { token, fromCookie } = credential;
  const id = await userForSession(c.env, token);
  if (!id) {
    if (!fromCookie) unauthorised();
    deleteCookie(c, cookie, { path: "/" });
    return null;
  }
  if (fromCookie && !["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    if (
      !browser(c) ||
      c.req.header("x-csrf-token") !== (await mac(c.env, "csrf:" + token))
    )
      denied();
  }
  return id;
}

// Only the exchange route releases a session. The short-lived ticket is spent in one D1 write.
async function exchangeTicket(c: Ctx, response: Response) {
  const session = response.headers.get("set-auth-token");
  if (!response.ok || !session) unauthorised();
  const id = await userForSession(c.env, session);
  if (!id) unauthorised();
  const customToken = uid() + uid();
  await sql(
    c.env.DB,
    "INSERT INTO auth_exchanges(digest,user_id,signed_session,expires_at) VALUES(?,?,?,?)",
    await hash(customToken),
    id,
    session,
    Date.now() + 60000,
  ).run();
  return c.json({ uid: id, customToken, tokenType: "better-auth-exchange" });
}

async function requestOtp(c: Ctx) {
  browser(c);
  await byIp(c, "request");
  const input = await body(c);
  const email = field(input.email, 254).toLowerCase();
  if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email))
    invalid("Please enter your email address.");
  const purpose = field(input.purpose, 20);
  if (!["sign-in", "register", "recovery"].includes(purpose)) invalid();
  const challenge: Challenge = {
    id: uid(),
    expiresAt: Date.now() + challengeLifetime * 1000,
    purpose,
    registration: purpose === "register" ? registration(input) : undefined,
  };
  if (!(await reserve(c.env, "email:" + email, 5)))
    return c.json({ message }, 202);
  const result = await auth(c.env, { challenge }).api.sendVerificationOTP({
    body: { email, type: "sign-in" },
    asResponse: true,
  });
  if (!result.ok) {
    if (result.status === 400) invalid("Please check your email address.");
    unavailable();
  }
  if (
    !(await one(
      c.env.DB,
      "SELECT 1 FROM otp_challenges WHERE id=?",
      challenge.id,
    ))
  )
    unavailable();
  return c.json(
    { message, challengeId: challenge.id, expiresAt: challenge.expiresAt },
    202,
  );
}

async function verifyOtp(c: Ctx) {
  browser(c);
  await byIp(c, "verify");
  const input = await body(c);
  const challengeId = field(input.challengeId, 100);
  const code = field(input.code, 6, 6);
  if (!/^[0-9]{6}$/.test(code)) badCode();
  const proof = await mac(c.env, "otp:" + challengeId + ":" + code);
  const now = Date.now();
  const challenge = await one<{
    email: string;
    purpose: string;
    display_name: string;
    marketing: number;
    accepted_at: number;
    consumed_at: number | null;
  }>(
    c.env.DB,
    "UPDATE otp_challenges SET attempts=attempts+1,consumed_at=CASE WHEN proof=? THEN ? END " +
      "WHERE id=? AND consumed_at IS NULL AND attempts<5 AND expires_at>? " +
      "RETURNING email,purpose,display_name,marketing,accepted_at,consumed_at",
    proof,
    now,
    challengeId,
    now,
  );
  if (!challenge) {
    const previous = await one<{
      attempts: number;
      consumed_at: number | null;
    }>(
      c.env.DB,
      "SELECT attempts,consumed_at FROM otp_challenges WHERE id=? AND expires_at>?",
      challengeId,
      now,
    );
    if (previous?.consumed_at) conflict("This code has already been used.");
    if (previous && previous.attempts >= 5) throttled();
    badCode();
  }
  if (!challenge.consumed_at) badCode();
  const account = await one(
    c.env.DB,
    "SELECT status FROM users WHERE email=?",
    challenge.email,
  );
  if (account && account.status !== "active") denied();
  if (!account && challenge.purpose !== "register")
    fail(404, "NOT_FOUND", "Please create an account first.");
  const r =
    challenge.purpose === "register"
      ? {
          displayName: challenge.display_name,
          marketing: challenge.marketing,
          acceptedAt: challenge.accepted_at,
        }
      : undefined;
  const response = await auth(c.env, { registration: r }).api.signInEmailOTP({
    body: { email: challenge.email, otp: code, name: r?.displayName },
    asResponse: true,
  });
  if (!response.ok) badCode();
  return exchangeTicket(c, response);
}

async function googleSignIn(c: Ctx) {
  browser(c);
  await byIp(c, "google");
  if (!c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_CLIENT_SECRET) unavailable();
  const input = await body(c);
  const token = field(input.idToken, 8192);
  const nonce = field(input.nonce, 100, 32);
  const r = input.purpose === "register" ? registration(input) : undefined;
  if (
    !(await one(
      c.env.DB,
      "DELETE FROM google_nonces WHERE digest=? AND expires_at>? RETURNING digest",
      await hash(nonce),
      Date.now(),
    ))
  )
    unauthorised();
  const response = await auth(c.env, { registration: r }).api.signInSocial({
    body: { provider: "google", idToken: { token, nonce }, requestSignUp: !!r },
    asResponse: true,
  });
  return exchangeTicket(c, response);
}

const preferences = {
  emailNotifications: "email_notifications",
  browserPushNotifications: "browser_push_notifications",
  commentNotifications: "comment_notifications",
  contributionReminders: "contribution_reminders",
  circleUpdateNotifications: "circle_update_notifications",
};
async function profile(c: Ctx) {
  const id = actor(c);
  const user = await one<User>(c.env.DB, "SELECT * FROM users WHERE id=?", id);
  if (!user) unauthorised();
  const prefs = await one(
    c.env.DB,
    "SELECT * FROM preferences WHERE user_id=?",
    id,
  );
  return c.json({
    user: {
      id,
      displayName: user.display_name,
      email: user.email,
      phone: user.phone,
      country: user.country,
      currency: user.currency,
      profileImage: user.photo_id,
      accountStatus: user.status,
      termsAcceptedAt:
        user.terms_at === null ? null : new Date(user.terms_at).toISOString(),
      privacyAcceptedAt:
        user.privacy_at === null
          ? null
          : new Date(user.privacy_at).toISOString(),
      preferences: {
        ...Object.fromEntries(
          Object.entries(preferences).map(([key, column]) => [
            key,
            prefs ? !!prefs[column] : key !== "browserPushNotifications",
          ]),
        ),
        marketingCommunication: !!user.marketing,
      },
    },
  });
}

async function updateProfile(c: Ctx) {
  const id = actor(c);
  const input = await body(c);
  if (
    Object.keys(input).some(
      (k) => !["displayName", "country", "phone", "currency"].includes(k),
    )
  )
    invalid();
  const changes: Record<string, string> = {};
  if (input.displayName !== undefined)
    changes.display_name = field(input.displayName, 100);
  if (input.phone !== undefined) {
    const phone = field(input.phone, 16);
    const parsed = parsePhoneNumberFromString(phone, { extract: false });
    if (!parsed?.isValid() || parsed.number !== phone)
      invalid("Please use your full phone number with the country code.");
    changes.phone = parsed.number;
  }
  if (input.country !== undefined) {
    const country = field(input.country, 2, 2).toUpperCase();
    if (!isSupportedCountry(country)) invalid("Please choose your country.");
    changes.country = country;
  }
  if (input.currency !== undefined) {
    const currency = field(input.currency, 3, 3).toUpperCase();
    if (!Intl.supportedValuesOf("currency").includes(currency))
      invalid("Please choose your currency.");
    changes.currency = currency;
  }
  if (!Object.keys(changes).length) invalid();
  const set = Object.keys(changes)
    .map((k) => k + "=?")
    .join(",");
  await sql(
    c.env.DB,
    "UPDATE users SET " + set + ",updatedAt=? WHERE id=?",
    ...Object.values(changes),
    new Date().toISOString(),
    id,
  ).run();
  return profile(c);
}

async function updatePreferences(c: Ctx) {
  const id = actor(c);
  const input = await body(c);
  if (
    Object.keys(input).some(
      (k) => !Object.hasOwn(preferences, k) && k !== "marketingCommunication",
    )
  )
    invalid();
  const db = c.env.DB;
  const writes: D1PreparedStatement[] = [];
  const updates = Object.entries(preferences).filter(
    ([key]) => input[key] !== undefined,
  );
  if (updates.length) {
    writes.push(
      sql(db, "INSERT OR IGNORE INTO preferences(user_id) VALUES(?)", id),
    );
    writes.push(
      sql(
        db,
        "UPDATE preferences SET " +
          updates.map(([, col]) => col + "=?").join(",") +
          " WHERE user_id=?",
        ...updates.map(([key]) => flag(input[key])),
        id,
      ),
    );
  }
  if (input.marketingCommunication !== undefined)
    writes.push(
      sql(
        db,
        "UPDATE users SET marketing=? WHERE id=?",
        flag(input.marketingCommunication),
        id,
      ),
    );
  if (!writes.length) invalid();
  await db.batch(writes);
  return profile(c);
}

async function device(c: Ctx) {
  const id = actor(c);
  if (!(await reserve(c.env, "device:" + id, 30))) throttled();
  const input = await body(c);
  const token =
    input.token === undefined ? undefined : field(input.token, 500, 10);
  if (token && (/\s/.test(token) || token !== input.token)) invalid();
  if (c.req.method === "DELETE") {
    if (token === undefined) {
      if (Object.keys(input).length) invalid();
      await sql(c.env.DB, "DELETE FROM devices WHERE user_id=?", id).run();
    } else
      await sql(
        c.env.DB,
        "DELETE FROM devices WHERE user_id=? AND token=?",
        id,
        token,
      ).run();
  } else {
    if (!token) invalid();
    const platform =
      input.platform === undefined ? "android" : field(input.platform, 7);
    if (!["android", "ios", "web"].includes(platform)) invalid();
    const provider = /^Expo(?:nent)?PushToken\[[\w-]+\]$/.test(token)
      ? "expo"
      : "fcm";
    await sql(
      c.env.DB,
      "INSERT OR REPLACE INTO devices(user_id,token,platform,provider,updated_at) VALUES(?,?,?,?,?)",
      id,
      token,
      platform,
      provider,
      Date.now(),
    ).run();
  }
  return c.json({ success: true });
}

export function registerAuth(app: Api): void {
  app.post("/auth/email-otp/request", requestOtp);
  app.post("/auth/email-otp/verify", verifyOtp);
  app.post("/auth/google/nonce", async (c) => {
    browser(c);
    await byIp(c, "nonce");
    if (!c.env.GOOGLE_CLIENT_ID || !c.env.GOOGLE_CLIENT_SECRET) unavailable();
    const nonce = uid();
    await sql(
      c.env.DB,
      "INSERT INTO google_nonces(digest,expires_at) VALUES(?,?)",
      await hash(nonce),
      Date.now() + 300000,
    ).run();
    return c.json({ nonce });
  });
  app.post("/auth/google", googleSignIn);
  app.get("/auth/csrf", async (c) => {
    actor(c);
    const credential = credentials(c) || unauthorised();
    return c.json({ csrfToken: await mac(c.env, "csrf:" + credential.token) });
  });
  app.post("/auth/legal", async (c) => {
    const id = actor(c);
    const now = consent(await body(c));
    await sql(
      c.env.DB,
      "UPDATE users SET terms_at=?,privacy_at=? WHERE id=?",
      now,
      now,
      id,
    ).run();
    return c.json({ success: true });
  });
  app.get("/auth/session", (c) => c.json({ uid: actor(c) }));
  app.post("/auth/session", async (c) => {
    const isBrowser = browser(c);
    await byIp(c, "exchange");
    const { customToken } = await body(c);
    const record = await one<{ user_id: string; signed_session: string }>(
      c.env.DB,
      "DELETE FROM auth_exchanges WHERE digest=? AND expires_at>? RETURNING user_id,signed_session",
      await hash(field(customToken, 128)),
      Date.now(),
    );
    if (
      !record ||
      (await userForSession(c.env, record.signed_session)) !== record.user_id
    )
      unauthorised();
    if (!isBrowser)
      return c.json({ uid: record.user_id, token: record.signed_session });
    setCookie(c, cookie, record.signed_session, {
      path: "/",
      secure: true,
      httpOnly: true,
      sameSite: "Lax",
      maxAge: sessionLifetime,
    });
    return c.json({ uid: record.user_id });
  });
  app.delete("/auth/session", async (c) => {
    actor(c);
    const credential = credentials(c) || unauthorised();
    await auth(c.env).api.signOut({ headers: signedHeaders(credential.token) });
    if (credential.fromCookie)
      deleteCookie(c, cookie, {
        path: "/",
        secure: true,
        httpOnly: true,
        sameSite: "Lax",
      });
    return c.json({ success: true });
  });
  app.get("/me", profile);
  app.patch("/profile", updateProfile);
  app.patch("/notifications/preferences", updatePreferences);
  app.post("/devices/push-token", device);
  app.delete("/devices/push-token", device);
}

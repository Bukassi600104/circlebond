import type { Context, Hono } from "hono";

export interface Bindings {
  DB: D1Database;
  FILES: R2Bucket;
  BACKUPS?: R2Bucket;
  BACKUP_KEY_B64?: string;
  ENVIRONMENT: "local" | "sandbox" | "production";
  STAGING_ACCESS_TOKEN?: string;
  APP_ORIGIN?: string;
  BETTER_AUTH_URL?: string;
  BETTER_AUTH_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  MAILBOX?: Fetcher;
  MONNIFY_TEST?: Fetcher;
  MONNIFY_API_KEY?: string;
  MONNIFY_SECRET_KEY?: string;
  MONNIFY_CONTRACT_CODE?: string;
  MONNIFY_MODE?: string;
  CLOUDFLARE_ACCOUNT_ID?: string;
  R2_BUCKET_NAME?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  EXPO_ACCESS_TOKEN?: string;
  PUSH_TEST?: Fetcher;
}
export type Env = { Bindings: Bindings; Variables: { userId: string | null } };
export type Api = Hono<Env>;
export type Ctx = Context<Env>;

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export function fail(status: number, code: string, message: string): never {
  throw new ApiError(status, code, message);
}
export function actor(c: Ctx): string {
  return (
    c.get("userId") ||
    fail(401, "AUTHENTICATION_REQUIRED", "Please sign in to continue.")
  );
}
export function invalid(
  message = "Please check the details and try again.",
): never {
  return fail(400, "INVALID_REQUEST", message);
}
export function missing(): never {
  return fail(404, "NOT_FOUND", "We could not find that record.");
}
export function denied(): never {
  return fail(403, "FORBIDDEN", "You do not have access to this action.");
}
export function conflict(
  message = "This changed while you were working. Refresh and try again.",
): never {
  return fail(409, "CONFLICT", message);
}
export async function body(c: Ctx): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;|$)/i.test(c.req.header("Content-Type") || ""))
    invalid("Please send JSON.");
  const obj: unknown = await c.req.json().catch(() => null);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) invalid();
  return obj as Record<string, unknown>;
}
export function field(v: unknown, max = 180, min = 1): string {
  if (typeof v !== "string" || v.trim().length < min || v.trim().length > max)
    invalid();
  return v.trim();
}
export function money(v: unknown, min = 0, max = 1e12): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min || v > max)
    invalid();
  return v;
}
export function flag(v: unknown, previous = 0): number {
  if (v === undefined) return previous;
  if (typeof v !== "boolean") invalid();
  return v ? 1 : 0;
}
export const sql = (db: D1Database, query: string, ...args: unknown[]) =>
  db.prepare(query).bind(...args);
export const one = <T = Record<string, unknown>>(
  db: D1Database,
  query: string,
  ...args: unknown[]
) => sql(db, query, ...args).first<T>();
export const all = async <T = Record<string, unknown>>(
  db: D1Database,
  query: string,
  ...args: unknown[]
) => (await sql(db, query, ...args).all<T>()).results;
export const uid = () => crypto.randomUUID();
export async function hash(s: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(s),
  );
  return Array.from(new Uint8Array(digest), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
}
export async function quota(
  db: D1Database,
  id: string,
  max: number,
  windowMs: number,
  now = Date.now(),
) {
  const bucket = Math.floor(now / windowMs);
  const r = await one(
    db,
    `INSERT INTO request_limits(key,bucket,count,expires_at) VALUES(?,?,1,?)
 ON CONFLICT(key,bucket) DO UPDATE SET count=count+1 WHERE count<? RETURNING count`,
    await hash(id),
    bucket,
    (bucket + 1) * windowMs,
    max,
  );
  if (!r) fail(429, "RATE_LIMITED", "Please wait a little and try again.");
}

import { bindings, triggers, defineConfig } from "cf/config";
const url = process.env.STAGING_ORIGIN;
const backupBucket = process.env.STAGING_BACKUP_BUCKET;
if (backupBucket && backupBucket !== "bondcircle-staging-backups")
  throw Error("Expected a separate private staging recovery bucket");
if (
  url &&
  !/^https:\/\/bondcircle-staging\.[a-z0-9-]+\.workers\.dev$/.test(url)
)
  throw Error("Invalid staging origin");
export default defineConfig({
  worker: {
    name: "bondcircle-staging",
    entrypoint: "./src/index.ts",
    compatibilityDate: "2026-10-01",
    compatibilityFlags: ["nodejs_compat"],
    workersDev: true,
    triggers: [triggers.scheduled({ schedule: "*/15 * * * *" })],
    previewUrls: false,
    env: {
      DB: bindings.d1({
        name: "bondcircle-staging",
        id: process.env.STAGING_D1_ID,
      }),
      FILES: bindings.r2({ name: "bondcircle-staging-uploads" }),
      ...(backupBucket ? { BACKUPS: bindings.r2({ name: backupBucket }) } : {}),
      ENVIRONMENT: bindings.text("sandbox"),
      MONNIFY_MODE: bindings.text("sandbox"),
      R2_BUCKET_NAME: bindings.text("bondcircle-staging-uploads"),
      RESEND_FROM: bindings.text("onboarding@resend.dev"),
      ...(url
        ? {
            BETTER_AUTH_URL: bindings.text(url),
            APP_ORIGIN: bindings.text(url),
          }
        : {}),
    },
  },
});

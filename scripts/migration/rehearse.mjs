import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture } from "../../worker/tests/fixture.mjs";
import { archiveKey, readArchive } from "../../worker/src/jobs/backup.ts";
import { sampleCopy } from "./synthetic.mjs";
import { readIsolatedProject } from "./firebase.mjs";
import { importCopy } from "./map.mjs";
import { restore } from "./restore.mjs";

// A dry run only. Both destinations are disposable Miniflare databases and R2
// buckets. We never expose the database until reconciliation and replay pass.
export async function rehearse(target, copy = undefined) {
  const sample = copy ?? (await sampleCopy());
  const secret = randomBytes(32).toString("base64");
  const source = await fixture({ bindings: { BACKUP_KEY_B64: secret } });
  try {
    const imported = await importCopy(sample, source);
    const scheduledTime = Date.now();
    const day = new Date(scheduledTime).toISOString().slice(0, 10);
    const bucket = await source.mf.getR2Bucket("BACKUPS");
    const key = await archiveKey(secret);
    const tick = await source.cron(scheduledTime);
    assert.equal(tick.outcome, "ok", "Scheduled backup failed");
    const manifest = await readArchive(bucket, key, day);
    assert.deepEqual(
      imported.counts,
      manifest.counts,
      "Scheduled work changed counts before backup",
    );
    assert.equal(
      imported.digest,
      manifest.digest,
      "Review source changes before cutover",
    );
    const watermark = Number(
      (
        await source.db
          .prepare("SELECT coalesce(max(seq),0) seq FROM recovery_erasures")
          .first()
      ).seq,
    );
    const restored = await restore({
      target,
      bucket,
      key,
      day,
      files: source.files,
      watermark,
    });
    assert.deepEqual(restored.counts, manifest.counts);
    assert.equal(restored.digest, manifest.digest);
    assert.equal((await target.request("/health")).status, 200);
    assert.equal((await target.request("/me")).status, 401);
    assert.equal((await target.request("/pricing")).status, 200);
    return {
      mode: copy ? "frozen-copy" : "synthetic",
      database: "Miniflare D1",
      storage: "Miniflare R2",
      imported,
      archive: { day, digest: manifest.digest },
      restored,
      apiChecks: 3,
    };
  } finally {
    await source.dispose();
  }
}
if (import.meta.main) {
  const [mode, ...more] = process.argv.slice(2);
  if (!["--synthetic", "--firebase-copy"].includes(mode) || more.length)
    throw Error("Use --synthetic or --firebase-copy");
  const target = await fixture();
  try {
    const sample =
      mode === "--firebase-copy" ? await readIsolatedProject() : undefined;
    const report = await rehearse(target, sample);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    // The CLI never echoes arbitrary cloud errors, request bodies, emails or keys.
    if (mode === "--synthetic") throw error;
    console.error(
      "Copy rehearsal blocked. Review the frozen source and dedicated read-only access. No live target is configured.",
    );
    process.exitCode = 1;
  } finally {
    await target.dispose();
  }
}

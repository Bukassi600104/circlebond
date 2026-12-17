# Stage 3 | Recovery evidence

17 December 2026. Windows, isolated checkout based on a142729. This report covers synthetic recovery and a disposable hosted D1 test, not Tony's live accounts. No production data was downloaded, migrated or cleared. No deployment, DNS edit, paid resource, live key change or store submission was made.

## Owner decision: start with an empty shared backend

On 17 December 2026 Tony confirmed the existing Firebase records are his pre-launch tests and chose a fresh Cloudflare backend shared by the web and phone apps. Do not import the test accounts or receipts. Leave the old Firebase project and the current site unchanged until any separately approved cutover. This supersedes the original assumption that real Firebase data needs migration. The frozen-copy reader is retained and tested with synthetic inputs only; preparing a Firebase copy, enabling Firebase billing or downloading a service key is not a release dependency.

## Reproduce locally

Use the repository's Node version with the Worker lockfile. The default test case does not require Firebase access, a Cloudflare account or a provider key. It loads the same schema migrations as the application. All outbound services are denied or captured in Miniflare.

```text
cd worker
npm ci
npm run check
npm run build
npm test
cd ..
node scripts/migration/rehearse.mjs --synthetic
```

## Verification evidence

Windows, Node 26.13.0 and the committed Worker lockfile. The Worker type check and build passed. The synthetic command produced the following totals in isolated Miniflare. The copy includes one Gift circle, one Support circle and one Aso ebi ceremony.

| Record                              |    Source |  Imported | Fresh restore |
| ----------------------------------- | --------: | --------: | ------------: |
| Users                               |         3 |         3 |             3 |
| Circles                             |         3 |         3 |             3 |
| Memberships                         |         6 |         6 |             6 |
| Receipts                            |         3 |         3 |             3 |
| Aso ebi orders from tier selections |         1 |         1 |             1 |
| Historical activations              |         1 |         1 |             1 |
| Files                               |        11 |        11 |            11 |
| Bytes                               | 2,048,068 | 2,048,068 |     2,048,068 |
| Confirmed amount                    |   ₦70,000 |   ₦70,000 |       ₦70,000 |

The ₦20,000 pending receipt and ₦5,000 rejected receipt never entered the confirmed total. The ₦100,000 share therefore has ₦30,000 outstanding. The archive, imported rows and the restored 34-table durable dataset had the same SHA-256 digest: `72c6258771044171e9e476b264982e6a50cb30786bd37c22fdfa7d86df65d171`. All 11 objects were independently read back from the private file bucket. The operations inventory mapped 65 older operations, exercised 96 Worker operations before and after recovery and found the two retired HTTP cron routes unavailable. The inventory verifies routing, access control and no-store headers. It is not proof of an external payment, sign-in provider or email delivery.

The checks deliberately include an interrupted file transfer and a failed SQL constraint. Repeating the upload reused only hash-matching objects. The failed transaction left the new database empty and the original consent triggers working.

### Local test results

All 48 Worker cases across 17 files passed on the final local source. Two brief PC interruptions split the run. We retained the 15 completed checks from those runs and verified the remaining 33 with individual file checkpoints. There was no deployment or hosted CI run.

The recovery tests found two issues. A legacy ceremony order without an address disappeared from the buyer export and creator list. A category gift photo could be collected as an orphan. Both are fixed. The test now checks the creator CSV and authenticated photo bytes, rejects missing addresses on new orders, and verifies that both daily checkpoints still have all 11 files.

The draft and receipt tests consume response bodies immediately. The two draft updates still race, and so do the two collector approvals. In each case there must be one successful change and one conflict. In a separate duplicate receipt test the first submission returns an ID, then the duplicate is rejected.

The Stage 3 engineering gate verifies matching synthetic source, import and restore counts, the full restored API inventory, and two UTC backup dates through the local scheduled handler. The local and hosted proofs are distinct.

### Hosted D1 Time Travel and private R2

The isolated `bondcircle-recovery` database used the Workers Free limits. The active staging Worker was verified to bind only its own shared staging database and uploads bucket. In the isolated database, the synthetic marker moved from revision 1 to revision 2. A bookmark restore recovered revision 1, and undo recovered revision 2. Restoring the original bookmark left zero app tables and the original 12,288 byte size. The hosted checkpoint log hash is `808fae28cc79cad429ffce17b6d2b75e9748dc1645a97a40031d84bfdc2fe5f4`. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) is an in-place restore, not a fresh application restore.

The private Standard backup bucket exists with no managed public access and no custom domain. Hosted R2 scheduled writes and readback are not proven. The scoped CLI can read storage inventory but cannot confirm current billing-cycle storage and Class A and B operation totals. Do not enable billing, upgrade the plan or write objects until the existing Standard allowance is confirmed. No R2 objects were written for this test. Verify two successful UTC-date backup checkpoints and a hosted readback and restore before launch.

### Hosted application restore using a local encrypted archive

The reviewed restore code loaded the synthetic archive into the empty, unbound Cloudflare D1 recovery database using prepared batches. Its 34-table digest matched the local archive, including 3 users, 3 circles, 6 memberships, 3 receipts, ₦70,000 confirmed and 11 checksum-verified files. The archive and private image copies were in local Miniflare R2, not Cloudflare R2.

The app handler ran locally against the hosted database and passed 12 API checks, including a captured test sign-in, an authenticated balance, Support privacy, private receipt image access and account export. No Worker or app route was deployed. The database then returned to its original bookmark with zero app tables and 12,288 bytes. The hosted restoration log hash is `b35f3bdf9a68974466a1bce42cfb3cf5e851dac4ce68bc6de8719d9067c95549`.

## What the checks mean

- The sample exporter pages through simulated Firebase Admin Auth, SQL Connect and Cloud Storage responses. It exercises the same mapping functions used for a frozen copy. The selected fields are checked against the committed GraphQL schema. No third-party sign-in or storage connection is implied.
- Source accounts are matched by opaque ID and a verified email, not by name or phone. Require new sign-in. Do not import old sessions, password material, admin roles, temporary tokens or push registrations. Old terms, privacy dates and marketing status are historical records, not fresh consent. Retire old invitation tokens instead of carrying a reusable access grant forward.
- Use one verified image per private object. Check ownership, byte count, JPEG structure and SHA-256 against a private R2 readback. Stop on ambiguous ownership, unsafe photos, an unreferenced file, or a missing storage bucket with outstanding references. No transfer is marked successful simply because an image URL exists.
- Import files before the D1 transaction. A retried run adopts only byte-identical verified objects. A nonempty database or unrelated target bucket is refused. A SQL constraint error rolls back the transaction, including its trigger changes. Standard D1 constraints, indexes and business triggers come from local migrations, never raw exported SQL. Suppressing side effects inside the import transaction prevents fabricated notification deliveries and duplicate consent events.
- Export durable tables in a single [D1 batch](https://developers.cloudflare.com/d1/worker-api/d1-database/). The first successful 15 minute tick of each UTC day writes one AES-256-GCM encrypted, date-bound checkpoint to a dedicated private bucket. The archive includes a schema fingerprint, counts by table, a SHA-256 digest and verified file metadata. It does not duplicate chat history, sign-in secrets or the private FILES bucket. A restore requires the surviving original private R2 objects. If any is missing or altered the restore is not admitted.
- Every successful erasure records an opaque marker in the same D1 transaction. The Worker advances a separately encrypted journal on scheduled ticks and on completed circle deletions. Before a restore, freeze writes and capture the latest trustworthy sequence from D1. Do not use the date of the backup as evidence that the journal is current. Replay all newer markers before read access. Missing or inconsistent proof must keep the recovered database isolated.
- This launch path is intentionally bounded: an 8 MiB serialized durable snapshot, 8 MiB per private file, and at most 900 SQL statements per import transaction. Check the [D1 plan limits](https://developers.cloudflare.com/d1/platform/limits/) separately. For larger datasets use a reviewed, streamed export with the same checks. The importer buffers the frozen copy in memory. Do not point it at an unbounded source.
- The legacy model had no per-order yards or individual delivery address. Keep those unknown rather than inventing buyer details. Historic provider references cannot publish a new circle.

## Fresh backend, rollback and optional legacy evidence

1. Build and test the new back end on an empty schema with synthetic users. Web and mobile share the same API and accounts. Do not depend on any existing Firebase access, transfer existing accounts, or delete legacy test records.
2. Before launch, verify private R2 scheduling, immutable readback, key recovery and a fresh isolated restore with the expected file inventory, totals and erasure watermark. The verified Time Travel test proves only the separate D1 point-in-time recovery path. Report what ran in the provider and what ran locally.
3. Leave the current site unchanged before an explicitly approved web cutover. If the replacement has accepted new writes, stop writes and reconcile before routing back. Never lose confirmed payments, uploads or erasures. DNS, spending, payment keys and store submissions stay separately gated.
4. The optional legacy rehearsal command is `node scripts/migration/rehearse.mjs --firebase-copy`. Do not run it for this launch. A later explicitly authorised use requires a frozen project ending in `-copy`, a dedicated read-only identity, disabled outgoing services and securely supplied local configuration. The command targets disposable local Miniflare databases only. See the [Firebase SQL Connect Admin SDK](https://firebase.google.com/docs/sql-connect/admin-sdk) and [Firebase IAM](https://firebase.google.com/docs/projects/iam/overview).

[Account steps](../TONYS_STEPS.md) | [Decisions](../DECISIONS.md)

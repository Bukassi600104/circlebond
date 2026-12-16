# Stage 2 | Cloudflare staging checkpoint

17 December 2026. Stage 2 acceptance checks passed. Production traffic remains on the original site. No Firebase migration or live checkout is authorised.

## Final staging verification on 17 December

Tony approved migrations 0009 through 0012 and the sandbox deployment only. [CI for the deployed code](https://github.com/Bukassi600104/circlebond/actions/runs/49926589758) passed 41 Worker tests and 426 baseline tests. Both audits reported zero vulnerabilities.

Cloudflare flagged the database name missing from the dashboard configuration. The database IDs matched. The deploy used the local name after checking the active version, single traffic allocation, staging bucket and secret count. A readback confirmed the same D1 ID, all 11 encrypted secrets and 100% staging traffic on the new version.

Selected output from the deployment and smoke checks follows. The two last requests were retried over IPv4 after a connection timeout.

```text
Applied 0009_discussion.sql
Applied 0010_lifetime.sql
Applied 0011_orders.sql
Applied 0012_giving.sql
[ { migrations: 12, tables: 40, users: 2, circles: 2 } ]
No foreign key violations
Current Version ID: e5295ab5-7aa7-44f3-8502-e88f271e02f6
schedule: */15 * * * *
Google nonce HTTP 200, valid length True
Invalid token attempt 1 HTTP 401
Invalid token attempt 2 HTTP 401
health HTTP 200
Pricing without staging access 403
pricing HTTP 200
me HTTP 401
account/export HTTP 401
owner/reports HTTP 401
circles/unknown/aso-ebi/orders HTTP 401
__inventory HTTP 404
```

## Earlier deployment checks

- The [staging health check](https://bondcircle-staging.bukassi.workers.dev/api/v1/health) performs a D1 query. The Worker uses `ENVIRONMENT=sandbox` and `MONNIFY_MODE=sandbox`. All routes except health and the signature-checked webhook require a staging access token in addition to any session checks. Never embed that token in a released client.
- D1 `bondcircle-staging` initially had four recorded migrations. The initial integrity check returned 40 application and migration tables, zero users, zero circles and no foreign key violations. No Firebase records were copied.
- The Standard bucket `bondcircle-staging-uploads` has managed public access off and zero custom domains. One synthetic test object, `checks/stage2-one-mib.txt`, was written and retrieved through the authenticated Cloudflare CLI. Both copies measured 1,048,576 bytes. SHA-256 was `c959f703ec41ca3b7abd5f258c13aa8c459c1bb184234d4ff4c9592457a9c869`. Signed client upload and replacement protection are separately tested with Miniflare.
- Tony approved R2 activation and monthly usage overages. Checkout displayed $0 due today. A new $1 email budget alert is active alongside the existing thresholds. [Cloudflare budget alerts](https://developers.cloudflare.com/billing/manage/budget-alerts/) do not stop spending. [Spending limits](https://developers.cloudflare.com/billing/manage/spend-management/) exclude R2 and D1. Keep app quotas and private access in place.
- A Cron Trigger runs every 15 minutes. The reminder test uses synthetic time, a captured email and a captured push. Two circles with matching deadlines each get a single reminder on each configured date. A fully paid member gets none. For ₦100,000 due with ₦70,000 confirmed and another ₦70,000 awaiting review, the reminder requests ₦30,000.

- The staging bucket uses a 30-day item credential, scoped to this bucket alone. Only the Worker holds its signing values. Renew before 15 January 2027 at 11:04 UTC. The browser CORS policy in `worker/staging-cors.json` allows only PUT from the staging origin with Content-Type and If-None-Match. CORS grants no public object access.
- Local Worker results on 16 December 2026 were 23 tests passed, 0 failed, 0 skipped, 0 cancelled. TypeScript, bundle and npm audit passed. Cloudflare accepted the scheduled deployment and a subsequent secrets-only version. The latter received 100% of staging traffic. The health and access checks passed again.

## Deployment evidence

```text
Signing secrets version f542df77-485f-4819-a509-33697782e14a
Cloudflare Worker release 577fbfd1-e578-484d-b454-9571e4fe9a31
Worker Startup Time: 43 ms
schedule: */15 * * * *
GET /api/v1/health       200 {"ok":true}
GET /api/v1/pricing      403 without staging access
GET /api/v1/pricing      200 with staging access
GET /api/v1/me           401 with staging access but no user session
Cache-Control: no-store, private
```

## Repeat from worker/

Use the authorised Cloudflare account with the project CLI and Node 26. Run `npm ci`, `npm run check`, `npm test`, and `npm run build`. For staging only, run `node scripts/staging-db.mjs` to apply outstanding migrations and check integrity. Set `STAGING_ORIGIN` to the HTTPS origin above. Run `node scripts/staging-build.mjs` followed by `npx --no-install cf deploy --prebuilt --no-provision --dry-run`. Check every binding before removing the dry run flag. Verify secret names and repeat the health and access checks. The local staging token is protected by Windows under the account that created it.

## Provider checks on 16 December

- All four provider variables were initially plain text. The active deployment now uses secret bindings. A historical version may retain values. Follow the rotation steps before reusing these credentials elsewhere.
- The deployed sign-in challenge returned HTTP 202 using delivered@resend.dev. This tests Resend acceptance only.
- Two synthetic Support circles used ₦1,000 each in Monnify Sandbox. The first verification failed closed with HTTP 502 because the response used currency. The adapter now checks currency and currencyCode, requires NGN and rejects disagreements. Verifying the same payment twice returned HTTP 200 with one paid attempt and one publish transition. The second circle published automatically through the signed webhook. An unsigned callback returned HTTP 401. The temporary test handler was removed and returned HTTP 404. No live money moved.
- Cloudflare Cron ran at 11:45:54 UTC. Resend accepted one simulated reminder for the remaining ₦50,000. Both test circles now have reminders off. No device was registered. The original push timestamp was incorrect. The dispatcher now records a skip when no device exists.

## Stage 2 checks

| Check               | Evidence                                                                                                                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker and D1 API   | 65 original operations mapped, 96 Worker operations exercised in Miniflare, two legacy job URLs retired. The inventory checks access, missing resources, malformed requests and cache headers. Separate workflow tests cover success paths. |
| R2                  | The 1,048,576 byte private round trip and digest are above. Local tests cover signing, completion, replay and guest proof.                                                                                                                  |
| Sandbox publication | Two synthetic payments settled. Local webhook tests also verify that the 25th order enables one ₦15,000 upgrade.                                                                                                                            |
| Resend and Cron     | Resend accepted the challenge and the scheduled test reminder. This was a simulator address. No physical phone received a push.                                                                                                             |
| Retention           | Controlled D1 clock checks cover notice timing, account preservation, objection, unanimity and expiry. These tests use disposable fixtures.                                                                                                 |
| Google credentials  | The older staging secret was disabled with Tony's approval. Google showed the replacement enabled. Cloudflare returned 200 for a fresh challenge and 401 twice for an invalid token and replay.                                             |

[CI for the route port](https://github.com/Bukassi600104/circlebond/actions/runs/49926110926) passed 40 Worker tests and 426 baseline tests. The additional Support test checks that pledges cannot drop below confirmed payments and only creators may close a circle.

See [Tony's steps](../TONYS_STEPS.md) for credential rotation and the later three-client sign-in check. Personal inbox delivery, real-device testing and live payments remain unverified. No Firebase data was copied.

## D1 and access verification

Version 402513d4-0a87-4490-a6f9-3a40401f827c applied the draft, invite and ledger changes. D1 reported seven migrations, 40 tables, two synthetic users, two synthetic circles and no foreign key violations. Health returned 200. Pricing returned 403 without staging access and 200 with it. The account endpoint returned 401 without a session. The test reminder now has one email sent at 11:45:54 UTC and one push skipped at that same time with no sent timestamp.

## Google identity checkpoint

Both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET showed Value encrypted on bondcircle-staging. The staging Worker returned HTTP 200 for POST /api/v1/auth/google/nonce and HTTP 401 for both an invalid token and its replay. These checks do not verify a real Google session.

Local Miniflare ran two focused Google tests with zero failures. The positive test generates an ephemeral signing key and supplies a simulated Google certificate response to Better Auth. It verifies consent, issuer, expiry, audience, nonce, registration, session exchange and repeat login to one D1 account. No provider bypass was added to the Worker.

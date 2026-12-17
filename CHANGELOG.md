# BondCircle changelog

## Stage 3 | Recovery rehearsal, 17 December 2026

- Added a read-only Firebase copy exporter and an isolated D1 and R2 rehearsal for accounts, contributions, orders and private images.
- Added encrypted daily database checkpoints, independent erasure records, readback checks, rollback tests and a restored API inventory. See the [recovery evidence](docs/stages/3-recovery.md) for scope and open provider checks.
- Recorded the fresh shared backend decision: no Firebase test accounts are imported. Verified hosted D1 Time Travel and a fresh D1 application restore from a local encrypted fixture. Hosted R2 acceptance remains open. No billing, account removal or production routing change is included.

## Stage 2 | Complete, 17 December 2026

- Verified sandbox publication, webhook, Resend and scheduled email. Added draft saves, invitations, collector review, confirmed balances and separate tracking for skipped push notices.
- Added a sandbox Worker, D1 migrations, private R2 uploads, sign-in, circle reads and Monnify sandbox checkout. See the [staging checkpoint](docs/stages/2-staging.md) for live checks and limitations.
- Scheduled reminder calculations for Lagos dates. Unconfirmed receipts never reduce a reminder. Added a staging access check, separate session checks and a $1 Cloudflare alert.

## Stage 1 | 16 December 2026

- Cleared the production and full npm audits, including the follow-up semver advisory. See [Stage 1 evidence](docs/stages/1.md) for versions and checks.
- Prevented stale invitation shares during capacity changes, duplicate or stale receipt decisions, and missed reminders for circles with the same deadline.
- Kept automatic Vercel publication from main off while the replacement service is built. This PR does not deploy Firebase data changes.

## Stage 0 | 15 December 2026

- Mapped the Nigeria launch, account flows, circle rules, privacy, marketplace waitlist and store requirements in [the plan](docs/PLAN.md).
- Recorded the migration of the existing HTTP handlers to a shared API and identified gaps in the current contract and concurrency checks.
- Added the [decision register](docs/DECISIONS.md), [Tony's steps](docs/TONYS_STEPS.md), [provider checks](docs/PROVIDER_CHECKS.md) and a names-only environment template.
- Added `node scripts/check-plan.mjs` to compare the checklist, route inventory and current OpenAPI operations. See [Stage 0 evidence](docs/stages/0.md). No runtime or production changes.
- Updated the development dependencies blocking the Stage 0 audit. Two critical and two high findings cleared. The current full-tree audit still reports 38 moderate findings.

### Stage 2 Google staging check

- Configured encrypted Google credentials and tested registration and repeat sign-in with a synthetic identity. Real account verification is pending.

### Stage 2 API and jobs

- Added circle announcements and moderation, private exports, administrative actions, Support pledges and donations, ceremony orders and dispatch lists.
- Added deadline notices, deletion votes and scheduled retention. Added the complete route inventory check and a payment replay test for the ceremony upgrade.
- Verified that Google disabled the older staging secret and kept the replacement enabled after Tony approved the change.

# BondCircle delivery plan

15 December 2026 | Stage 0 | [Decisions](DECISIONS.md) | [Tony's steps](TONYS_STEPS.md) | [Provider checks](PROVIDER_CHECKS.md)

BondCircle helps people in Nigeria organise gifts, aso ebi and support. Members transfer naira to the collector outside BondCircle. A receipt records a claim. Only confirmation changes progress. The creator alone pays BondCircle to publish, extend or upgrade a ceremony. No contribution, donation or buyer transfer can enter checkout.

## Source of truth and conflicts

Read [PR #1](https://github.com/Bukassi600104/circlebond/pull/1) at `c3e3bf4` against `main` at `c0b1f91`. The draft is mergeable. Its 242 changed files include 33,081 additions and 6,115 deletions. The October [evidence](launch/BONDCIRCLE_TEST_EVIDENCE.md), [final review](launch/BONDCIRCLE_FINAL_INDEPENDENT_REVIEW.md), [launch report](launch/BONDCIRCLE_FINAL_LAUNCH_READINESS.md), [remediation ledger](launch/BONDCIRCLE_PRODUCTION_REMEDIATION_LEDGER.md), [native handoff](launch/BONDCIRCLE_API_NATIVE_READINESS.md) and [OpenAPI](openapi.yaml) describe the starting point. Older product documents and provider choices yield to this plan. No live deployment SHA or production data was checked here.

| Existing behaviour                                                                                                                                | Change and regression boundary                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Next 16, React 19, TypeScript, plain CSS, PWA manifest and service worker, Firebase Auth and Admin, Postgres via Data Connect, Storage and Vercel | Keep the baseline executable through cutover. Reuse portable rules, replace Next handlers, Firebase SDK writes, Sharp processing, Vercel cron and browser-only UI. Serve Expo web at bondcircles.com. Retire the old service worker without caching private responses or stranding installed clients. Preserve www and invite paths.                              |
| 58 files expose 65 operations. Only seven across six routes are in v1.                                                                            | Use the inventory below to version the others, remove provider-specific endpoints deliberately, then publish one expanded contract. Characterise response bodies, error codes, permissions and idempotency before porting each handler.                                                                                                                           |
| Firebase-specific bearer credentials, OTP custom token and FCM semantics                                                                          | Keep the v1 envelope. New clients negotiate a Better Auth exchange and trade the one-use customToken for a session. Mark the token type explicitly. Never send a Better Auth token to Firebase or treat an exchange token as a bearer. Retain legacy sign-in only if needed during transition. Store push provider separately.                                    |
| [Invitation regression](launch/AGENT_H_INVITATION_ALLOCATION_REGRESSION.md), SQL Connect mutations and generated SDK                              | In D1, condition a single atomic write or batch with rollback on stale state on the authoritative membership, current lifecycle, expiry, capacity, invitation uses and version. Keep all assigned shares including zero or paid shares. Divide only the unassigned target by open places with deterministic remainder. Test simultaneous final joins and repeats. |
| Plan-first forms and a three-person trial, Paystack test activation, existing entitlements                                                        | Remove trial and plan selection from new paths, reports, README, PRD, pricing docs and copy. Preserve historical payments and memberships on import. Keep the settlement guards, replace the adapter. No new publish through a legacy entitlement.                                                                                                                |
| Live Storage was missing. Multipart requests hit about 4.3 MB and HEIC failed.                                                                    | Direct R2 upload after local conversion. Verify MIME, size and ownership before promotion. Keep object keys and receipts private. Test a real HEIC source on each platform, including web without native decode.                                                                                                                                                  |
| Existing lifecycle uses 30 days for retention and account privacy intake stops at a queue.                                                        | Separate contribution duration from erasure. Replace the retention clock, add a real deletion workflow, preserve full pagination and shared-file checks. No execution on real records without approval.                                                                                                                                                           |
| Draft legal text contains personal details. Email, scheduled delivery, backup, restore and physical devices lack production proof.                | Replace legal text and remove personal data in all shipped surfaces. Prove each operational gate below. Neither the reported 423 tests nor old browser captures establish launch readiness.                                                                                                                                                                       |
| Eight production moderate advisories and additional development findings were recorded in October.                                                | Check fresh full and production audits in Stage 1. Reconcile by advisory and dependency path in the lockfile. No suppressed results or threshold-only fix.                                                                                                                                                                                                        |

## Delivery gates

Use one branch and PR per stage or smaller. Update [CHANGELOG](../CHANGELOG.md), decisions, Tony's steps and the evidence report on every stage. Run all existing tests, the stage checks and CI. Show the exact revision, commands, counts, redacted logs and screenshots for visible changes. A mock does not prove a provider call. Do not advance with an outstanding check. From Stage 4 also provide a working iPhone Expo Go QR preview for every stage. Use sandbox resources while waiting for account actions. Section 12 is excluded from code, stubs and gates.

0. **Plan.** Validate each checkbox and the API inventory with `node scripts/check-plan.mjs`. The Stage 0 PR targets the draft branch so its diff contains just planning work. Merge through PRs only.
1. **Baseline.** Review PR #1, carry forward the fixes by merge or reapply if conflicted. Update `package.json` and `package-lock.json` on a branch. Run clean install, current audit, lint, format, typecheck, build, unit, integration, Auth/SMTP and SQL Connect end to end tests. Require GitHub `verify` on the final revision. Check deployment effects before merging the baseline.
2. **API.** Create `worker/cloudflare.config.ts`, `worker/src/index.ts`, D1 migrations, repositories and contract tests. Bind separate D1, private R2, chat namespace, cron and limits per environment. Implement the shared API, authentication, upload, settlement and scheduled jobs. Compare every operation against local Workers and D1 including denied access. Record a 1 MB R2 round trip and checksum, a verified Monnify sandbox publish, a Resend test and a scheduled reminder. Keep per-account usage ceilings and provider alerts in [provider checks](PROVIDER_CHECKS.md).
3. **Recovery.** In `scripts/migration/` export a copy of Auth users, Data Connect tables and file metadata plus Storage objects. Preserve opaque IDs, ownership, shares, receipts, contacts, orders, consents and historical provider references. Map identity only after verified proof, revoke stale sessions. Use resumable imports, reject orphans and reconcile counts per table, file lengths, hashes and confirmed totals. Record missing source buckets explicitly. Schedule encrypted daily D1 exports with manifests to separate private R2 in `worker/src/jobs/backup.ts`. Test Time Travel and restore the exported backup into a fresh DB with matching file references. Replay erasure markers before any reads, run the API suite and prove rollback. Keep chat out of durable exports. Real migration needs separate approval.
4. **Shell.** Build `apps/expo/` with Router, React Native and react-native-web, `app.config.ts`, `eas.json`, `src/theme.ts` and `src/api.ts`. Use about eight font sizes, minimum 12 logical pixels or 0.75rem, four radii, token colours, full-width phone actions and Google's official sign-in mark. Verify the same account and data on Tony's iPhone in Expo Go, headless Android and desktop web. Capture every shell screen on each. Exercise push registration on signed development builds.
5. **Journey.** Automate `tests/maestro/` on headless Android and `tests/web/` in a browser. Publish via sandbox, share, open guest link, join, upload HEIC, reject with reason, replace, confirm an instalment, check progress and remaining reminder. Exercise nomination, links, extensions, announcements, settings, notifications and completion.
6. **Types.** Run a Gift, Support and Aso ebi journey. Check private donor identity for collector only, masked public data, category pricing, delivery export and the upgrade at 25 including concurrent orders.
7. **Chat.** Use two live clients. Check replies, likes, reconnect after hibernation, slow mode, one-way block, report visibility in admin, message removal, suspension and closure cleanup.
8. **Lifetime.** Inject a clock into `server/retention/rules.ts` and the Worker. Test deadline boundaries, objections, withdrawal, settlement, unanimous OK, 72 hour expiry, account refusal, leave, member exports, public request verification, month ends, warning 30 days before purge and six calendar months. Repeat jobs to prove idempotency.
9. **Public surfaces.** Test email and phone collisions across app and web against one waitlist with admin export. Scan UI, dynamic strings, website, email, notifications and legal output with `scripts/check-copy.mjs`. Require zero U+2013 or U+2014 characters and zero personal phone or address matches. Keep private search inputs outside Git.
10. **Release.** Build Android and iPhone with EAS in parallel. Use command-line Android SDK, headless emulator, adb and Maestro without Android Studio. Prepare listings, Data safety and App Privacy. Android goes first. Prove 12 continuously opted-in testers for 14 days and crash-free sessions, then apply for production access. Verify TestFlight installed on Tony's iPhone and iOS ready for review after Android. Verify Expo web at bondcircles.com, TLS, legacy URLs and shared data. Obtain separate approvals before submissions, spend, DNS, live keys, a small live publish payment and refund. Capture redacted settlement and refund proof.

## Requirements checklist

A tick means mapped for implementation. Feature acceptance belongs to the stage gates. Screen filenames are relative to `apps/expo/app/` unless qualified. The table after each screen names D1 storage or the explicit static surface, then the API operation, then the observable result. All relative API paths start with `/api/v1`. `C` expands to `/circles/{id}`. Each resource has a matching module in `worker/src/routes/` and a D1 repository under `worker/src/repositories/`, with tables in `worker/migrations/`. Worker modules own access checks. The app cannot obtain raw records then apply privacy locally.

### 5. Geography, money and roles

- [x] **5.1** create/index.tsx | users, circles, fee_attempts | POST /circles, C/activation | Only creators in Nigeria create and pay in NGN. Enforce server-side at draft and publish. Use declared residence and trusted request country signal together, handle uncertain location without issuing a fee.
- [x] **5.2** auth/contact.tsx and invite/new.tsx | users, invitations | PATCH /profile, POST C/invitations | Country picker, validated E.164 and email work globally. Test a non-Nigerian guest and a local user.
- [x] **5.3** create/index.tsx | users | POST /circles | A creator abroad sees guidance to ask someone in Nigeria to create and pay. Joining remains available.
- [x] **5.4** circles/Pay.tsx | collection_accounts, receipts | GET C/balance | Show the collector's naira details to members abroad. Transfers happen outside the app. No currency exchange.
- [x] **5.5** settings/currency.tsx and components/Convert.tsx | preferences, fx_quotes | PATCH /profile, GET /estimates | Show naira everywhere. Convert displays a dated estimate in the chosen personal currency. No quote means unavailable. Never mutate shares, ledger or bars.
- [x] **5.6** invite/[token].tsx | memberships, fee_attempts | POST /invitations/{token}/respond | Joining never creates a BondCircle fee. Only the creator can pay for that circle.
- [x] **5.7** dashboard.tsx | circles, memberships, collectors | GET /circles | Multiple circles per user in any role. Scope permission checks by circle and principal.

### 6. Accounts and onboarding

- [x] **6.1** \_layout.tsx | local session | GET /me | Show only the logo during initial loading, no timer. Returning users go straight to their destination.
- [x] **6.2** welcome.tsx | local intent | local navigation | One warm line, Create a circle and I have an invite. No slides.
- [x] **6.3** auth/sign-in.tsx | accounts, sessions, verifications | POST /auth/email-otp/request and /verify, GET /auth/google | Google or a six digit Resend code. Collect phone as contact only. No SMS dependency.
- [x] **6.4** auth/consent.tsx and settings/privacy.tsx | consent_events, preferences | POST /auth/legal, PATCH /notifications/preferences | Block account creation without Terms and Privacy acceptance, including Google callbacks. Marketing starts unticked and is revocable. Check at send time. Circle service announcements ignore marketing status.
- [x] **6.5** auth/photo.tsx | users, uploads | POST /uploads, POST /profile/photo | Immediately after verification take or choose a photo and crop it. Require the saved photo on both create and join, including returning incomplete profiles.
- [x] **6.6** auth/contact.tsx and donate/[token].tsx | users, donors | POST /invitations/{token}/respond, POST /donations/{token} | Require email on every type, including gifts and non-member donations.
- [x] **6.7** src/api.ts in apps/expo | users, accounts, sessions | GET /me and /circles | One identity and data set across iPhone, Android and web. Test sign-out, session expiry and revocation.
- [x] **6.8** dashboard.tsx | memberships, invitations, circles | GET /circles and /invitations | Replace the six collections in components/dashboard/DashboardHome.tsx with Active, Invites and Past. Handle empty and paged results.
- [x] **6.9** \_layout.tsx and welcome.tsx | public/brand, public/images/onboarding, public/illustrations | static assets | Match existing logo, splash and illustration hashes. Adjust layout, spacing and contrast only. No new artwork.

### 6I. Invited members

- [x] **6I.1** invite/[token].tsx | invitations, circles, memberships | GET /invitations/{token} | Scrollable guest preview shows cover, inviter, purpose, assigned share or current calculation, deadline and count. Revalidate an estimate before join.
- [x] **6I.2** invite/[token].tsx | invitations | GET /invitations/{token} | Allowlist guest fields. Withhold other payments, receipts and bank details, including nested payloads and image routes. Refuse expired or revoked tokens.
- [x] **6I.3** invite/[token].tsx | local layout | local navigation | Sticky Join the circle stays visible above the safe area. Reserve scroll padding and test large text.
- [x] **6I.4** auth/resume.tsx | invitations, memberships, consent_events | POST /invitations/{token}/respond | Keep the token through sign-in, name, photo and consent. Return to the joined circle or approval state. Retrying cannot duplicate a membership.
- [x] **6I.5** invite/[token].tsx and app.config.ts | public/.well-known | GET /.well-known/assetlinks.json and /.well-known/apple-app-site-association | Verify signing identities, Android App Links and iOS Universal Links with installed apps, then web fallback on uninstall.

### 7P. Build and publish

- [x] **7P.1** create/[step].tsx | circles, drafts, collection_accounts | POST /circles, PATCH C/draft | Four steps cover type and purpose, amount and split, collector and bank, review and publish. Autosave versioned drafts with sensible defaults and resume after interruption.
- [x] **7P.2** create/invite.tsx | drafts, invitations | POST C/invitations | Unlimited free invitations while building. Remove initial plan fields from all three forms including components/gift-circles/GiftCircleForm.tsx. An invitation cannot bypass activation or capacity.
- [x] **7P.3** create/publish.tsx | fee_quotes, fee_attempts | POST C/quote, C/activation, C/activation/verify | Only Publish opens the sheet. Show one recommended tier by count, amount, extra months and one Monnify Pay action. Bind price, draft version, creator and currency on the server.
- [x] **7P.4** create/publish.tsx and pricing.tsx | fee_rules | GET /pricing | No free tier or trial. Remove eligibility and all offers in server/pricing/entitlements.ts, forms, pricing pages, README, PRD and product copy. Check stale clients cannot activate for zero.
- [x] **7P.5** create/share.tsx | circles, invitations | POST C/invitations | After verified activation land on prominent WhatsApp and Copy link actions. Join approval defaults off.
- [x] **7P.6** create/cover.tsx and circles/[id].tsx | circles, uploads | PATCH C/draft, GET C | Show the cover at the top. Require an invitation card or poster for aso ebi, allow Gift and Support to omit it.

### 7F. One publish fee per circle

- [x] **7F.1** create/publish.tsx | fee_rules, fee_quotes | POST C/quote | Support up to 10, 30 and 100 costs ₦1,000, ₦2,500 and ₦5,000 respectively.
- [x] **7F.2** create/publish.tsx | fee_rules, fee_quotes | POST C/quote | Gift for the same limits costs ₦1,500, ₦3,500 and ₦7,500. Test counts 1, 10, 11, 30, 31, 100 and refusal of 101 for both types.
- [x] **7F.3** ceremony/upgrade.tsx | ceremonies, orders, fee_attempts | POST C/upgrade | Typical costs ₦10,000 through 25 buyers combined across categories. Large costs ₦25,000 above 25. Accept order 25, pause further orders and require the creator's verified ₦15,000 difference exactly once.

### 7T. Contribution clock

- [x] **7T.1** create/deadline.tsx | circles, fee_attempts | POST C/activation | Start the first 30 days at publishing, never at draft creation. Use server instants, display dates in Lagos time.
- [x] **7T.2** create/publish.tsx | fee_quotes | POST C/quote | For a future deadline use max(0, ceil((deadline minus publish time) / 30 days) minus 1). Include extra blocks at publish, retest stale quotes and boundaries at 30 and 31 days.
- [x] **7T.3** circles/extend.tsx | fee_rules, extensions | POST C/extensions | Each extra block costs 20% of the current fee. Support ₦200, ₦500, ₦1,000. Gift ₦300, ₦700, ₦1,500. Aso ebi ₦2,000 or ₦5,000. Six 30 day typical blocks cost ₦20,000.
- [x] **7T.4** circles/deadline.tsx | circles, extensions | POST C/lifecycle or C/extensions | On expiry below target, freeze contributions and offer the creator paid extension or close with funds collected. A failed checkout leaves the deadline unchanged.

### 7M. Money and balance sheet

- [x] **7M.1** create/collector.tsx | collectors, collection_accounts | POST C/collector | Creator enters bank details, collects or uses Nominate collector for any member. Collection rights never transfer ownership. Aso ebi pays its creator.
- [x] **7M.2** circles/Pay.tsx | pledges, receipts, uploads | POST C/receipts | Pay the collector outside the app once or in instalments. Bind each receipt to its payer and amount. Pending submissions do not reduce the balance.
- [x] **7M.3** circles/Member.tsx | receipts, device_registrations, outbox | GET C/receipts, POST /devices/push-token | While pending show a glowing red Receipt uploaded label with accessible text. Push once per distinct away creator or collector. “Someone has made a payment. Log in to check.”
- [x] **7M.4** circles/review.tsx | receipts, receipt_reviews | POST C/receipts/{receiptId}/review | Only the current collector may confirm or reject. Require a short rejection reason, show it to the payer and accept a new upload. Refuse duplicate transitions.
- [x] **7M.5** circles/Balance.tsx | memberships, receipts | GET C/balance | Sum confirmed amounts only, compute outstanding and cap progress at 100%. Test concurrent confirmations, duplicate delivery and rejected instalments.
- [x] **7M.6** circles/Balance.tsx | memberships, receipts, donors, support_settings | GET C/balance | Every member sees who paid, total and outstanding within Support privacy rules. Deny outsiders. Omit private contact and receipt data from summaries.
- [x] **7M.7** notifications.tsx | milestones, outbox | GET /notifications | On first crossing the target notify every member once. Retrying a review cannot repeat the event.

### 7V. Circle view

- [x] **7V.1** circles/[id].tsx | circles, uploads | GET C | Place the cover first with a tidy fallback when optional.
- [x] **7V.2** circles/Ring.tsx | memberships, users | GET C/members | Creator at twelve o'clock, members around the circle. Provide accessible names and a scrollable list for large groups.
- [x] **7V.3** circles/Ring.tsx | circles, uploads | GET C | Gift or goal in the centre, amount underneath if visible.
- [x] **7V.4** circles/Member.tsx | memberships, receipts | GET C/balance | Name, photo, share and confirmed progress per member up to 100%, respecting hidden values.
- [x] **7V.5** circles/Pay.tsx | collection_accounts, memberships, receipts | GET C/balance, POST C/receipts | Show own share, bank copy action, upload prompt and review status.
- [x] **7V.6** circles/Tasks.tsx | memberships, receipts | GET C/tasks | Creator sees pending reviews and unpaid counts. Route actual reviews to the collector.

### 7R. Receipt images

- [x] **7R.1** apps/expo/src/images.ts | upload_intents, uploads | POST /uploads and /uploads/{id}/complete | Handle iPhone HEIC and other camera or gallery photos on device. Correct orientation, strip metadata, encode JPEG with long side about 1,600 to 2,000 px, aiming below 1 MB. Use local browser decoding fallback and retry compression without a size error. Check receipt text visually. Authorise a short lived signed PUT to a private temporary R2 key with size and rate bounds. Verify bytes, then promote once to an immutable private key.

### 7N. Settings and reminders

- [x] **7N.1** circles/settings.tsx | circle_settings, member_preferences | PATCH C/settings and C/notifications/mute | Per-circle notifications, reminders and slow mode remain separate from personal settings.
- [x] **7N.2** circles/reminders.tsx | reminder_rules, jobs | PATCH C/reminders | Creator can change or disable the two default reminders at three days before and on deadline day. Reschedule after extensions.
- [x] **7N.3** notifications.tsx | memberships, receipts, outbox | scheduled deadlines | Recompute remaining share immediately before sending. A ₦100,000 share with ₦70,000 confirmed asks for ₦30,000.
- [x] **7N.4** notifications.tsx | receipts, memberships | scheduled deadlines | Skip fully paid members and recheck before retrying. Never send a zero balance reminder.
- [x] **7N.5** notifications.tsx | notifications, device_registrations, outbox | GET /notifications | Deliver by push and in-app notice, plus configured reminder email through Resend. Deduplicate by circle, recipient, deadline, offset and channel. Retry failed channels independently.

### 7A. Announcements

- [x] **7A.1** circles/announce.tsx and features/announcements/index.ts | announcements, comments, outbox | POST C/announcements | Creator sends title and body with pinned, important and comments switches. Show member pop-ups and push to closed apps. Service messages do not depend on promotions.

### 7C. Chat and moderation

- [x] **7C.1** circles/chat.tsx and worker/src/CircleChat.ts | object SQLite messages, D1 memberships | WS C/chat | One hibernating Durable Object per circle. Validate membership and suspension on open, wake and mutation. Text only, no media.
- [x] **7C.2** circles/chat.tsx | object likes, messages.reply_to | WS C/chat | Toggle one like per user and quote an accessible message. Hide quotes to removed or blocked content.
- [x] **7C.3** circles/settings.tsx | circle_settings, object sender_times | PATCH C/settings, WS C/chat | Slow mode defaults off. Only creator enables it. Persist the per-member interval of a few seconds across reconnects.
- [x] **7C.4** circles/Member.tsx | chat_blocks | PUT or DELETE C/chat/blocks/{userId} | From a profile block any member including creator. Filter only the blocker's chat, including history. Preserve membership, payments, progress and receipts.
- [x] **7C.5** circles/chat.tsx and owner/reports.tsx | message_reports, users, moderation_actions | POST C/chat/reports, GET /owner/reports, POST /owner/actions | Long press to report. Extend components/owner/OwnerDashboard.tsx for admin queue, removal and suspension. Revoke sessions and sockets, restrict admin access and record decisions.
- [x] **7C.6** circles/chat.tsx | object storage, message_reports | POST C/lifecycle | Close sockets, erase chat, quotes, likes and report content on closure or deletion. Reconnecting cannot recreate closed chat.

### 7L. Lifetime and deletion

- [x] **7L.1** circles/settings.tsx | circles.creator_id | PATCH C/settings | Immutable creator across all updates, including collector changes, leave and owner tools.
- [x] **7L.2** settings/delete.tsx | circles, users | DELETE /me | Refuse if any creator-owned circle remains, including drafts, closed and awaiting deletion. Explain which circle is holding it up.
- [x] **7L.3** circles/delete.tsx | deletion_requests, deletion_votes, outbox | POST C/deletion and C/deletion/ok | Creator starts a 72 hour countdown. Notify every member with OK. At unanimity or timeout purge all circle data and files, preserving accounts. Check active objections inside the final write.
- [x] **7L.4** circles/delete.tsx | deletion_objections | POST C/deletion/objections, PATCH C/deletion/objections/{id} | I object stops deletion even past expiry. Require each objection settled by creator or withdrawn by its author before rechecking all conditions.
- [x] **7L.5** circles/export.tsx | receipts, uploads, export_jobs | GET C/receipts/export | Before deletion let the creator download all receipts via a protected short lived archive. Redact identifying details from anonymous donor copies for anyone except collector.
- [x] **7L.6** circles/settings.tsx | memberships, collectors | POST C/leave | Members leave themselves. Revoke circle access immediately. Preserve confirmed accounting and return collection duties to creator if needed.
- [x] **7L.7** settings/delete.tsx and delete-account.web.tsx | privacy_requests, users, sessions, uploads | DELETE /me, POST /account/privacy-requests | Delete my account erases personal data, sessions and device tokens after reauthentication and ownership checks. Public web intake verifies identity, uses the same rules and tracks actual fulfilment.

### 7D. Retention

- [x] **7D.1** circles/history.tsx and server/retention/rules.ts | circles, receipts, orders, uploads | scheduled retention | Clear balance sheets, receipts and order lists six calendar months after close. Clamp to month end. Apply the same deadline to related exports.
- [x] **7D.2** circles/export.tsx | retention_events, outbox | GET /account/export | Warn members via email and push exactly 30 days before clearing, about month five. Offer authenticated, own-record downloads.
- [x] **7D.3** circles/history.tsx | deletion_requests, object storage, uploads | POST C/lifecycle | Erase chat on close. A final deletion triggers immediate full clearance without the closed-circle wait. Invalidate access and retry failed object cleanup.
- [x] **7D.4** worker/src/jobs/retention.ts | jobs, erasure_log | scheduled retention | Port app/api/jobs/retention/route.ts to Cron Triggers. Enumerate all pages before acting and preserve shared references. Test the 102nd receipt and invitation. Apply erasures to recovery before returning data to service.

### 8G. Gift

- [x] **8G.1** create/gift.tsx and server/circles/gift.ts | gift_details, memberships, uploads | POST /circles/gift, PATCH C/draft | Wizard collects title, target, deadline, member capacity, description, gift image, payment account, equal or custom split and creator amount. Validate exact sum and retain earlier shares.

### 8S. Support

- [x] **8S.1** create/support.tsx | support_details | POST /circles/support | Allow burial, medical, emergency, charity, community and family needs, including committees of friends.
- [x] **8S.2** invite/[token].tsx | memberships, pledges | POST /invitations/{token}/respond and C/support/pledge | Default to invited members joining and contributing. Public giving is off.
- [x] **8S.3** donate/[token].tsx | donation_links, donors, receipts | POST C/donation-link, POST /donations/{token} | Creator enables a revocable link. Require name, international phone, email, amount sent and receipt without joining. Confirmed donations enter the balance sheet.
- [x] **8S.4** donate/[token].tsx and circles/review.tsx | donors, receipts | GET C/balance and C/receipts | Anonymous appears everywhere except private collector review, including for a separate creator and in exports, notices and activity. Keep raw receipt identity private.
- [x] **8S.5** circles/privacy.tsx and server/circles/support.ts | support_settings | PATCH C/settings | Respect private beneficiary, hidden target, hidden confirmed total, hidden individual amounts and optional join approval across summaries, detail and exports. Keep hidden totals null.

### 8A. Aso ebi

- [x] **8A.1** create/ceremony.tsx | circles, ceremonies | POST /circles/aso-ebi | One circle and publish fee per ceremony. Introduction and white wedding can be separate.
- [x] **8A.2** create/categories.tsx | categories | PUT C/categories | Named family, friend or guest groups each have their own price.
- [x] **8A.3** create/fabrics.tsx | fabrics, yard_prices, uploads | PUT C/categories/{categoryId}/fabrics | Multiple fabric photos and individual prices for options such as 3, 6, 12 and 15 yards. Store an immutable selected price at order time.
- [x] **8A.4** ceremony/category.tsx | categories, category_gifts | GET C/categories | Optional buyer gift per category. Omit the whole section when absent.
- [x] **8A.5** ceremony/interest.tsx | invitations, interests, categories | POST C/invitations and C/interest | Invite into a category. Show that category, let buyers mark interest and toggle fabric and yard choice. Reject cross-category IDs.
- [x] **8A.6** ceremony/order.tsx and ceremony/dispatch.tsx | orders, order_contacts | POST C/orders, GET C/orders/export | Require buyer name, delivery address, phone and email. One creator-only dispatch list with safe CSV export.
- [x] **8A.7** create/deadline.tsx | ceremonies, orders | POST C/orders | Enforce creator's order deadline at write time, including stale clients.
- [x] **8A.8** ceremony/dispatch.tsx | collection_accounts, orders | POST C/aso-ebi/fulfilment | Buyers pay creator directly, outside the app. Creator handles dispatch and gifts. BondCircle only records status.
- [x] **8A.9** create/cover.tsx | ceremonies, uploads | POST C/activation | Require a verified event poster or invitation image before publishing.
- [x] **8A.10** ceremony/upgrade.tsx | ceremonies, orders, extensions | POST C/upgrade and C/extensions | Apply 7F.3 and 7T to the whole ceremony. Count orders atomically across categories. Interest alone cannot trigger the upgrade.

### 9. Marketplace and web

- [x] **9.1** marketplace.tsx | static copy | local navigation | Coming soon tab explains fabric and gift vendors, planning celebrations, choosing products for a circle gift and first access for early signups. Only the waitlist is active.
- [x] **9.2** components/VendorForm.tsx | vendor_waitlist, vendor_consents | POST /vendors/waitlist | Business name, contact name, phone, email, fabrics or gifts or both, city, optional Instagram or WhatsApp link and RC number, required consent to be contacted.
- [x] **9.3** vendors.web.tsx and owner/vendors.tsx | vendor_waitlist, vendor_contacts | POST /vendors/waitlist, GET /owner/vendors and /owner/vendors/export | Share copy, form and storage. Unique normalised E.164 and email keys, merge on either within a transaction. Preserve consent history when one submission bridges two rows. Test concurrent submissions and protected CSV.
- [x] **9.4** index.web.tsx | fee_rules, static links | GET /pricing | At bondcircles.com show hero, Gift, Aso ebi and Support walkthroughs, exact fees, “We never hold your money”, FAQ, app links, legal links and support@bondcircles.com and info@bondcircles.com.

### 10. Legal, privacy and stores

- [x] **10.1** components/legal/legalDocuments.ts and legal/[document].tsx | legal_versions | GET /terms and /privacy | Rewrite both for identity, fees, external transfers, support privacy, receipts, chat, processors, orders, retention, exports, complaints and deletion. Remove personal contacts. Use both business inboxes. Mark registered name, RC number, effective date, minimum age and dispute venue until Tony supplies them.
- [x] **10.2** auth/consent.tsx | consent_events | POST /auth/legal | Record versions, purpose and time separately for required terms and privacy, optional marketing and vendor contact. Test refusal, withdrawal and service delivery.
- [x] **10.3** docs/release/store-privacy.md | users, uploads, order_contacts, messages, donors, device_registrations | Play Data safety and Apple App Privacy | Match actual name, email, phone, photos, delivery address, receipt images, chat and donor data. Inspect bank details, identifiers, push, diagnostics and SDK transfers for purpose, sharing, linking and deletion before submission.
- [x] **10.4** settings/delete.tsx and delete-account.web.tsx | privacy_requests | DELETE /me, POST /account/privacy-requests | Test both paths in 7L and link the public request page in the Play listing.
- [x] **10.5** circles/chat.tsx and owner/reports.tsx | message_reports, chat_blocks | POST C/chat/reports and PUT C/chat/blocks/{userId} | Verify report, block, abuse prevention, moderation action and visible support contact for user generated content.
- [x] **10.6** docs/TONYS_STEPS.md | private DPIA, rolling processing count | NDPC registration portal | Record pre-launch impact assessment and registration when over 200 people in six months. Include non-account donors and assess earlier qualifying triggers. Keep signed records out of Git.

## Review findings and platform constraints

- PR #1 computes shares before commit in `server/repositories/invitations.ts`. Capacity can increase after calculation while the lower-bound guards in `dataconnect/bondcircle/queries.gql` still pass. Test the interleaving on accept and approval. For a target of 3,000 with 1,000 assigned and capacity changing from 3 to 10, the next amount is 223 instead of 1,000. Guard exact capacity and refresh stale computations.
- `server/repositories/contributions.ts` writes absolute totals from reads. Guard the pending state and recompute or increment atomically. Include circle ID in `server/repositories/notifications.ts` deadline deduplication so two circles with the same deadline reach the same user. Test both races with separate sessions.
- Keep the October authorisation checks in `server/auth/`, `server/permissions/` and `server/uploads/private-access.ts`. Never fall back to cookies on invalid bearer. Protect mutations against CSRF, deny suspended users, require legal evidence, use private no-store responses and generic errors. Preserve all nine lifecycle values and roles, collection assignment separately, deterministic cursor pagination, case-sensitive opaque IDs, exact payment references, null Support totals, shared five-attempt OTP budgets, atomic proof consumption, millisecond expiry, throttled message-only responses, device ownership and removal. Retest long histories including 401 comments, 401 announcements and 201 reports.
- Checked 15 December 2026. [Expo Go](https://expo.dev/go) lists SDK 58. [EAS pricing](https://expo.dev/pricing) lists 15 Android and 15 iOS builds on Free, low priority, with Starter at USD 19 monthly plus usage. Recheck the device SDK, free balance and job limits before builds. QR previews support fast UI feedback and email sign-in. [Expo development builds](https://docs.expo.dev/develop/development-builds/faq/) and [OAuth](https://docs.expo.dev/guides/authentication/) explain why custom splash, remote push, signed links and Google redirects need additional native builds. An Expo Go screenshot cannot certify those capabilities.
- [Google Play payments](https://support.google.com/googleplay/android-developer/answer/9858738) sections 2 to 4 and [Apple review](https://developer.apple.com/app-store/review/guidelines/) sections 3.1.1 and 3.1.3 govern purchases of digital functionality. Publishing, extensions and upgrades unlock features, unlike member transfers. Nigeria is absent from [Google's user choice billing list](https://support.google.com/googleplay/android-developer/answer/13821247). Keep Monnify in sandbox, verify a permitted native path before release and report if the stores require a change. External links alone do not establish eligibility. Check Apple 4.8 for private email login equivalence with Google, 1.2 for moderation and 5.1.1 for deletion. No implicit payment or login provider switch.
- The six month product rule uses calendar months. Verify applicability and any overriding duties with the [NDPC GAID, article 49](https://ndpc.gov.ng/wp-content/uploads/2025/03/NDP-ACT-GAID-2025-MARCH-20TH.pdf#page=54) and [registration guidance](https://ndpc.gov.ng/wp-content/uploads/2025/03/Updated-Guidance-Notice-on-Registtration-2024.pdf). Review anonymous receipt redaction before creator downloads. Payee identity can appear inside an image. Restrict originals to authorised parties.

## Route inventory

Each line is the existing method set and relative path under `app/api/`, followed by the target module under `worker/src/`. Source paths end in `/route.ts`. Keep the public `/api/v1` prefix. Move unversioned handlers under that prefix preserving suffixes and verbs unless a line describes replacement. Use aliases to the same handler for web callers during transition. Convert bracket names to request parameters. Keep existing versioned callers working. Extend [OpenAPI](openapi.yaml) with every addition above and test generated contract fixtures against the Worker. Job entry points are internal. Provider callbacks require raw-body signature checks.

```text
GET account/export -> routes/account.ts
GET,POST account/privacy-requests -> routes/account.ts
GET auth/csrf -> routes/auth.ts
POST auth/email-otp/request -> routes/auth.ts shared v1 request
POST auth/email-otp/verify -> routes/auth.ts shared v1 verify
POST auth/legal -> routes/auth.ts
GET,POST,DELETE auth/session -> routes/auth.ts Better Auth session exchange
POST circles/[circleId]/activation -> routes/fees.ts
POST circles/[circleId]/activation/verify -> routes/fees.ts
PATCH,DELETE circles/[circleId]/announcements/[announcementId] -> routes/announcements.ts
POST circles/[circleId]/announcements -> routes/announcements.ts
GET circles/[circleId]/aso-ebi-image -> routes/uploads.ts
POST circles/[circleId]/aso-ebi/fulfilment -> routes/orders.ts
POST circles/[circleId]/aso-ebi/tier -> routes/categories.ts category selection
POST circles/[circleId]/comments/[commentId]/moderate -> routes/comments.ts
POST circles/[circleId]/comments/[commentId]/report -> routes/comments.ts
DELETE circles/[circleId]/comments/[commentId] -> routes/comments.ts
POST circles/[circleId]/comments -> routes/comments.ts
PATCH circles/[circleId]/comments/settings -> routes/comments.ts
GET circles/[circleId]/gift-image -> routes/uploads.ts
PATCH circles/[circleId]/invitations/[invitationId] -> routes/invitations.ts
GET,POST circles/[circleId]/invitations -> routes/invitations.ts
POST circles/[circleId]/lifecycle -> routes/lifecycle.ts
POST circles/[circleId]/members -> routes/members.ts
PATCH circles/[circleId]/notifications/mute -> routes/notifications.ts
GET circles/[circleId]/receipts/[receiptId]/image -> routes/uploads.ts
POST circles/[circleId]/receipts/[receiptId]/review -> routes/receipts.ts
GET,POST circles/[circleId]/receipts -> routes/receipts.ts
POST circles/[circleId]/reminders -> routes/reminders.ts
GET circles/[circleId]/support-image -> routes/uploads.ts
POST circles/[circleId]/support/complete -> routes/support.ts
POST circles/[circleId]/support/pledge -> routes/support.ts
POST circles/[circleId]/support/updates -> routes/support.ts
POST circles/[circleId]/upgrade -> routes/fees.ts ceremony only
POST circles/aso-ebi -> routes/ceremonies.ts
POST circles/gift -> routes/gift.ts
POST circles/support -> routes/support.ts
GET health -> routes/health.ts
POST invitations/[token]/respond -> routes/invitations.ts
GET jobs/notifications/deadlines -> jobs/deadlines.ts scheduled
GET jobs/retention -> jobs/retention.ts scheduled
PATCH notifications/[notificationId] -> routes/notifications.ts
PATCH notifications/preferences -> routes/notifications.ts
POST notifications/read-all -> routes/notifications.ts
POST owner/actions -> routes/owner.ts
POST owner/export -> routes/owner.ts
POST owner/privacy-requests -> routes/owner.ts
POST owner/user-search -> routes/owner.ts
POST payments/paystack/webhook -> routes/fees.ts replace with payments/monnify/webhook
POST profile/photo -> routes/profile.ts
PATCH profile -> routes/profile.ts
GET users/[userId]/profile-image -> routes/uploads.ts
POST v1/auth/email-otp/request -> routes/auth.ts
POST v1/auth/email-otp/verify -> routes/auth.ts
GET v1/circles/[id] -> routes/circles.ts
GET v1/circles -> routes/circles.ts
POST,DELETE v1/devices/push-token -> routes/devices.ts
GET v1/me -> routes/profile.ts
```

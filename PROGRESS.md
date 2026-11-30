# Progress Log

Status legend: ✅ done and tested · 🟡 partial · ⬜ not started. "Tested" means covered by the automated suite (`npm test`) against a real PostgreSQL 16 database. **Nothing here is production-ready.** No live integration with any payment provider, EMM, or app store has been performed.

## 2026-11-03 — Session 1

Starting point: an empty repository (no commits, no files).

### Phase 0 — Architecture ✅
- Product requirements: `docs/PRD.md`
- Gap analysis against every spec section: `docs/GAP_ANALYSIS.md`
- Architecture and ADRs: `docs/ARCHITECTURE.md`
- ERD (implemented and planned): `docs/ERD.md`
- Ledger specification with journal examples: `docs/LEDGER.md`
- API contracts (implemented and planned): `docs/API.md`
- Permissions matrix: `docs/PERMISSIONS.md`
- Threat model: `docs/THREAT_MODEL.md`
- Milestone backlog with acceptance criteria: `docs/BACKLOG.md`
- Deployment guide: `docs/DEPLOYMENT.md`
- Decisions register / risk register: `DECISIONS.md`, `RISKS.md`

### Phase 1 — Foundation 🟡
| Item | Status | Evidence |
|---|---|---|
| Monorepo, TypeScript strict, npm workspaces | ✅ | `package.json`, `tsconfig.base.json` |
| Forward-only checksummed SQL migrations | ✅ | `apps/api/src/db/migrate.ts`; re-run is a no-op |
| Organizations (tenants), users, roles, permissions, memberships | ✅ | migration 0001; `tenancy.test.ts` |
| Login, opaque sessions, logout, lockout | ✅ | `auth.test.ts` |
| TOTP MFA (encrypted secret, replay-protected), MFA required for finance/platform permissions | ✅ | `auth.test.ts` |
| Server-side RBAC + tenant isolation (app checks + composite FKs) | ✅ | `tenancy.test.ts` |
| Hash-chained immutable audit log | ✅ | `tenancy.test.ts` |
| Fleets, vehicles, drivers registry | ✅ | `tenancy.test.ts`, `devices.test.ts` |
| Device enrollment (one-time codes), Ed25519 signed requests, nonce replay and clock-skew protection | ✅ | `devices.test.ts` |
| Heartbeat (app version, storage, connectivity, last sync), remote commands (suspend/resume/refresh/purge) with ack | ✅ | `devices.test.ts` |
| Device ↔ vehicle assignment, one at a time (DB exclusion constraint) | ✅ | `devices.test.ts` |
| Admin console shell (sign-in, MFA, orgs, trial balance, rules, audit) | 🟡 | `apps/api/public/index.html`; read-only views; not browser-tested |
| CI (typecheck, tests with Postgres service, dependency audit) | ✅ | `.github/workflows/ci.yml` (not yet run on GitHub) |
| Observability | 🟡 | Structured logs with request IDs and secret redaction, `/healthz`, `/readyz`. No metrics/tracing yet. |
| Support impersonation | 🟡 | Schema and enforcement (privileged permissions are blocked while impersonating); start/stop endpoints not built. |
| Account unlock, password reset, invitation emails | ⬜ | |

### Pulled forward from Phase 3/4 (see D-023)
| Item | Status | Evidence |
|---|---|---|
| `@rmn/finance-core`: exact money, waterfall, split rules, party split, hybrid creator pool, driver pool, proportional reversal | ✅ | 28 tests including 1,000-run property tests |
| Double-entry ledger: chart of accounts, immutable entries, deferred balance check, periods, idempotency, reversals | ✅ | `ledger.test.ts` |
| Manual entries and reversals with dual approval (separation of duties) | ✅ | `ledger.test.ts` |
| Versioned revenue rules, two-approver governance, overlap prevention, frozen history | ✅ | `revenue.test.ts` |
| Allocation batches posted to the ledger (5/60/35, 5/0/95, 15/10/75, 15/0/85), funding check, idempotency, concurrency | ✅ | `revenue.test.ts` |
| Trial balance, payables from ledger | ✅ | `revenue.test.ts` |
| Refund/chargeback reversal **posting** of allocations | 🟡 | Math implemented and property-tested (`proportionalReversal`); API and ledger posting not built |
| Payouts, Stripe Billing subscription, Stripe Connect, webhooks inbox | ⬜ | Blocked on D-026 / D-010 |
| P&L, balance sheet, cash flow, CSV/PDF statements | ⬜ | |

### Test totals
- `@rmn/finance-core`: 28 passed
- `@rmn/api`: 38 passed (real PostgreSQL)

## 2026-11-03 — Session 2: playback event pipeline (M2.6) ✅

Goal: earnings must come from verified tablet data, not from numbers a caller submits.

| Item | Status | Evidence |
|---|---|---|
| Signed event batch ingestion, (device, eventId) dedupe, per-event rejection, clock-drift correction | ✅ | `pipeline.test.ts` |
| Append-only raw event store (immutable) | ✅ | `pipeline.test.ts` |
| Device status history (status at event time) | ✅ | `pipeline.test.ts` |
| `VALIDATION_POLICY_V1`: qualified views, muted handling, verified watch time, anti-idle active time | ✅ | `policy.test.ts` (8 tests) |
| Validator: campaign/creative/video approval, campaign window, assignment, overlaps, impossible durations, duplicate clicks, per-tablet hourly rate cap, daily active cap, offline and late holds | ✅ | `pipeline.test.ts` |
| Human review of held events (once, named reviewer, note; late events cannot be approved into allocated windows) | ✅ | `pipeline.test.ts` |
| Allocation of a campaign window from VALID events only: creator-content vs. standalone batches, non-overlapping windows, settle delay, blocked by pending or held events | ✅ | `pipeline.test.ts` |
| Campaign delivery metrics (impressions, qualified views, completions, skips, CTR, invalid/held counts) | ✅ | `pipeline.test.ts` |
| Validator job script | ✅ | `npm run jobs:validate-events -w @rmn/api` |
| Minimal campaigns/creatives/videos tables (records created via SQL; management API is M2.4/M2.7) | 🟡 | migration 0005 |

Known gap: the manual `POST /v1/finance/allocations` endpoint still accepts caller-supplied metrics (kept for commissions and back-office adjustments). Before go-live, restrict AD allocations to the event-derived path, or put the manual path behind dual approval.

Test totals: finance-core 28, API 56 (all passing against PostgreSQL 16).

## 2026-11-03 — Session 3: refunds, chargebacks and credits (M3.4) ✅

| Item | Status | Evidence |
|---|---|---|
| Reversal requests against posted allocation batches (REFUND → 2600, CHARGEBACK → 1010 with processor, CREDIT → funding account) | ✅ | `reversals.test.ts` |
| Proportional spread over all batch lines via largest remainder; cumulative cap per line (code + DB trigger) | ✅ | `reversals.test.ts` |
| Already-paid recipient shares → 1200 clawback receivable (D-021) | ✅ | `reversals.test.ts` |
| Dual approval (requester ≠ approver), idempotent, fully reversed lines marked REVERSED | ✅ | `reversals.test.ts` |
| Generic journal reversal of allocation entries blocked | ✅ | `reversals.test.ts` |
| Batch detail shows per-line reversed amounts and reversal history | ✅ | `reversals.test.ts` |

Spec invariant 9 (refunds/chargebacks produce balanced reversals and valid liability updates) is now covered. Test totals: finance-core 28, API 62.

## 2026-11-03 — Session 4: campaign management, review, and tablet playlist (M2.4 / M2.5 API / M2.7) 🟡

| Item | Status | Evidence |
|---|---|---|
| Advertiser self-registration (rate-limited) creating an isolated advertiser tenant | ✅ | `campaigns.test.ts` |
| Campaign API: create/edit drafts, submit, pause, resume, end; status machine in the DB | ✅ | `campaigns.test.ts` |
| Billing and delivery terms frozen after submission; only shortening allowed (DB trigger) | ✅ | `campaigns.test.ts` |
| Creatives: video (duration + media), display (media), word/text banners (headline); approved creatives immutable | ✅ | `campaigns.test.ts` |
| Restricted product categories refused; https-only destinations; IANA time zones | ✅ | `campaigns.test.ts` |
| Moderator role and review queue; every pending creative must be decided; reviewers can't approve their own org | ✅ | `campaigns.test.ts` |
| Scheduling (dayparts in campaign time zone, overnight windows), market targeting, frequency caps, priority, skip delay | ✅ | `schedule.test.ts`, `campaigns.test.ts` |
| Signed tablet playlist: only approved, funded, in-market, in-schedule ads; approved content; signed expiring media URLs | ✅ | `campaigns.test.ts` |
| Validator enforces schedule, market and frequency cap (out-of-terms plays never billed) | ✅ | `campaigns.test.ts` |
| Advertiser metrics and ledger-backed balance (tenant-scoped) | ✅ | `campaigns.test.ts` |
| Console views: advertiser Campaigns, moderator Review queue | 🟡 | Browser-checked at 390 px (Campaigns view, permission refusal); review approve buttons not browser-tested |
| Media upload/transcode, per-campaign budgets, geofences, invoices | ⬜ | M2.1, M2.4 remainder, Phase 3 |

Test totals: finance-core 28, API 72 (all passing).

## 2026-11-03 — Session 5: media upload, moderation and rights (M2.1–M2.3) ✅

| Item | Status | Evidence |
|---|---|---|
| Resumable chunked uploads (Content-Range, resume offset), declared size + SHA-256 verified, file type from magic bytes | ✅ | `media.test.ts` |
| ffprobe/ffmpeg processing: limits, H.264/AAC 720p faststart rendition, thumbnail, ≤30 sampled frames, 16 kHz audio | ✅ | `media.test.ts` (real ffmpeg) |
| AI pre-screen via provider interface + deterministic text screen; failures/unavailability → HIGH priority; never auto-publishes | ✅ | `media.test.ts` (invariant 13) |
| Human moderation queue, policy-coded rejections, immutable findings and decisions, no self-org review | ✅ | `media.test.ts` |
| Appeals decided by a different reviewer; overturn restores | ✅ | `media.test.ts` |
| Rights attestation (RIGHTS_ATTESTATION_V1) mandatory and immutable; optional license records | ✅ | `media.test.ts` |
| Copyright notices: immediate removal, counter-notice, 10-business-day wait, restore/uphold/withdraw | ✅ | `media.test.ts` |
| Signed rendition delivery with byte ranges; originals never served | ✅ | `media.test.ts` |
| Creator self-registration, channels, video list with moderation outcome and notices | ✅ | `media.test.ts` |
| Ad creatives require processed uploads; duration from ffprobe, not the advertiser | ✅ | `campaigns.test.ts`, `media.test.ts` |
| Media processing job; CI installs ffmpeg | ✅ | `jobs:process-media`, `.github/workflows/ci.yml` |
| Vision/speech classifier vendor (D-035), object store + CDN (R-021), virus scanning, creator dashboard UI | ⬜ | |

Test totals: finance-core 28, API 84 (all passing).

## 2026-11-03 — Session 6: budgets, funds reservation and scheduled allocation ✅

| Item | Status | Evidence |
|---|---|---|
| Total and daily (campaign-local) budgets; editable while live, positive only | ✅ | `budgets.test.ts` |
| Exact spend tracking in 1/1000 cent (CPM and CPQV) | ✅ | `budgets.test.ts` |
| Unbilled spend reserved against prepaid balance across all of an advertiser's campaigns | ✅ | `budgets.test.ts` |
| Playlist stops serving and validator stops billing at the same limit (BUDGET_EXHAUSTED, DAILY_BUDGET_EXHAUSTED, ADVERTISER_FUNDS_EXHAUSTED) | ✅ | `budgets.test.ts` |
| Advertiser spend endpoint; balance shows committed and available funds | ✅ | `budgets.test.ts` |
| Scheduled allocation windows (job + endpoint), idempotent, skip-and-report when blocked, system identity | ✅ | `budgets.test.ts` |
| Per-campaign spend counters / cached delivery state for scale (R-024) | ⬜ | |

R-020 (overspend between allocations) is mitigated. Test totals: finance-core 28, API 91.

## 2026-11-03 — Session 7: payments in test mode (M3.1–M3.3, M3.5) ✅ (Stripe round-trip pending)

| Item | Status | Evidence |
|---|---|---|
| Payment provider interface; Stripe REST client (test keys only, form encoding, idempotency keys) | ✅ unit | `payments.test.ts` (mocked transport) |
| In-process Stripe simulator for dev/demo/tests | ✅ | `payments.test.ts` |
| Signed webhook inbox: signature + timestamp check, per-event dedupe, live-mode events refused, retry with backoff, give-up → exception | ✅ | `payments.test.ts` |
| Driver $30 subscription: disclosure acceptance, checkout, status from webhooks, out-of-order safe, tax to 2100, failed renewal, cancel at period end, invoices | ✅ | `payments.test.ts` |
| Advertiser prepayments: checkout, credit on confirmation only, receipt, idempotent | ✅ | `payments.test.ts` |
| Prepayment refunds: capped by unrefunded and uncommitted funds, second approver, processor refund, ledger on confirmation, credit note | ✅ | `payments.test.ts` |
| Disputes → exception | ✅ | `payments.test.ts` |
| Reconciliation: match charges and refunds, book fees and payouts, missing/unknown/mismatch/balance-drift exceptions, idempotent re-runs | ✅ | `payments.test.ts` |
| Period close blocked by open reconciliation exceptions | ✅ | `payments.test.ts` |
| Real Stripe test-account round-trip (R-025) | ⬜ | Needs your Stripe test keys: docs/PAYMENTS.md checklist |

Test totals: finance-core 28, API 104.

## 2026-11-03 — Session 8: sales attribution and commissions (M4.2) ✅

| Item | Status | Evidence |
|---|---|---|
| Commission offers (% of sale / fixed per sale, SKU scope, windows, hold), immutable once created | ✅ | `commissions.test.ts` |
| Integration API keys (scoped, hashed, shown once, revocable) | ✅ | `commissions.test.ts` |
| Unique single-use coupon/QR codes from signed tablets, rate-limited, tied to driver and creator content | ✅ | `commissions.test.ts` |
| Conversion API: dedupe by order id, coupon-beats-click, VALID clicks only, windows, foreign touchpoints refused, reasons stored | ✅ | `attribution.test.ts`, `commissions.test.ts` |
| Commission allocation after the refund hold (15/10/75, 15/0/85) funded by advertiser receivable; idempotent | ✅ | `commissions.test.ts` |
| Refunds: reduce/cancel before allocation; after allocation → CREDIT reversal request approved by finance | ✅ | `commissions.test.ts` |
| Playlist advertises coupons and the click-id parameter | ✅ | playlist code |
| Commission invoicing and collection | ⬜ | Final Stripe phase (D-042) |

Test totals: finance-core 28, API 118.

## 2026-11-03 — Session 9: earnings dashboards, statements and financial reports (M4.4, M3.6) ✅

| Item | Status | Evidence |
|---|---|---|
| Creator earnings: summary, by category, ledger balances, drill-down (gross → deductions → net → split → basis → share → reversed), indicative estimates, disclosure | ✅ | `reports.test.ts` |
| Video performance ranking (qualified views, watch hours, monetized revenue, clicks, conversions, status) | ✅ | `reports.test.ts` |
| Driver earnings: same plus tablets, subscription, eligibility, conversions | ✅ | `reports.test.ts` |
| Monthly statements (JSON, CSV, PDF with verified xref) for creators, drivers, and finance for any recipient | ✅ | `reports.test.ts` |
| GL with running balances, income statement, balance sheet (A = L + E check), cash flow, liabilities, receivables aging, recipient earnings; CSV exports with formula-injection protection | ✅ | `reports.test.ts` |
| Console: Earnings view (creators/drivers) with statement downloads; Reports view (finance) | ✅ | Earnings view and PDF download browser-checked at 390 px |

Test totals: finance-core 28, API 127.

## 2026-11-03 — Session 10: account lifecycle, support access and metrics (Phase 1 remainder) ✅

| Item | Status | Evidence |
|---|---|---|
| Email verification for self-registered accounts; verified-email gate on paid/publishing permissions | ✅ | `accounts.test.ts` |
| Uniform registration response (no enumeration); existing owner notified; password strength checks | ✅ | `accounts.test.ts`, `campaigns.test.ts` |
| Password reset (no enumeration, single-use, unlocks, revokes sessions, change notice) | ✅ | `accounts.test.ts`, browser-checked |
| Invitations (single-use, 7 days, revocable, role/org-kind checks, existing-account attach) | ✅ | `accounts.test.ts` |
| Support actions: unlock, disable, enable, MFA reset (reason, audited, not on self) | ✅ | `accounts.test.ts` |
| Support impersonation (≤30 min, ticket + reason, both identities audited, user notified, staff excluded, ends on demand) | ✅ | `accounts.test.ts` |
| Transactional email outbox + delivery job (bodies purged after send); Resend adapter with idempotent retries; provider/domain choice pending (D-044) | ✅ / ⬜ | `accounts.test.ts`, `email.test.ts` |
| Prometheus `/metrics` with business health gauges | ✅ | `accounts.test.ts` |
| Console: verify/reset/invite link handling, forgot-password | ✅ | browser-checked |
| Purge jobs for nonces/heartbeats (M1.10), OpenTelemetry tracing | ⬜ | |

Risk R-019 mitigated. Test totals: finance-core 28, API 138.

## 2026-11-03 — Session 11: rider engagement (Phase 5) ✅

| Item | Status | Evidence |
|---|---|---|
| Rider accounts (18+, uniform responses, verification, separate identity), wallet, self-service deletion with erasure | ✅ | `riders.test.ts` |
| QR sign-in: 2-minute single-use code, token delivered to the tablet once, device-bound 30-minute session, ends on drop-off/purge/suspend/new pairing | ✅ | `riders.test.ts` (invariant 11) |
| Coupons saved to the signed-in rider's wallet | ✅ | `riders.test.ts` |
| Proximity alerts: eligibility, speed suppression, global gap, cooldown, daily cap, randomized pacing, silent passenger-only 60 s alerts, outcomes, stats; no coordinates stored | ✅ | `proximity.test.ts`, `riders.test.ts` |
| Skill games: server-measured duration, server-scored trivia, implausibility checks, guest play; chance-based games blocked by DB constraint | ✅ | `riders.test.ts` |
| Sponsor reward programs, capped grants, single-use POS redemption with scoped key, outstanding obligations | ✅ | `riders.test.ts` |
| Tablet UI for all of the above | ⬜ | Android app (M2.5) |

Test totals: finance-core 28, API 153.

## 2026-11-03 — Session 12: web tablet player (D-049 web-first) ✅

| Item | Status | Evidence |
|---|---|---|
| `apps/player`: TypeScript web player served at `/player/` with strict CSP | ✅ | browser e2e |
| Enrollment with a non-extractable WebCrypto Ed25519 key; signed requests matching the server verifier; clock-offset tracking | ✅ | browser e2e |
| Playback: content, ad breaks (priority, frequency cap, expiry), banners, skip countdown, Next; "Advertisement" header | ✅ | browser e2e + screenshots |
| Exposure measurement (visible/unmuted time), offline IndexedDB event queue, signed batch upload | ✅ | events validated server-side in e2e |
| Ad taps with QR-to-phone + sandboxed in-tablet view; coupons; rider QR sign-in (token in memory only); trivia/memory games with rewards; silent proximity alerts | ✅ | browser e2e |
| Fleet commands (suspend/resume/refresh/purge) and heartbeat | ✅ | browser e2e |
| CI job running the browser e2e (Playwright + ffmpeg) | ✅ written | `.github/workflows/ci.yml` (not yet run on GitHub) |
| Fixed during e2e: `hidden` overridden by component CSS; `/player/` redirect dropped the query string | ✅ | |

Test totals: finance-core 28, API 153, plus the browser e2e ride.

## 2026-11-03 — Session 13: rider phone web app (installable PWA) ✅

| Item | Status | Evidence |
|---|---|---|
| `apps/rider` at `/rider/`: create account, email confirmation, sign in/out, password reset, profile, delete account | ✅ | rider browser e2e (Pixel 7 emulation) |
| Connect to a tablet: phone camera on the QR deep link, in-app scanner (BarcodeDetector), or typed code; pending link pairs after sign-in | ✅ | rider e2e (camera path simulated by opening the QR link) |
| Wallet with QR + code for checkout; offline via service worker app shell + saved wallet | ✅ | rider e2e (offline reload) |
| Server: rider password reset, profile update, deep-link pairing QR | ✅ | API tests + e2e |
| CI runs both browser e2e suites | ✅ written | not yet run on GitHub |

Bug found by e2e and fixed: the `?pair=` deep link was re-wrapped before parsing, so it never paired.
In-app camera scanning is not exercised by automation (no camera/BarcodeDetector in headless Linux); verify on a real phone.

Test totals: finance-core 28, API 153, browser e2e: tablet ride + rider app.

## 2026-11-03 — Session 14: Android kiosk shell (D-052, D-053)

| Item | Status | Evidence |
|---|---|---|
| `apps/android`: Kotlin shell loading the web player full-screen; managed config (`server_url`, `kiosk_enabled`); boot start; renderer-crash recovery; offline retry | ✅ builds | `./gradlew assembleDebug` |
| Device key in Android Keystore (ECDSA P-256, StrongBox preferred), never exported | ✅ written | not run on hardware (R-004) |
| Origin-restricted WebMessage bridge; signs only canonical `/v1/devices/` strings | ✅ | `BridgeProtocolTest` |
| Main frame locked to the server origin; https-only server URL in release | ✅ | `UrlPolicyTest` |
| Kiosk: lock task, HOME, keyguard/status bar disabled when device owner | ✅ written | needs a real tablet + EMM (D-017) |
| API accepts ECDSA P-256 device keys (DER signatures) besides Ed25519; rejects others | ✅ | `devices.test.ts` |
| Web player uses the native bridge when present (no key material in the page) | ✅ | player e2e: second tablet through a simulated bridge enrolls, signs and plays |
| CI job: Android build, unit tests, lint, debug APK artifact | ✅ written | not yet run on GitHub |

Fixed during e2e: the heartbeat overwrote the shell's app version with the web version.

Test totals: finance-core 28, API 154, Android unit tests (UrlPolicy, BridgeProtocol), browser e2e: tablet ride (web key + simulated Android key) and rider app.

## 2026-11-03 — Session 15: business portal, fleet operators first

| Item | Status | Evidence |
|---|---|---|
| `apps/portal` at `/portal/`: sign-in, two-step verification (challenge + self-service setup), password reset, email confirmation, invitation acceptance, org switcher, role-aware navigation | ✅ | portal browser e2e |
| Fleet: overview with health counts and "needs attention"; tablets list with assign/move/unassign, refresh, suspend/resume, clear rider, rename, command history, retire | ✅ | portal e2e drives a real web-player tablet |
| Fleet: add-a-tablet flow with one-time codes and revoke; vehicles & fleets; drivers; team invitations | ✅ | portal e2e |
| API: list/revoke enrollment codes, relabel, command history, unassign, retire; device list shows vehicle, pending commands and key type | ✅ | `devices.test.ts` (+4) |
| Email links (verify, reset, invite) open the portal instead of the admin console | ✅ | accounts tests + portal e2e |
| Read-only fleet viewers see no management actions; phone-width layout | ✅ | portal e2e (390 px) |

Bugs found by e2e and fixed: a stale dialog close event answered the next confirmation (retire); signing out re-rendered the previous page.

Test totals: finance-core 28, API 158, Android unit tests, browser e2e: tablet ride, rider app, fleet portal.

## 2026-11-03 — Session 16: advertiser portal

| Item | Status | Evidence |
|---|---|---|
| Advertiser overview, campaign list, create/edit drafts, submit/pause/resume/end, reviewer's note, plain-language delivery status | ✅ | advertiser browser e2e |
| Ads: resumable chunked upload with SHA-256 and progress, ffmpeg processing wait, video/image/text banner; review status per ad | ✅ | e2e uploads a real 8 s video |
| Results (validated plays: impressions, qualified/completed views, taps, tap rate, seconds watched) and spend vs budget | ✅ | e2e: a real tablet plays the approved ad and results/spend appear |
| Coupons & commission offers, location alerts (with shown/opened/claimed counts), sponsored game rewards with outstanding obligations | ✅ | e2e |
| Billing: balances, add funds through hosted checkout, receipts; read-only members see no billing actions | ✅ | e2e (phone-sized member) |
| Simulated checkout for development (`/dev/checkout`), driven through the real signed-webhook path; never in production | ✅ | `devcheckout.test.ts` + e2e |
| `DEV_IN_PROCESS_JOBS=true`: media, webhooks, email log and event validation run inside `npm run dev` (refused in production) | ✅ written | not covered by automated tests (dev-only) |
| `GET /v1/games`; framework 4xx errors no longer reported as 500 | ✅ | `devcheckout.test.ts` |

Bugs found by e2e and fixed: the simulated checkout's HTML form was rejected (no form parser) and the error surfaced as a 500; new campaigns defaulted to starting 10 minutes in the future, so nothing played right after approval.

Test totals: finance-core 28, API 162, Android unit tests, browser e2e: tablet ride, rider app, fleet portal, advertiser portal.

## 2026-11-03 — Session 17: creator portal and self sign-up

| Item | Status | Evidence |
|---|---|---|
| Portal sign-up for creators and advertisers, email confirmation from the link | ✅ | creator browser e2e |
| Creator overview: channel/monetization status, counts, 30-day views and watch hours, earnings, to-do list | ✅ | e2e |
| Video upload with the mandatory 4-part rights statement, progress, automatic processing → review | ✅ | e2e (real ffmpeg; attestation row checked) |
| Review outcomes with reasons and notes; one appeal per decision; copyright notice → sworn counter-notice with restoration date | ✅ | e2e |
| Performance (7/30/90 days) and earnings (summary, sources, lines, disclosure, PDF/CSV ledger statements) | ✅ | e2e downloads a real PDF; earnings lines covered by `reports.test.ts` |
| API: video list adds thumbnail and appeal status; performance revenue in whole cents | ✅ | `reports.test.ts` |

Bugs found by e2e and fixed: the performance report returned revenue as a decimal string, which broke the page; unexpected errors were shown as "Network error" instead of their message.

Gap found: there is no staff endpoint or screen to confirm a creator's monetization eligibility (the e2e sets it directly). It belongs in the staff section.

Test totals: finance-core 28, API 162, Android unit tests, browser e2e: tablet ride, rider app, fleet, advertiser and creator portals.

## 2026-11-03 — Session 18: staff portal

| Item | Status | Evidence |
|---|---|---|
| Staff overview with queue counts; clear "two-step verification required" state | ✅ | staff browser e2e (real TOTP) |
| Ad review with signed previews (video/image/banner), per-ad decisions and notes, AI advisory labels | ✅ | e2e loads the preview and checks DB outcomes |
| Video moderation (reasons required to reject), appeals by a second reviewer | ✅ | e2e |
| Copyright notices: uphold / withdraw / restore (after counter-notice + waiting period) | ✅ | e2e (uphold) |
| Earnings eligibility for creators and drivers: new MFA permission and endpoints, audited reasons, no self-decision | ✅ | `platform.test.ts` + e2e |
| Finance: journal approvals with dual control, revenue rule approvals, trial balance, CSV reports | ✅ | e2e posts an entry approved by a different person |
| Organizations list and audit log with filter | ✅ | e2e |
| `/` opens the portal; `/admin/` kept only until the driver section exists | ✅ | |

Test totals: finance-core 28, API 166, Android unit tests, browser e2e: tablet ride, rider app, fleet, advertiser, creator and staff portals.

## 2026-11-03 — Session 19: driver portal; admin console retired

| Item | Status | Evidence |
|---|---|---|
| Driver "My earnings": disclosure, eligibility, earned/owed/estimate, sales, tablet in vehicle, sources, lines, PDF/CSV statements | ✅ | driver browser e2e (phone size) |
| Driver subscription: disclosure required, checkout (simulated in dev, real webhook path), active status, receipt, transparent cancellation | ✅ | e2e checks ACTIVE subscription, receipt and $30 in account 4200 (outside the pools) |
| Fleet portal: add accepted driver invitations to a fleet | ✅ | e2e |
| Drivers not yet in a fleet see an explanation instead of an error | ✅ | e2e |
| `/admin/` console removed; `/admin` and `/` redirect to the portal | ✅ | e2e checks the redirect |

The portal now covers every business user. Test totals: finance-core 28, API 166, Android unit tests, browser e2e: tablet ride, rider app, fleet, driver, advertiser, creator and staff portals.

## 2026-11-03 — Session 20: advertiser reporting and sales tracking

| Item | Status | Evidence |
|---|---|---|
| Daily campaign report (JSON/CSV) with exact billable spend using the same rule as budgets and billing | ✅ | `budgets.test.ts` (spend equals live spend; CSV headers even when empty; tenant isolation) |
| Conversions CSV | ✅ | `budgets.test.ts` + advertiser e2e |
| Portal "Sales tracking": integration keys (shown once, scopes, last used, revoke), developer quick start, reported sales with credit status | ✅ | advertiser e2e reports a sale with a real key, then revokes it (401) |
| "Download daily report (CSV)" on each campaign | ✅ | e2e: CSV spend equals the portal |

Bug found by e2e and fixed: uncredited sales (`touchType` NONE) showed a raw code instead of "not credited".

Test totals: finance-core 28, API 167, Android unit tests, browser e2e: tablet ride, rider app, fleet, driver, advertiser, creator and staff portals.

## 2026-11-03 — Session 21: hardening (database isolation, media worker, load test)

| Item | Status | Evidence |
|---|---|---|
| Restricted runtime role `rmn_app` (SET ROLE on every connection): not a superuser, owns nothing, no DELETE on ledger/audit (R-002) | ✅ | `rls.test.ts` (current_user, cannot disable triggers) |
| PostgreSQL row-level security on tenant tables, per-request scope from the session; fail-closed (R-003, D-055) | ✅ | `rls.test.ts`: a route that forgets its filter/permission still cannot read or write another tenant; full API suite + all 7 browser suites pass with RLS on |
| ffmpeg/ffprobe: local files only, prlimit resource limits, no stdin (R-023) | ✅ | `mediasandbox.test.ts` (control shows unsandboxed ffprobe fetches a URL; sandboxed never does) |
| Hardened media-worker container (internal network, read-only FS, non-root, no capabilities, no-new-privileges, limits) | ✅ | `infra/media-worker/verify.sh`: real upload processed inside the container + 7 isolation checks; CI job added |
| Rate limits per device for signed tablet traffic (carrier NAT) (R-031) | ✅ | `ratelimit.test.ts` |
| Load test harness; 1,000 tablets at ~155 req/s, no errors (R-015) | ✅ | `docs/LOAD_TEST.md`; CI smoke job (300 tablets) |
| Playlist budget-decision cache: p95 490 → 50 ms at 1,000 tablets; billing stays exact (R-024, D-056) | ✅ | load test before/after; budget tests (cache off in tests) |

Not done in this session: object storage + CDN for media (R-021) — needs a provider choice and credentials; external penetration test (R-015).

Test totals: finance-core 28, API 175, Android unit tests, browser e2e: tablet ride, rider app, fleet, driver, advertiser, creator and staff portals; media worker isolation check; load test.

## 2026-11-03 — Session 22: incremental spend counters (R-024)

| Item | Status | Evidence |
|---|---|---|
| Trigger-maintained per-campaign daily billable counters + allocated-window counts (migration 0017), including late held plays in allocated windows and pricing/time-zone rebuilds | ✅ | `budgets.test.ts` + `pipeline.test.ts`: counters equal an exact recount for every campaign in one snapshot (after budgets, windows, and rejecting held plays) |
| Budget checks (playlist, validator, balances) read the counters | ✅ | full API suite + browser e2e |
| Nightly consistency job: detects drift, rebuilds, exits non-zero | ✅ | verified on the load-test database: corrupted counter → drift=1, exit 1, rebuilt; next run drift=0 |
| Backfill on migration | ✅ | load-test database with 6,000 plays: no drift after migration |
| Validation throughput flat with history: ~160 events/s at 891 and 6,000 events (was 117 → 75) | ✅ | `docs/LOAD_TEST.md` |

Bug found by the counter test and fixed: a late play held inside an already-billed window was counted as unbilled (the recount counts it inside the window).

Test totals: finance-core 28, API 177, Android unit tests, browser e2e: tablet ride, rider app, fleet, driver, advertiser, creator and staff portals; media worker isolation check; load test.

## 2026-11-04 — Session 23: media object storage, locked backups, tablet media cache (R-021, R-029)

| Item | Status | Evidence |
|---|---|---|
| Object storage layer: local disk (dev/tests) or any S3-compatible bucket (Railway main store); signed direct links for tablets, portal and reviewers | ✅ | `mediabackup.test.ts` against a real S3 API (moto): thumbnail fetched straight from the bucket |
| Verified uploads stored as immutable `originals/<id>`; processing works from a scratch copy and writes renditions to the bucket | ✅ | same test; existing media tests pass on the new flow |
| Add-only backups to up to two buckets (AWS Glacier IR with Object Lock; optional second Railway bucket) | ✅ | idempotent copies, overwrite refused, locked version not deletable, Glacier IR storage class |
| Nightly audit (size + SHA-256, deep re-hash of the main bucket), auto re-copy of missing backups, restore with re-rendering | ✅ | lost original + renditions restored; in-place corruption detected and restored; lost backup re-copied |
| Storage setup check (CORS for tablets, versioning + Object Lock required on at least one backup) | ✅ | run against moto: locked+unlocked → PASS/WARN; unlocked only → FAIL |
| Tablet media cache: play from local copies, background downloads (ads first), 1.5 GB cap, prune what the server stops listing | ✅ | player e2e: plays with the network cut; ended campaign's ad deleted from the tablet |
| Setup guide with click-by-click AWS and Railway steps and a least-privilege backup IAM policy | ✅ | `docs/MEDIA_STORAGE.md` |

Bugs found and fixed: a background download from an older playlist could re-add media after a newer playlist removed it (syncs now serialized; superseded downloads never write). A test bug was found too: Playwright's `waitForFunction` did not await async checks, so two e2e waits passed instantly (now polled from the test).

Not verified here: real Railway and AWS buckets (needs the product owner's accounts), and the IAM deny rules (moto does not enforce IAM). Run `jobs:check-media-storage` after setup.

## 2026-11-05 — Session 24: ready to deploy on Railway

| Item | Status | Evidence |
|---|---|---|
| Production image (`infra/app/Dockerfile`): API + portal + player + rider app + ffmpeg, non-root; `railway.json` (migrations before deploy, `/readyz` health check) | ✅ | built and run in production mode: migrations, health, all apps served |
| `PAYMENTS_PROVIDER=disabled`: checkout returns "Payments are not enabled yet", webhooks refused, nothing reaches a processor | ✅ | `deploy.test.ts` |
| Railway private-network database accepted without `sslmode`; other remote databases still need TLS | ✅ | `deploy.test.ts` |
| First super admin bootstrap (`jobs:bootstrap-admin`): single-use password link, refuses once an admin exists, audited | ✅ | `deploy.test.ts` (empty database) + container smoke test |
| Always-on production worker (`jobs:worker`): media, backups, webhooks, email, validation | ✅ | started in the container |
| Deployment guide: services, variables, crons, first deploy | ✅ | `docs/RAILWAY_DEPLOY.md` |

Finding: there is **no Railway project for this app yet**. Creating it (Postgres, bucket, api, worker, crons) needs the product owner's go-ahead because it starts billing.

AWS: the product owner is locked out of the new AWS account (MFA entry deleted) and is waiting on AWS support; the backup bucket waits on that.

### Next steps (in order; reprioritized by the product owner: payouts and Stripe go last)
1. **Product owner:** regain AWS access (support chat), then create the backup bucket (docs/MEDIA_STORAGE.md). Railway project is live (session 26).
2. Email provider (D-044) before inviting real users.
3. Android field test on one tablet with the chosen EMM (D-017).
4. External penetration test (R-015) before the pilot.
5. **Last:** Stripe test-mode round-trip with real keys (R-025), then M4.3 payouts (D-026).

## 2026-11-05 — Session 25: email adapter and hardware key attestation (D-044, R-028, D-059)

| Item | Status | Evidence |
|---|---|---|
| Resend email adapter (`EMAIL_PROVIDER=resend`): idempotency key per outbox row so retries never double-send; production log sender withholds bodies | ✅ | `email.test.ts` |
| Hardware key attestation at enrollment: single-use challenge, Android shell `attest` op, server verifies the chain to Google's pinned roots, revocation list, challenge, key match, hardware origin, our package, verified boot + locked bootloader | ✅ | `attestation.test.ts` (synthetic chains for every rejection case; corrupted-input fuzz) |
| Verified against a **real** Android TEE attestation chain (Google's open-source sample data) end to end to the pinned Google root | ✅ | `test/fixtures/google-sample-ec-tee-chain.json` |
| `DEVICE_ATTESTATION=optional\|required`; fleet portal shows Hardware verified / Unlocked or modified / Hardware check failed | ✅ | `attestation.test.ts`; player e2e (older shell without `attest` still enrolls) |
| `attest` refused once the key has signed (a compromised page can't wipe an enrolled tablet's key) | ✅ | `BridgeProtocolTest` |
| Weekly `jobs:check-attestation-roots` (new Google root / revocation list reachable) | ✅ | run live: both roots pinned, 1,769 revoked keys listed |

Not verified here: attestation on a physical tablet (the emulator and real devices are needed). Production should move to `DEVICE_ATTESTATION=required` once every tablet runs the shell (D-059).

## 2026-11-05 — Session 26: first Railway deployment (pilot) and per-fleet verified tablets

| Item | Status | Evidence |
|---|---|---|
| Railway project `rideshare-media` (created with the product owner's go-ahead): Postgres, `media` bucket (US East), **api** with public domain, **worker** | ✅ live | `https://api-production-81031.up.railway.app/readyz` → ok; portal served; wrong password refused; `/metrics` locked; HSTS + frame protections |
| Per-fleet "verified tablets only" setting (portal: Add a tablet → Security), audited; existing tablets counted, not cut off | ✅ | `attestation.test.ts`; fleet portal e2e |
| First admin link can be re-issued (same email, only while no super admin has chosen a password) | ✅ | `deploy.test.ts` |

Bugs found by the first real deploy and fixed:
- Railway's builder rejects BuildKit secret mounts: the optional proxy CA is now a build argument.
- Railway no longer applies `railway.json`, so migrations didn't run. The pre-deploy command and health check are now set on the api service (documented).
- **Security:** the database pool switched to the restricted role in the background. When that failed it crashed the process, and a connection could have been used as the privileged login role. Now a connection is never handed out until the role switch succeeds (fail closed); covered by `rls.test.ts`.

Still to do on Railway: first admin (needs the owner's email and them at a device for the 30-minute link), cron services, AWS backup bucket, email domain.

### 2026-11-08: AWS backup bucket live
- `rideshare-media-backup-henry` (us-east-2): versioning, Object Lock Governance with fixed 1-year retention, SSE-S3. Backup-only IAM user `rmn-media-backup` (no console access).
- `jobs:check-media-storage` against it: all PASS (versioning, Object Lock GOVERNANCE 1 year, can add files). Test file stored as Glacier Instant Retrieval.
- With the backup key: plain delete, versioned delete, bulk delete and delete-with-governance-bypass are all **refused (AccessDenied)**.
- Railway worker restarted with `BACKUP1_*`; backups run every 5 minutes. The product owner chose to send the access key through chat; rotate it later (D-057 note).

### 2026-11-08: first admin without a terminal; scheduled jobs live
- `BOOTSTRAP_ADMIN_EMAIL` on the worker creates the first super admin and logs the single-use link (re-issued on restart until a password is chosen). `deploy.test.ts`.
- Railway cron services: allocate-windows (hourly), allocate-commissions (daily), verify-spend-counters (nightly), check-attestation-roots (weekly). Each ran locally in production mode against an empty database and exited 0. The nightly media audit runs inside the worker (only it holds the backup keys).
- Fixed a weekday-dependent test (10 business days from a Sunday is 12 calendar days).

## 2026-11-08 — Session 27: key rotation (R-016)
| Item | Status | Evidence |
|---|---|---|
| Versioned encryption (key id in each value), keyring with `APP_ENCRYPTION_KEY_PREVIOUS`, legacy values still readable | ✅ | `keyrotation.test.ts` |
| Re-encryption job (`jobs:rotate-encryption-key [--check]`), also run automatically by the worker while a previous key is set; audited; refuses to report done if anything is unreadable | ✅ | same: two-step sign-in works on the old key, during the switch, after re-encryption and after removing the old key |
| Super-admin key generator in the portal (made in the browser, never sent to the server) | ✅ | staff portal e2e: 32-byte keys, no network request, hidden from other staff |
| Rotation guide for every secret | ✅ | `docs/KEY_ROTATION.md` |

## 2026-11-10 — Session 28: System health page
| Item | Status | Evidence |
|---|---|---|
| Every background job records its last start, success and failure (`job_status`, migration 0021): worker jobs and the four scheduled jobs | ✅ | `health.test.ts` |
| `GET /v1/platform/health` + portal **System health** (super admin and finance): jobs red when failing or overdue for their schedule, ledger balance, reconciliation, stuck uploads, missing backups, tablets online, and a launch checklist (revenue rules, staff two-step, backup bucket, email, payments, hardware-only tablets), each with what to do | ✅ | `health.test.ts`; staff portal e2e |
| Backup connection reported by the worker's backup runs (the API holds no backup keys) | ✅ | `health.test.ts` |

## 2026-11-10 — Session 28b: revenue rules and staff from the portal
| Item | Status | Evidence |
|---|---|---|
| Finance → Revenue split rules: the rule in effect per category, a **Draft a rule** form pre-filled with the agreed splits (5/60/35, 5/0/95, 15/10/75, 15/0/85), drafts with approval progress; the drafter and the first approver can’t approve again | ✅ | staff portal e2e: drafted, approved by one person, final approval by a third, stored as 500/6000/3500 |
| Platform **Team** page: invite finance approvers, finance admins, support agents and super admins | ✅ | staff portal e2e: invited and accepted |
| While email isn’t connected, the inviter sees the single-use link once to send it themselves (audited); once Resend is on, links are only emailed | ✅ | `accounts.test.ts` |

Note: one full API run had a single failure that did not repeat in three further full runs; watch for a flaky test.
| Team page **Members** list: change a role or remove someone (all portals); not your own role; never the last admin; takes effect immediately; audited | ✅ | `members.test.ts`; staff portal e2e |

## 2026-11-10 — Session 29: live security probe (R-015 preparation)
| Finding on production | Severity | Status | Evidence |
|---|---|---|---|
| API responses (personal/financial data) had no `cache-control: no-store` | Medium | ✅ fixed | `hardening.test.ts` |
| Source maps published (`/portal/portal.js.map` etc.): full readable source | Low | ✅ fixed (production only) | `hardening.test.ts` |
| Database error text named tables and constraints (e.g. duplicate key) | Low | ✅ fixed (plain messages; details logged) | `hardening.test.ts` |
| Unknown routes answered in the framework's own format | Info | ✅ fixed | `hardening.test.ts` |
| Sign-in guessing: limited to 10/min per real address; forged `X-Forwarded-For` doesn't change the key | — | ✅ verified, no change | probe output |
Rerun any time: `bash infra/security-probe.sh <url>`.
| Show/Hide button on every password box (portal and rider app), added automatically to new screens; hides again on submit | ✅ | fleet portal and rider e2e |
| Staff **Users** page: find a person by exact email, create a password reset link (shown while email is off), turn off two-step for a lost phone, unlock, disable/re-enable; reason required, audited | ✅ | `recovery.test.ts`; staff portal e2e |
| Why pushes don't auto-deploy: the Railway GitHub app isn't installed on the repo (owner action, see RAILWAY_DEPLOY.md) | 🔎 found | Railway agent check |

## 2026-11-10 — Session 30: own domain and Google Workspace email
| Item | Status | Evidence |
|---|---|---|
| `https://app.azothadz.com` on Railway (DNS at Vercel: CNAME + ownership TXT), TLS certificate issued | ✅ live | `/readyz` ok, portal 200 |
| SMTP email sender (`EMAIL_PROVIDER=smtp`, Google Workspace), TLS required, stable Message-ID per outbox row; Resend kept as backup | ✅ | `smtp.test.ts`: real TLS SMTP server with a password, wrong password retried, unencrypted server refused |
| Media bucket CORS kept in step with the app's web addresses by the worker on start (it had never been applied in production, so tablets couldn't cache media offline) | ✅ | `mediabackup.test.ts` against moto |
| nodemailer pinned to 10.2.1 (19 days old, past all published advisories); production `npm audit`: 0 vulnerabilities | ✅ | |
Dev-only note: vitest 3 reports advisories (test runner only, never shipped); upgrade to vitest 5 separately.

## 2026-11-29 — Email live
- Resend (dedicated account) sends as `Azoth Ads <solutions@azothadz.com>`; Workspace alias receives replies. Domain verified in Resend (fixed a misnamed `rsend` DNS record). App and worker set to `EMAIL_PROVIDER=resend`; staff copy-link fallbacks switch off automatically.
- Test: a password-reset email was sent by the worker (sent 1, failed 0) and arrived in the inbox, not spam.
- Follow-ups: seal `RESEND_API_KEY`; rotate it (it passed through chat); tighten DMARC to `quarantine` after a few weeks of clean sending.

## 2026-11-30 — Session 31: System health alert emails
| Item | Status | Evidence |
|---|---|---|
| Worker checks System health every 10 minutes and emails verified platform super admins (+ `HEALTH_ALERT_EMAILS`) when a check turns red, reminds every 6 hours while red, and sends "resolved" on recovery; launch-checklist to-dos never alert; state survives restarts (migration 0022) | ✅ | `alerts.test.ts` |
Limit: the worker sends the alerts, so a stopped worker can't report itself; Railway's crash emails to the project owner cover that case.

## 2026-11-30 — Session 32: Admin uploads, ad relevance and brand safety
| Item | Status | Evidence |
|---|---|---|
| Admins create a business (creator, advertiser, fleet) and open any business to work in it (upload videos and ads, campaigns, team) with a visible "working as staff" bar; a staff-created creator business gets its channel | ✅ live | `staff.e2e.ts` (creates "Azoth Originals", uploads a real video through ffmpeg, opens an advertiser) |
| Video topics (1–3): creator proposes at upload, moderator confirms or corrects on approval, staff can correct later (D-060) | ✅ | `relevance.test.ts`, `creator.e2e.ts`, `staff.e2e.ts` |
| Campaign targeting: preferred topics (or topics implied by category), "only after these topics", excluded topics; frozen after submission; shown to the ad reviewer | ✅ | `relevance.test.ts`, `advertiser.e2e.ts` |
| Creators block ad categories next to their videos | ✅ | `relevance.test.ts`, `creator.e2e.ts` |
| Tablet ranks allowed ads by topic match then priority; validator refuses to bill a play that breaks exclusions, blocks or "only these topics" | ✅ | `relevance.test.ts` (billing), `player.e2e.ts` (top-priority excluded ad never plays) |
| Admin ad placements (everywhere / market / fleet / creator channel / video, optional override, reason, start/end), ranked first on tablets, billed where placed; never backdated; advertiser sees it (D-061) | ✅ | `placements.test.ts`, `staff.e2e.ts` |
| `ad_ops` role for virtual assistants: placements, campaigns and uploads inside businesses; no reviews, finance or staff management; MFA required | ✅ | `placements.test.ts` |
| Relevance report: share of billable ad plays that matched the video before them, refused plays, by campaign and topic, live videos without topics (moderators set them in place) | ✅ | `relevance.test.ts`, `staff.e2e.ts` |

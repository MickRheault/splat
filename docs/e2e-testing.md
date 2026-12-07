# End-to-end testing (Playwright)

Splat's Tier 1 E2E suite runs [`@playwright/test`](https://playwright.dev/) against
the built production bundle (`vite preview`) across two mobile device profiles:
**Mobile Chromium (Pixel 7)** and **Mobile WebKit (iPhone 14)**. All `/api/*`
requests are hermetically mocked via `page.route()` so tests stay fast,
deterministic, and offline-safe without consuming Gemini or Redis quota.

For the architectural rationale (including why E2E targets the built bundle rather
than `vite dev`), see
[ADR-0009: Tier 1 Playwright E2E and Gated OTA Releases](adr/0009-tier1-playwright-e2e-and-ota-gate.md).

## Running locally

Install the Playwright Chromium and WebKit browser binaries once per machine (or
after upgrading `@playwright/test`):

```bash
npx playwright install chromium webkit
```

Build the production bundle and run the full Tier 1 suite across both mobile
projects:

```bash
npm run build && npm run test:e2e
```

[`playwright.config.ts`](../playwright.config.ts) starts `vite preview` on
`http://127.0.0.1:4173` and only auto-builds `dist/` when `dist/index.html` is
missing. Always run `npm run build` first after editing application code so the
preview server serves your latest bundle.

Run a single browser project during local iteration:

```bash
npx playwright test --project="Mobile Chromium (Pixel 7)"
npx playwright test --project="Mobile WebKit (iPhone 14)"
```

Run a single spec file:

```bash
npx playwright test tests/e2e/full-bill-split.spec.ts
```

Inspect HTML reports and failure traces (configured with `trace: 'retain-on-failure'`
and `screenshot: 'only-on-failure'`):

```bash
npx playwright show-report
npx playwright show-trace test-results/<test-folder>/trace.zip
```

## Covered journeys

All Tier 1 specs live in [`tests/e2e/`](../tests/e2e/) and follow the domain
terminology in [`UBIQUITOUS_LANGUAGE.md`](../UBIQUITOUS_LANGUAGE.md). The suite
covers 5 core journeys across 8 test cases (16 total executions across Chromium
and WebKit):

| Spec file | Journey | What it verifies |
| --- | --- | --- |
| [`full-bill-split.spec.ts`](../tests/e2e/full-bill-split.spec.ts) | Full Bill Split | Uploads a Thai Baht (`฿`) Bill via mocked `/api/ocr` with multi-quantity Items, an additive Adjustment (`Service Charge`), and an Inclusive Adjustment (`VAT 7%`); toggles the Inclusive Adjustment (`Incl.` ↔ `+ Add`) and verifies total exclusion; edits an Item; adds Participants; verifies the Under-allocation guard blocks `Calculate Split` at `0/3` and `2/3` Assigned Quantities until `3/3` is allocated; verifies final Participant totals and breakdown dialogs. |
| [`ocr-failure-recovery.spec.ts`](../tests/e2e/ocr-failure-recovery.spec.ts) | OCR Failure & Pending Scan Recovery | Verifies `/api/ocr` `503 BILLING_UNAVAILABLE` and non-Bill rejection payloads render clear error banners without crashing; verifies `splat_pending_scan` persists across `page.reload()` to show the recovery banner, and exercises both `Resume Scan` retry (with post-success cleanup) and `Discard` (clearing `localStorage`). |
| [`quota-paywall.spec.ts`](../tests/e2e/quota-paywall.spec.ts) | Quota Exhaustion → Paywall | Mocks `/api/usage` with `0 / 12` free scans remaining and no active pass; verifies camera and gallery cards show `(Locked)` and open the Paywall modal with zero `/api/ocr` calls, while manual Bill entry remains unblocked. |
| [`scan-issue-report.spec.ts`](../tests/e2e/scan-issue-report.spec.ts) | Scan Issue Report | Submits a `total_mismatch` Scan Issue Report to `/api/report-bug` and asserts stripped Bill diagnostics (no Participants, Allocations, Bill name, or Bill photo by default); submits an `ocr_error` report after explicitly opting in via the unchecked-by-default photo checkbox and asserts a compressed base64 Bill photo is attached. |
| [`history-persistence.spec.ts`](../tests/e2e/history-persistence.spec.ts) | History Persistence | Completes a Bill, waits for `splat_history` persistence in `localStorage`, performs a full `page.reload()`, opens the saved Bill from history, and verifies Items, additive and Inclusive Adjustments, Participants, Allocations, and Assigned Quantities remain intact. |

## Adding new E2E specs

Place new specs under `tests/e2e/*.spec.ts` (excluded from Vitest via
[`vitest.config.ts`](../vitest.config.ts)) and import `test`, `expect`, and
helpers from [`tests/e2e/fixtures/splat.ts`](../tests/e2e/fixtures/splat.ts):

```ts
import { test, expect, uploadBillImage } from './fixtures/splat'

test('example Bill journey', async ({ page, mockApi }) => {
  mockApi.setOcrSuccess({
    restaurant: 'Test Bistro',
    date: '2026-05-01',
    currencySymbol: '$',
    category: 'food_drink',
    items: [{ name: 'Pasta', price: 20, quantity: 1 }],
    adjustments: [],
    tip: 0,
    total: 20,
  })

  await page.goto('/')
  await uploadBillImage(page)
  await expect(page.getByRole('heading', { name: 'Review Items' })).toBeVisible()
})
```

### Fixture guarantees

The `mockApi` fixture in [`tests/e2e/fixtures/splat.ts`](../tests/e2e/fixtures/splat.ts)
enforces hermetic execution on every test:

- **Web unlock:** Sets `splat_web_unlocked=true` via `page.addInitScript()` without
  clobbering persisted `localStorage` across `page.reload()`.
- **Deterministic `/api/*` mocks:** Intercepts `/api/usage`, `/api/ocr`,
  `/api/report-bug`, and `/api/sync-purchase`, exposing `setUsage()`,
  `setOcrSuccess()`, `setOcrError()`, `setOcrHandler()`, `setReportBugHandler()`,
  and recorded request arrays (`ocrRequests`, `reportBugRequests`,
  `syncPurchaseRequests`).
- **Offline CDN stubbing:** Returns empty `200` responses for known static styling
  CDNs (`cdn.tailwindcss.com`, `fonts.googleapis.com`, `fonts.gstatic.com`).
- **Strict teardown assertions:** Aborts any unexpected external host or unmocked
  `/api/*` request and fails the test if any unexpected requests or uncaught
  `pageerror` exceptions occurred.

### Selector and authoring conventions

- Prefer accessible Playwright locators (`getByRole`, `getByLabel`,
  `getByPlaceholder`, `getByText`) first.
- Use targeted `data-testid` attributes in [`src/App.vue`](../src/App.vue) only
  where PrimeVue controls or repeated Item, Adjustment, Participant, or Allocation
  elements are ambiguous.
- Avoid `page.waitForTimeout()`. Rely on Playwright web-first assertions
  (`expect(...).toBeVisible()`, `expect(...).toHaveText()`, `expect.poll()`).
- Keep mock payloads and test names aligned with
  [`UBIQUITOUS_LANGUAGE.md`](../UBIQUITOUS_LANGUAGE.md).

## CI and OTA release gate

Verification is centralized in the reusable workflow
[`.github/workflows/verify.yml`](../.github/workflows/verify.yml):

1. Runs `npm ci`, `npm test` (Vitest), and `npm run build` (`vue-tsc -b && vite build`).
2. Restores or installs Playwright Chromium and WebKit binaries cached by
   `@playwright/test` version.
3. Runs `npm run test:e2e` against `vite preview` (configured in
   [`playwright.config.ts`](../playwright.config.ts) with `retries: 2`,
   `workers: 2`, and `forbidOnly: true` in CI).
4. On Playwright failure, uploads `playwright-report/` (HTML report) and
   `test-results/` (screenshots and traces) as the `playwright-report` workflow
   artifact with 7-day retention.

Two workflows call `verify.yml`:

- **Pull requests ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):**
  Runs `verify` on every pull request targeting `main` (and manual
  `workflow_dispatch`).
- **Production OTA releases ([`.github/workflows/deploy-ota.yml`](../.github/workflows/deploy-ota.yml)):**
  Runs on pushes to `main` (ignoring `public/updates/**` and `.github/workflows/**`)
  and gates the `deploy-ota` job with `needs: verify`. An OTA bundle and
  `public/updates/update.json` manifest are never packaged or pushed if Vitest,
  the production build, or Playwright E2E fails.

## Testing roadmap

| Tier | Scope | Execution cadence | Status |
| --- | --- | --- | --- |
| **Tier 1 — Playwright Web E2E** | Built production bundle (`vite preview`), Mobile Chromium (`Pixel 7`) + Mobile WebKit (`iPhone 14`), mocked `/api/*` | Every PR and `main` push (gates OTA release) | Live |
| **Tier 2 — Staging + Live OCR** | Staging deployment exercising live Gemini OCR, Upstash Redis quotas/rate limits, and RevenueCat sandbox verification | Nightly / pre-release schedule | Planned |
| **Tier 3 — Maestro Native Smoke** | iOS Simulator and Android Emulator smoke flows for Capacitor Camera, Share, Clipboard, and Capgo OTA loader | Pre-release / native dependency updates | Planned |
| **Manual Device QA** | Physical iOS and Android devices for store sandbox purchases, native permissions, and share sheets | Before App Store / Google Play submissions | Ongoing |

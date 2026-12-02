# PRD: Scan Issue Reporting via Telegram

Status: ready-for-agent

## Problem Statement

When a user scans a physical Bill and AI OCR either fails (e.g., timeout, API error, or falsely rejecting a valid Bill) or misreads numbers (producing a Bill total mismatch against the printed total), the user currently has no way to report the broken scan back to the developer. Without real-world failure diagnostics and optional Bill photos, reproducing OCR parsing bugs and expanding the OCR benchmark is slow and guesswork-heavy.

## Solution

Add a lightweight, privacy-conscious **Scan Issue Report** flow that lets users report real scan failures directly to a private Telegram Bot chat with minimal friction and zero new infrastructure:

- Surface a compact **Report Issue** action in exactly two contextual places:
  1. The **OCR failure banner** on the Capture screen — shown for real scan errors (timeouts, API/network errors, billing outages, and false-negative invalid-Bill rejections), and **hidden** for expected quota or rate-limit blocks.
  2. The **Bill total mismatch banner** on the Edit screen — shown whenever the computed Bill total differs from the extracted printed total.
- Open a minimal modal with an **optional** short text note (max 500 characters) and an **unchecked-by-default** opt-in checkbox to attach the compressed scanned Bill photo.
- Submit reports through a dedicated, fail-closed serverless endpoint protected by Upstash Redis rate limiting (3 reports/hour per device, 10 reports/day per IP), a silent honeypot field, strict field whitelisting, and payload/image size caps.
- Forward stripped Bill diagnostics (never Participants, Allocations, raw device IDs, or IP addresses) to Telegram using plain/HTML-escaped formatting — sending a photo with a short caption plus a threaded reply for the full Item/Adjustment breakdown when a photo is attached.
- Mark the current scan as **Reported** (`Reported ✓`) after submission to prevent accidental duplicates until a new scan begins, and update the Privacy Policy to disclose the voluntary opt-in Bill photo exception.

## User Stories

1. As a diner whose Bill scan fails with a timeout or server error, I want to see a **Report Issue** button on the OCR error banner, so that I can alert the developer to the broken scan.
2. As a diner whose valid physical Bill is wrongly rejected as "not a valid receipt", I want to see a **Report Issue** button on that error banner, so that I can submit the false negative for fixing.
3. As a diner who hits my monthly free scan quota or per-minute rate limit, I want the **Report Issue** button to stay hidden on those quota banners, so that normal paywall or throttling messages are not confused with app bugs.
4. As a diner reviewing a scanned Bill where the computed total does not match the printed Bill total, I want to see a **Report Issue** button inside the mismatch warning banner, so that I can report the OCR misread in context.
5. As a diner at a restaurant table, I want the comment field inside the report modal to be optional, so that I can submit a Scan Issue Report in one tap without having to type an explanation.
6. As a diner who spotted a specific misread (such as a missed Item or wrong Adjustment), I want to add a short optional note up to 500 characters, so that the developer immediately knows what went wrong.
7. As a privacy-conscious diner, I want the "Attach Bill photo" checkbox to be unchecked by default, so that my Bill image is never sent without my explicit consent.
8. As a diner who wants to help the developer fix a tricky Bill layout, I want to check the opt-in photo box, so that a compressed copy of the scanned Bill photo is included with my Scan Issue Report.
9. As a diner who splits a Bill with friends, I want Participant names and Allocations to be completely excluded from every Scan Issue Report, so that personal details about who ate or paid for what are never transmitted.
10. As a diner, I want my raw device ID and IP address to be excluded from the forwarded Telegram message, so that diagnostic alerts do not store unnecessary identifiers.
11. As a diner who just submitted a Scan Issue Report, I want the button to change to a disabled **Reported ✓** state for the current scan, so that I know it went through and cannot accidentally double-submit.
12. As a diner who starts a fresh Bill scan later, I want the **Reported ✓** lock to reset automatically, so that I can report an issue on a different scan if needed.
13. As a diner whose Scan Issue Report fails to send (due to network error, rate limit, or backend unavailability), I want to see a clear non-blocking error message inside the modal without losing my Bill Items or Adjustments, so that I can continue splitting my Bill uninterrupted.
14. As the developer, I want Scan Issue Reports delivered directly to my private Telegram chat via server-side credentials, so that I get instant mobile alerts without building or hosting a separate database or admin dashboard.
15. As the developer receiving a Scan Issue Report for a Bill total mismatch, I want to see the Bill category, currency symbol, parsed Items (name, price, quantity), Adjustments (name, value, inclusive status), tip settings, computed total, expected total, difference, app version, platform, and user note, so that I can reproduce the exact parsing bug.
16. As the developer receiving a Scan Issue Report with an attached Bill photo and a long list of Items, I want the photo sent with a concise summary caption and the full Item/Adjustment breakdown sent as a threaded reply to that photo message, so that long Bills are never truncated or rejected by Telegram's caption character limit.
17. As the developer operating a public serverless endpoint, I want per-device (3/hour) and per-IP (10/day) rate limiting backed by Upstash Redis that fails closed when Redis is unavailable, so that attackers cannot spam my Telegram chat.
18. As the developer, I want strict server-side payload validation (trigger allowlist, note length cap, Item/Adjustment count caps, MIME-type and 350 KB size cap on photos, HTML escaping, and a silent honeypot field), so that bots and malformed payloads cannot abuse or inject markup into my Telegram messages.
19. As a user reading Splat's Privacy Policy, I want a clear disclosure explaining that voluntarily submitted Scan Issue Reports and optional opt-in Bill photos are used solely to debug scan issues and are deleted once resolved, so that Splat's privacy commitments remain accurate and transparent.

## Implementation Decisions

- **Entry Points (Strictly Scoped)**:
  - Add the **Report Issue** trigger in only two UI locations: the Capture screen OCR error banner (when the error is eligible) and the Edit screen Bill total mismatch banner. Do **not** add a general bug-report link in the app navigation menu.
  - Determine OCR error eligibility via an explicit helper that excludes quota/paywall and rate-limit errors (e.g., scan limit reached / rate limit reached) and allows all other scan failures (including timeouts, server errors, billing unavailability, and false-negative invalid-Bill rejections).
- **Client Store & Modal State**:
  - Track a per-scan `scanIssueReported` boolean in client store state, initialized to `false`, set to `true` after a successful submission, and reset to `false` whenever a new scan starts or the Bill is reset.
  - Expose a store action that assembles the stripped diagnostic payload from current Bill state:
    - Always includes: `trigger` (`ocr_error` | `total_mismatch`), `deviceId` (for server-side rate limiting only), `appVersion`, `platform` (`web` | `ios` | `android`), optional `note` (trimmed, ≤ 500 chars), and hidden honeypot field (empty string in UI).
    - When `trigger === 'ocr_error'`: includes `ocrError`.
    - When `trigger === 'total_mismatch'`: includes stripped Bill diagnostics (`category`, `currencySymbol`, `items` mapped strictly to `{ name, price, quantity }`, `adjustments` mapped strictly to `{ name, value, included }`, `tipInput`, `tipType`, `tipAmount`, `computedTotal`, `expectedTotal`, `diff`).
    - When the user opts in to attach the Bill photo and a scanned image is available: compresses/resizes the image client-side before sending so it fits comfortably under the 350 KB cap.
    - Explicitly excludes `participants`, `assignedTo`, `assignedQuantities`, and `billName`/user-edited personal metadata unless strictly needed (keep Bill snapshot strictly structural: category, currency, items, adjustments, tip, totals).
  - Always send reports to the serverless backend (`POST /api/report-bug`) using the configured API base URL; never expose Telegram tokens in client environment variables.
- **Serverless Endpoint (`POST /api/report-bug`)**:
  - Reuse the existing CORS preflight and Upstash Redis billing storage utilities so environment/test namespacing stays consistent with existing API endpoints.
  - **Honeypot**: If the hidden honeypot field is non-empty, return `200 { ok: true }` immediately without touching Redis or Telegram.
  - **Validation & Caps**:
    - Reject non-POST methods (`405`), missing/invalid `deviceId` (`400`), invalid `trigger` (`400`), oversized `note` > 500 chars (`400`), excessive `items` (> 100) or `adjustments` (> 30) (`400`).
    - When `image` is provided: validate base64 data URL MIME type (`image/jpeg`, `image/png`, or `image/webp` only) and verify decoded byte length ≤ 350 KB (`413` if exceeded).
  - **Rate Limiting (Fail Closed)**:
    - Enforce max **3 reports per hour** per `deviceId` and max **10 reports per day** per client IP in Upstash Redis; return `429` with a friendly message when exceeded.
    - If Redis is unavailable or unconfigured, fail closed with `503`.
  - **Telegram Delivery**:
    - Require server-only `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` environment variables (return `503` if missing; document both in environment example template).
    - Escape all dynamic values for HTML (`&`, `<`, `>`) and send with `parse_mode: 'HTML'` (or plain text) to prevent markup injection. Never include raw `deviceId` or client IP in the Telegram message.
    - **Without photo**: send a single `sendMessage` containing the summary and stripped Bill diagnostics (truncated safely below Telegram's 4,096-character limit if needed).
    - **With photo**: send `sendPhoto` (multipart form data with the decoded image buffer and a concise summary caption ≤ 1,024 chars), then if there is a full Item/Adjustment breakdown, send a follow-up `sendMessage` with `reply_to_message_id` pointing to the photo's message ID.
    - Apply an outbound fetch timeout and return a graceful `503` if Telegram returns a non-OK status.
- **Privacy Policy Update**:
  - Update the Privacy Policy page to state that when a user voluntarily submits a **Scan Issue Report** and explicitly checks the opt-in photo box, the stripped Bill diagnostics and optional Bill photo are transmitted to the developer's private triage channel solely to investigate and fix OCR issues, and attached photos are deleted once the issue is resolved.

## Testing Decisions

- **What makes a good test**: Tests exercise external, observable behavior through public HTTP handler, store action, and component seams without coupling to private formatting helpers or internal implementation details.
- **Modules and seams tested**:
  1. **Serverless Report API Seam (Vitest)**: Invoke the `/api/report-bug` handler directly with mocked Upstash Redis and mocked `fetch` (Telegram Bot API), covering:
     - Method/CORS handling and required field validation (`deviceId`, `trigger`, `note` length cap, `items`/`adjustments` caps).
     - Photo validation (accepted MIME types, rejected non-image types, > 350 KB rejected with `413`).
     - Silent honeypot short-circuit (`200` with zero Telegram or Redis calls).
     - Per-device (`3/hr`) and per-IP (`10/day`) rate limits returning `429`.
     - Fail-closed `503` when Redis is unavailable, Telegram env vars are missing, or Telegram returns an error.
     - Text-only `sendMessage` vs photo `sendPhoto` + threaded `sendMessage` (`reply_to_message_id`) behavior.
     - HTML escaping of user notes/Item names and verification that Participant names, Allocations, raw `deviceId`, and IP never appear in Telegram requests.
  2. **Client Store Submission Seam (Vitest)**: Exercise the store's eligibility helper and submission action with mocked `fetch`, covering:
     - Hiding reporting for quota and rate-limit `ocrError`s; enabling it for timeouts, server errors, billing outages, and false-negative invalid-Bill errors.
     - Building stripped Bill diagnostics without Participants or Allocations.
     - Omitting photo by default and attaching compressed photo only when explicitly opted in.
     - Setting `scanIssueReported = true` on success, resetting on `reset()` / new scan, and preserving Bill state on failure.
  3. **UI Entry Points & Modal Seam (Vitest + `@vue/test-utils`)**:
     - Capture OCR error banner renders **Report Issue** for eligible errors and hides it for quota/rate-limit errors.
     - Edit screen mismatch banner renders **Report Issue** when computed total differs from expected total.
     - Report modal defaults opt-in photo checkbox to unchecked, allows submitting with an empty note, transitions to disabled **Reported ✓** on success, and renders a non-blocking error on failure.
- **Prior art**: Follows existing serverless handler tests (`api/ocr.test.ts`, `api/billing-security.test.ts`) and client store tests (`src/store.test.ts`) using Vitest and `vi.spyOn(globalThis, 'fetch')`.

## Out of Scope

- General bug reporting or feedback entry points in the main app menu or settings drawer.
- Automatic background crash/error telemetry without explicit user action.
- Storing Scan Issue Reports in a database, admin dashboard, or automatic GitHub Issue creation.
- Two-way support chat or email replies back to the reporting user (Splat remains account-free and collects no email address).

## Further Notes

- Grounded in `ADR-0008` (Scan Issue Reporting via Telegram with Opt-In Bill Photos) and the **Scan Issue Report** glossary entry in `CONTEXT.md` and `UBIQUITOUS_LANGUAGE.md`.
- Deployment requires setting `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` in Vercel production environment variables (created via Telegram `@BotFather` and getting your private chat ID).
- Intended to be implemented as a single cohesive vertical slice in one Pull Request.

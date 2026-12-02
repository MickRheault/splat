# 01: Add Scan Issue Reporting via Telegram with opt-in Bill photo

**Parent:** #76

**What to build:** Deliver the complete end-to-end **Scan Issue Report** flow in a single vertical slice so users can report real OCR scan failures or Bill total mismatches directly to a private Telegram Bot chat while preserving Splat's privacy and anti-abuse guarantees.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

## Acceptance criteria

- [ ] The Capture screen OCR error banner displays a **Report Issue** button for eligible scan failures (timeouts, server/API errors, billing outages, and false-negative invalid-Bill rejections) and **hides** it for quota/paywall and per-minute rate-limit errors.
- [ ] The Edit screen Bill total mismatch banner displays a **Report Issue** button whenever the computed Bill total differs from the extracted expected total.
- [ ] No general bug-reporting link is added to the app menu or settings drawer.
- [ ] Clicking **Report Issue** opens a compact modal with an optional note input (max 500 characters) and an **unchecked-by-default** opt-in checkbox to attach a compressed copy of the scanned Bill photo.
- [ ] Submitting a Scan Issue Report sends stripped Bill diagnostics (`trigger`, `appVersion`, `platform`, optional `note`, `ocrError` or Bill `category`/`currencySymbol`/`items`/`adjustments`/tip/totals) and never includes Participant names or Allocations.
- [ ] After a successful submission, the trigger reflects a disabled **Reported ✓** state for the current scan until a new scan or Bill reset occurs; failed submissions show a non-blocking error inside the modal without losing Bill state.
- [ ] `POST /api/report-bug` enforces method/CORS checks, strict field and size validation (note ≤ 500 chars, Items ≤ 100, Adjustments ≤ 30, JPEG/PNG/WebP photo ≤ 350 KB returning `413` if oversized), silent honeypot handling (`200` with zero side effects), and HTML escaping.
- [ ] `POST /api/report-bug` enforces Upstash Redis rate limiting of 3 reports/hour per `deviceId` and 10 reports/day per IP (`429`), failing closed (`503`) if Redis is unavailable or Telegram credentials/delivery fail, and never includes raw `deviceId` or IP in Telegram messages.
- [ ] Telegram delivery uses server-only `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` (documented in the environment example template), sending a single `sendMessage` when no photo is attached, or `sendPhoto` (concise caption ≤ 1,024 chars) plus a threaded `sendMessage` (`reply_to_message_id`) for full Item/Adjustment diagnostics when a photo is attached.
- [ ] The Privacy Policy page is updated to clearly disclose voluntary Scan Issue Reports and that opt-in Bill photos are used solely to debug OCR issues and deleted once resolved.
- [ ] Automated Vitest tests cover all three seams: serverless `/api/report-bug` handler (validation, honeypot, rate limits, fail-closed, Telegram delivery, privacy stripping), client store eligibility & submission state, and UI entry points + report modal behavior.

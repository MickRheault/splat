# PRD: Inclusive Adjustments and OCR Adjustment Reconciliation

Status: ready-for-agent

## Problem Statement

When scanning a physical Bill from a tax-inclusive region (such as Thailand 7% VAT, European TVA/IVA/MwSt, UK VAT, or Australian GST), the printed Bill shows a tax breakdown line whose amount is already embedded inside each Item's price (so `Sub Total` equals `Amount Due`). Currently, SPLAT extracts that printed VAT line as a normal additive Adjustment and adds it on top of the Items subtotal a second time. For example, on a Bill with Items totaling `2,750.00`, `VAT: 179.91` (`2,750 × 7/107`), and `Amount Due: 2,750.00`, SPLAT computes a Total Bill of `2,929.91`, overcharges Participants by `179.91`, and displays a misleading yellow mismatch banner blaming scanned Item prices.

In addition, printed Bills often include zero-value summary rows (such as `Discount Details: 0.00`), which SPLAT extracts and displays as useless `$0.00` Adjustment rows in the Bill editor and digital receipt summary. Finally, when a real mismatch occurs after an AI scan, the mismatch banner only tells the user to check Item prices or rounding lines, without mentioning that the AI scan may have misread a number or pointing the user to Fees & Taxes.

## Solution

Support **Inclusive Adjustments** across OCR extraction, deterministic auto-reconciliation, split math, editing UI, and share summaries, while filtering out zero-value scanned Adjustments:

- Recognize and preserve tax-inclusive breakdown lines (e.g., VAT already included in Item prices) as **Inclusive Adjustments** (`included: true`) so the digital receipt and plain-text share summary match the physical Bill without double-counting them in the Bill total or Participant shares.
- Provide a one-tap `Incl.` / `+ Add` toggle on every Adjustment row in the Bill editor so users can easily override OCR classification if needed.
- Filter out zero-value (`0.00`) Adjustments returned by OCR while preserving manual `+ Add Line` creation starting at `0.00`.
- Strengthen both the OCR prompt and client-side deterministic auto-reconciliation to catch single or multiple inclusive tax lines as well as over-marked exclusive taxes.
- Clarify the total-mismatch warning banner to tell the user the AI scan may have misread a number and direct them to check Item prices, fees/taxes, or rounding lines.

## User Stories

1. As a diner splitting a tax-inclusive Bill, I want SPLAT to recognize that printed VAT is already included in Item prices, so that the Total Bill equals the printed Amount Due instead of double-charging VAT.
2. As a diner reviewing a scanned Bill, I want included VAT to remain visible on SPLAT's digital receipt marked as `(INCL.)`, so that the digital receipt mirrors the physical Bill.
3. As a diner checking my split, I want Inclusive Adjustments to be excluded from the Bill total and from each Participant's proportional Adjustments/Fees calculation, so that no Participant is overcharged.
4. As a user editing a scanned Bill, I want a one-tap `Incl.` / `+ Add` toggle on each Adjustment row under Fees & Taxes, so that I can quickly correct an Adjustment if the AI misclassified whether it was included or added on top.
5. As a user toggling an Adjustment between `Incl.` and `+ Add`, I want the Total Bill, mismatch banner, and Participant breakdowns to recalculate immediately, so that I see live feedback.
6. As a user scanning a Bill that prints `Discount Details: 0.00` or `Tip: 0.00`, I want zero-value scanned Adjustments to be dropped automatically, so that my Fees & Taxes list and digital receipt stay uncluttered.
7. As a user manually adding a new fee or discount via `+ Add Line`, I want the new Adjustment row to start at `0.00` and stay visible while I type a value, so that manual entry continues to work smoothly.
8. As a diner splitting a Bill with mixed Adjustments (e.g., an additive discount or service charge plus an inclusive VAT breakdown), I want additive Adjustments to apply to the Bill total while the Inclusive Adjustment stays informational, so that mixed Bills compute accurately.
9. As a diner in a country with multiple included tax rates (e.g., `TVA 10%` and `TVA 20%` on the same Bill), I want deterministic auto-reconciliation to mark all included tax lines as Inclusive Adjustments when excluding them matches the printed total, so that multi-rate tax-inclusive Bills reconcile automatically.
10. As a diner splitting a tax-exclusive Bill (e.g., US Sales Tax added on top), I want deterministic auto-reconciliation to flip an erroneously marked `included: true` tax Adjustment back to additive (`included: false`) when adding it matches the printed total, so that tax-exclusive Bills are never undercharged.
11. As a user reviewing a Bill where the AI misread an Item price by an amount that coincidentally matches a non-tax Adjustment (like a Service Charge or Discount), I want deterministic auto-reconciliation to only auto-toggle tax-named Adjustments, so that real scan mistakes on non-tax lines are not silently hidden.
12. As a diner sharing a split summary in a group chat, I want Inclusive Adjustments to appear in the bottom receipt totals section labeled `(included)` and NOT inside each Participant's extra `Adjustments/Fees` line, so that the shared summary is clear and matches the Bill.
13. As a user loading previously saved Bills from history that do not have an `included` property on their Adjustments, I want those Bills to default to additive (`included: false`), so that saved history remains 100% backwards-compatible.
14. As a user encountering a genuine mismatch between SPLAT's calculated Total Bill and the printed Bill total after a scan, I want the warning banner to say that the AI scan may have misread a number and remind me to check Item prices, fees/taxes, or rounding lines, so that I know where to look right away.

## Implementation Decisions

- **Adjustment Data Model**: Extend the `Adjustment` domain interface with an optional boolean `included` property (`included?: boolean`, defaulting to `false` when absent for full backwards compatibility with saved Bills and existing callers). Follow ADR-0007.
- **Total & Split Math**: Update additive Adjustment summation in both the live reactive store (`totalAdjustments`) and the pure history breakdown calculator (`calculateSplitBreakdown`) to skip any Adjustment where `included === true`. Because `totalBill` and `billBreakdown` derive from `totalAdjustments`, Inclusive Adjustments are automatically excluded from Total Bill and proportional Participant fee shares.
- **Zero-Value OCR Filtering**: When parsing OCR results in the store, discard any scanned Adjustment whose numeric value equals `0`. Do not remove manually added `0.00` Adjustments created via the editor's add-adjustment action.
- **OCR Prompt Contract (Both Paths)**: Update both the serverless OCR endpoint prompt and the development direct-Gemini OCR prompt (or extract a shared prompt builder) to:
  - Instruct the model to omit zero-value (`0.00`) tax/discount/fee lines from `adjustments`.
  - Instruct the model to include an `"included": true` boolean on tax/VAT/GST adjustments that are already included in Item prices (where `Sub Total` already contains the tax), and `"included": false` (or omit it) for additive charges/discounts.
  - Clarify the verification equation: `sum(items price) + sum(non-included adjustments value) + tip = total`.
- **Deterministic Auto-Reconciliation**: Upgrade the post-OCR reconciliation step in the store (when `expectedTotal` is present and the current calculated total differs from `expectedTotal` by more than exact cent parity):
  - Identify tax-named Adjustments via a case-insensitive matcher covering common international tax labels (`vat`, `tax`, `gst`, `hst`, `pst`, `qst`, `tva`, `iva`, `mwst`, `btw`, `sst`, `ctax`, `consumption tax`, `iva`, `igv`, `impuesto`, `steuer`, `impôt`).
  - **Pass 1 (Mark included)**: Test marking a single additive tax-named Adjustment as `included: true`; if none reconciles alone, test non-empty subsets of additive tax-named Adjustments (to support multi-rate Bills like `TVA 10%` + `TVA 20%`). Apply the match if it reconciles exactly to `expectedTotal`.
  - **Pass 2 (Reverse — unmark over-marked included)**: If still unmatched, test flipping single or subsets of `included: true` tax-named Adjustments back to `included: false` to catch tax-exclusive Bills mistakenly flagged as inclusive.
  - **Pass 3 (Existing sign-flip)**: Preserve the existing single-adjustment sign-flip reconciliation (e.g., rounding `-0.20` -> `+0.20`) applied to additive (`!included`) Adjustments, plus a combined check of sign-flipping one non-tax additive Adjustment together with marking tax-named Adjustment(s) as `included: true`.
  - Never auto-mark non-tax Adjustments (e.g., Service Charge, Discount) as `included: true`.
- **Edit Screen UI**:
  - In the Fees & Taxes editor list, add a compact one-tap toggle button on every Adjustment row switching `adj.included` between `Incl.` (active inclusive style) and `+ Add` (additive style), and expose a store helper (`toggleAdjustmentIncluded`) for clean state updates.
  - In the digital receipt totals card, display Adjustments with `adj.included === true` using a `(INCL.)` suffix (e.g., `VAT (INCL.): $179.91`) in muted/italic styling so it is visually distinct from additive lines.
  - Update the total mismatch banner helper text to: `"The AI scan may have misread a number. Check item prices, fees/taxes, or rounding lines."`
- **Plain-Text Share Summary**: In `shareTextSummary`, format bottom receipt Adjustment lines with `(included)` when `adj.included === true` (e.g., `🏛️ VAT (included): $179.91`), while Participant-level `Adjustments/Fees` continues to reflect only additive Adjustments (`p.tax !== 0`).

## Testing Decisions

- **What makes a good test**: Tests verify external observable behavior through public module seams (store state/computed outputs, OCR HTTP handler request/response, and rendered Edit view DOM), avoiding assertions on private helper internals.
- **Modules and seams tested**:
  1. **Store & Split Math Seam** (primary, existing Vitest suite): Exercise `store.parseWithGemini` (with mocked `fetch`), `totalAdjustments`, `totalBill`, `billBreakdown`, `calculateSplitBreakdown`, `toggleAdjustmentIncluded`, and `shareTextSummary` across:
     - Thai VAT-inclusive Bill (`2,750.00` items + `179.91` VAT + `0.00` Discount Details + `2,750.00` total) both when Gemini returns `included: true` and when Gemini omits `included`.
     - Zero-value OCR Adjustment dropping vs manual `addAdjustment` retention.
     - Mixed additive + inclusive Bill (e.g., Discount `-50` + inclusive VAT `62.15`).
     - Multi-rate inclusive tax Bill (e.g., `TVA 10%` + `TVA 20%`).
     - Reverse reconciliation on tax-exclusive Bill where Gemini mistakenly sets `included: true`.
     - Safety guard ensuring non-tax Adjustments (e.g., Service Charge) are never auto-marked `included: true`.
     - Existing inverted rounding sign reconciliation regression coverage.
     - Backwards compatibility with saved Bills missing `included`.
     - Share text formatting (`VAT (included)` in receipt footer; absent from Participant extra fees).
  2. **Serverless OCR API Seam** (existing Vitest suite): Invoke the `/api/ocr` handler with mocked `fetch` and assert the Gemini prompt payload instructs `included: true` handling and omitting `0.00` adjustments.
  3. **Edit Screen UI Seam** (lightweight Vitest + `@vue/test-utils` component test): Mount the Edit view with an Inclusive Adjustment and an additive Adjustment, verify `VAT (INCL.)` rendering, clicking the `Incl.` / `+ Add` toggle updates `TOTAL BILL` live, and verify the mismatch banner shows `"The AI scan may have misread a number. Check item prices, fees/taxes, or rounding lines."` only when `totalBill` differs from `expectedTotal`.
- **Prior art**: Follows existing `store.test.ts` (including the existing Andre table 15 auto-reconciliation test) and `api/ocr.test.ts` patterns using Vitest and `vi.spyOn(globalThis, 'fetch')`.

## Out of Scope

- Inferring missing currency symbols (e.g., guessing `฿` from Thai product names or 7% VAT when no currency symbol is printed on the Bill).
- Changing Item name input field widths or multi-line wrapping on the Edit screen (e.g., visual clipping of long Item names like `Oeuf mimosa (Deviled egg)`).
- Changing how `expectedTotal` interacts with user-entered tips added manually after scanning.

## Further Notes

- Grounded in `ADR-0007` (Inclusive Adjustments) and updated `CONTEXT.md` / `UBIQUITOUS_LANGUAGE.md` domain definitions.
- Note that the current repository contains two duplicated copies of the OCR prompt (serverless API and client dev fallback); keeping them synchronized (ideally via a shared prompt constant/helper) prevents future prompt drift.

# 02: OCR prompt and deterministic auto-reconciliation for Inclusive Adjustments and zero-value Adjustments

**Parent:** #73

**What to build:** Prevent tax-inclusive VAT/GST double-counting and zero-value scanned Adjustment clutter during Bill scanning using defense in depth across both the AI OCR prompt (serverless and dev direct paths) and deterministic post-OCR auto-reconciliation.

**Blocked by:** #74 (01: Support Inclusive Adjustments in Bill math, Edit screen, and Share text)

**Status:** ready-for-agent

## Acceptance criteria

- [ ] Both the serverless OCR prompt and the dev direct-Gemini prompt instruct the model to mark already-included tax/VAT/GST lines with `"included": true`, omit zero-value (`0.00`) adjustments, and satisfy `sum(items price) + sum(non-included adjustments value) + tip = total`.
- [ ] Post-OCR parsing drops scanned Adjustments whose numeric value equals `0`, while manually calling `addAdjustment` (`+ Add Line`) continues to allow `0.00` rows.
- [ ] Deterministic auto-reconciliation marks a single or multiple additive tax-named Adjustments (`VAT`, `Tax`, `GST`, `TVA`, `IVA`, `MwSt`, `HST`, `PST`, `QST`, `BTW`, `SST`, etc.) as `included: true` when excluding them reconciles to `expectedTotal`.
- [ ] Deterministic auto-reconciliation flips erroneously marked `included: true` tax-named Adjustments back to `included: false` when adding them reconciles to `expectedTotal` (tax-exclusive Bills).
- [ ] Deterministic auto-reconciliation never auto-marks non-tax Adjustments (such as Service Charge or Discount) as `included: true`.
- [ ] Existing inverted rounding/discount sign-flip auto-reconciliation continues to work (including combined with inclusive tax lines).
- [ ] Automated tests cover the OCR API prompt seam and all store reconciliation scenarios (Thai 7% VAT inclusive Bill with `0.00` Discount Details, mixed discount + inclusive VAT, multi-rate TVA 10% + 20%, over-marked exclusive US tax, non-tax safety guard, and inverted rounding sign).

# 01: Support Inclusive Adjustments in Bill math, Edit screen, and Share text

**Parent:** #73

**What to build:** Support Inclusive Adjustments (`included: true`) across SPLAT's Bill totals, Participant split breakdown, saved-Bill history calculations, Edit screen, and plain-text share summary so tax-inclusive breakdown lines remain visible on the digital receipt without being double-counted. Also update the total-mismatch warning banner text to clarify that the AI scan may have misread a number and direct users to check item prices, fees/taxes, or rounding lines.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

## Acceptance criteria

- [ ] `Adjustment` supports an optional `included` boolean (defaulting to `false` for backwards compatibility with existing Bills and saved history).
- [ ] `totalAdjustments`, `totalBill`, `billBreakdown`, and `calculateSplitBreakdown` exclude Adjustments with `included: true` from additive totals and proportional Participant shares.
- [ ] The Edit screen Fees & Taxes list displays a one-tap `Incl.` / `+ Add` toggle button on every Adjustment row that toggles `included` and immediately recalculates `TOTAL BILL` and Participant shares.
- [ ] The Edit screen digital receipt displays Inclusive Adjustments with a `(INCL.)` label in muted/italic styling without adding them to `TOTAL BILL`.
- [ ] The plain-text share summary displays non-zero Inclusive Adjustments in the bottom receipt summary labeled `(included)` and excludes them from each Participant's extra `Adjustments/Fees` line.
- [ ] When `totalBill` differs from `expectedTotal` by more than `0.01`, the warning banner helper text reads: `"The AI scan may have misread a number. Check item prices, fees/taxes, or rounding lines."`
- [ ] Automated tests verify store totals/breakdowns, backwards compatibility, share text output, and Edit screen UI rendering/toggling.

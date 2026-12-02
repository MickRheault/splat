import type { Adjustment } from '../store'

const TAX_ADJUSTMENT_REGEX =
  /(?:^|[\s(/\-_.,:%\d])(vat|tax(?:es)?|gst|hst|pst|qst|tva|iva|mwst|btw|sst|ctax|consumption\s+tax|igv|impuestos?|steuern?|imp[oô]ts?)(?:$|[\s)/\-_.,:(%\d])/i

const NON_TAX_OVERRIDE_REGEX = /\b(discount|refund|credit|pre[-\s]?tax|ex[-\s]?tax)\b/i

const MAX_SUBSET_CANDIDATES = 10

const toCents = (value: number): number => Math.round(value * 100)

export const isTaxAdjustmentName = (name: string): boolean => {
  const normalized = name || ''
  if (NON_TAX_OVERRIDE_REGEX.test(normalized)) return false
  return TAX_ADJUSTMENT_REGEX.test(normalized)
}

function findReconcilingSubset(
  candidates: Adjustment[],
  baseTotal: number,
  direction: 1 | -1,
  targetCents: number
): Adjustment[] | null {
  const capped = candidates.slice(0, MAX_SUBSET_CANDIDATES)

  // Prefer single-Adjustment match before multi-Adjustment subsets
  for (const adj of capped) {
    if (toCents(baseTotal + direction * adj.value) === targetCents) {
      return [adj]
    }
  }

  const totalMasks = 1 << capped.length
  for (let mask = 1; mask < totalMasks; mask++) {
    if ((mask & (mask - 1)) === 0) continue // singletons already checked
    let subsetSum = 0
    for (let i = 0; i < capped.length; i++) {
      if (mask & (1 << i)) subsetSum += capped[i].value
    }
    if (toCents(baseTotal + direction * subsetSum) === targetCents) {
      return capped.filter((_, i) => Boolean(mask & (1 << i)))
    }
  }

  return null
}

function computeFlippedTotal(baseTotal: number, adj: Adjustment): number {
  return baseTotal - 2 * adj.value
}

export function reconcileScannedAdjustments(
  adjustments: Adjustment[],
  computedSubtotal: number,
  tipInput: number,
  expectedTotal: number
): void {
  const additiveTotal = adjustments.reduce(
    (sum, adj) => (adj.included ? sum : sum + (Number(adj.value) || 0)),
    0
  )
  const baseTotal = computedSubtotal + additiveTotal + tipInput
  const currentCents = toCents(baseTotal)
  const targetCents = toCents(expectedTotal)
  if (currentCents === targetCents) return

  const positiveAdditiveTaxAdjustments = adjustments.filter(
    adj => !adj.included && adj.value > 0 && isTaxAdjustmentName(adj.name)
  )

  // Pass 1: Mark single or multiple positive additive tax-named Adjustments as included
  if (currentCents > targetCents) {
    const inclusiveMatch = findReconcilingSubset(
      positiveAdditiveTaxAdjustments,
      baseTotal,
      -1,
      targetCents
    )
    if (inclusiveMatch) {
      inclusiveMatch.forEach(adj => { adj.included = true })
      return
    }
  }

  // Pass 2: Flip erroneously marked included positive tax-named Adjustments back to additive
  if (currentCents < targetCents) {
    const positiveIncludedTaxAdjustments = adjustments.filter(
      adj => adj.included && adj.value > 0 && isTaxAdjustmentName(adj.name)
    )
    const exclusiveMatch = findReconcilingSubset(
      positiveIncludedTaxAdjustments,
      baseTotal,
      1,
      targetCents
    )
    if (exclusiveMatch) {
      exclusiveMatch.forEach(adj => { adj.included = false })
      return
    }
  }

  // Pass 3a: Flip sign of a single additive Adjustment (e.g. rounding -0.20 -> +0.20)
  for (const adj of adjustments) {
    if (adj.included) continue
    if (toCents(computeFlippedTotal(baseTotal, adj)) === targetCents) {
      adj.value = -adj.value
      return
    }
  }

  // Pass 3b: Combine sign-flipping one additive non-tax Adjustment with marking tax-named Adjustment(s) included
  if (positiveAdditiveTaxAdjustments.length > 0) {
    for (const adj of adjustments) {
      if (adj.included || isTaxAdjustmentName(adj.name)) continue
      const flippedTotal = computeFlippedTotal(baseTotal, adj)
      if (toCents(flippedTotal) <= targetCents) continue
      const combinedMatch = findReconcilingSubset(
        positiveAdditiveTaxAdjustments,
        flippedTotal,
        -1,
        targetCents
      )
      if (combinedMatch) {
        adj.value = -adj.value
        combinedMatch.forEach(taxAdj => { taxAdj.included = true })
        return
      }
    }
  }
}

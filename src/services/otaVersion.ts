const parseSegments = (version: string): number[] => {
  const core = String(version ?? '').trim().replace(/^v/i, '').split(/[-+]/)[0] ?? ''
  if (!core || !/^\d+(\.\d+)*$/.test(core)) return []
  return core.split('.').map(part => Number.parseInt(part, 10))
}

/**
 * Compares two dotted numeric versions. Returns 1 when `a` is newer than `b`,
 * -1 when older, and 0 when equal. Unparseable versions compare as equal so an
 * OTA manifest with a malformed version never overwrites a native bundle.
 */
export function compareVersions(a: string, b: string): number {
  const left = parseSegments(a)
  const right = parseSegments(b)
  if (left.length === 0 || right.length === 0) return 0
  const length = Math.max(left.length, right.length)
  for (let i = 0; i < length; i++) {
    const l = left[i] ?? 0
    const r = right[i] ?? 0
    if (l > r) return 1
    if (l < r) return -1
  }
  return 0
}

export function isNewerVersion(candidate: string, current: string): boolean {
  return compareVersions(candidate, current) > 0
}

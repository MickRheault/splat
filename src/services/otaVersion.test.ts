import { describe, expect, test } from 'vitest'
import { compareVersions, isNewerVersion } from './otaVersion'

describe('OTA version comparison', () => {
  test('applies only newer manifest versions', () => {
    expect(isNewerVersion('0.0.228', '0.0.227')).toBe(true)
    expect(isNewerVersion('0.0.227', '0.0.228')).toBe(false)
    expect(isNewerVersion('0.0.228', '0.0.228')).toBe(false)
  })

  test('does not downgrade a higher native marketing version', () => {
    expect(isNewerVersion('0.0.227', '1.0.1')).toBe(false)
    expect(isNewerVersion('0.10.0', '0.9.9')).toBe(true)
    expect(isNewerVersion('1.0.10', '1.0.9')).toBe(true)
  })

  test('handles leading v, suffixes and shorter versions', () => {
    expect(isNewerVersion('v0.0.229', '0.0.228')).toBe(true)
    expect(isNewerVersion('1.0.0-beta.1', '0.9.0')).toBe(true)
    expect(isNewerVersion('1.0', '1.0.0')).toBe(false)
    expect(isNewerVersion('2.0', '2.0.0')).toBe(false)
  })

  test('treats malformed versions as equal (never applies)', () => {
    expect(compareVersions('', '1.0.0')).toBe(0)
    expect(isNewerVersion('latest', '1.0.0')).toBe(false)
    expect(isNewerVersion('1.0.0', 'not-a-version')).toBe(false)
  })
})

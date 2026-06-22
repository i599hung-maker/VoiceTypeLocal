import { describe, expect, it } from 'vitest'
import { dedupeFileNames } from '../../src/main/export-filenames'

describe('dedupeFileNames', () => {
  it('returns unique names unchanged, preserving order', () => {
    expect(dedupeFileNames(['a.txt', 'b.txt', 'c.txt'])).toEqual(['a.txt', 'b.txt', 'c.txt'])
  })
  it('disambiguates duplicates before the extension', () => {
    expect(dedupeFileNames(['a.txt', 'a.txt'])).toEqual(['a.txt', 'a (2).txt'])
  })
  it('increments across three or more collisions in order', () => {
    expect(dedupeFileNames(['a.txt', 'a.txt', 'b.txt', 'a.txt'])).toEqual([
      'a.txt', 'a (2).txt', 'b.txt', 'a (3).txt'
    ])
  })
  it('does not collide across different extensions', () => {
    expect(dedupeFileNames(['a.txt', 'a.srt', 'a.md'])).toEqual(['a.txt', 'a.srt', 'a.md'])
  })
  it('treats case-insensitively (macOS filesystem)', () => {
    expect(dedupeFileNames(['A.txt', 'a.txt'])).toEqual(['A.txt', 'a (2).txt'])
  })
  it('handles names without an extension', () => {
    expect(dedupeFileNames(['a', 'a'])).toEqual(['a', 'a (2)'])
  })
  it('returns empty for empty input', () => {
    expect(dedupeFileNames([])).toEqual([])
  })
})

/**
 * Disambiguate duplicate filenames within a single batch by inserting
 * ` (2)`, ` (3)`, … before the extension. Case-insensitive (macOS FS is
 * case-insensitive, so `A.txt` and `a.txt` would otherwise overwrite).
 * Order is preserved; the returned array has the same length as the input.
 */
export function dedupeFileNames(names: string[]): string[] {
  const used = new Set<string>()
  return names.map(name => {
    if (!used.has(name.toLowerCase())) {
      used.add(name.toLowerCase())
      return name
    }
    const dot = name.lastIndexOf('.')
    const stem = dot === -1 ? name : name.slice(0, dot)
    const ext = dot === -1 ? '' : name.slice(dot)
    let n = 2
    let candidate = `${stem} (${n})${ext}`
    while (used.has(candidate.toLowerCase())) {
      n++
      candidate = `${stem} (${n})${ext}`
    }
    used.add(candidate.toLowerCase())
    return candidate
  })
}

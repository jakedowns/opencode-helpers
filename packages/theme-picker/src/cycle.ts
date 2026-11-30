// Pure cycling logic: no fs, no OpenCode types, so it stays easy to test.

export type Direction = 1 | -1

export const SYSTEM_THEME = "system"

/** Trim, drop blanks, and keep the first occurrence of each name. */
export function normalizeNames(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push(name)
  }
  return out
}

/**
 * The ring the keys walk: built-ins and custom themes alphabetically, with
 * `system` last so it is a deliberate stop rather than the first hit.
 */
export function cycleOrder(...groups: readonly (readonly string[])[]): string[] {
  const all = normalizeNames(groups.flat()).filter((name) => name !== SYSTEM_THEME)
  all.sort((a, b) => a.localeCompare(b))
  return [...all, SYSTEM_THEME]
}

/**
 * Next/previous theme name. An unknown current (a theme deleted since it was
 * picked, or no config at all) starts at either end of the ring.
 */
export function step(order: readonly string[], current: string | undefined, direction: Direction = 1): string | undefined {
  if (order.length === 0) return undefined
  const at = current ? order.indexOf(current) : -1
  if (at === -1) return direction === 1 ? order[0] : order[order.length - 1]
  return order[(at + direction + order.length) % order.length]
}

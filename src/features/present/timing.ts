// How long something stays on screen when nothing is read aloud.
export const DEFAULT_FALLBACK_CPS = 14
export const MIN_DWELL_MS = 1800

export function estimateNarrationMs(text: string, cps: number): number {
  const chars = text.trim().length
  if (chars === 0) return MIN_DWELL_MS
  return Math.max(MIN_DWELL_MS, Math.round((chars / Math.max(1, cps)) * 1000))
}

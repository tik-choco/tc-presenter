import { stableStringify, verifyStringWithDid } from '@tik-choco/mistai/identity'

function signingPayload(wire: Record<string, unknown>): string {
  const unsigned = { ...wire }
  delete unsigned.signature
  return stableStringify(unsigned)
}

/** Verifies `wire.signature` against every other field, keyed by `wire.fromId`. */
export async function verifyWire(
  wire: Record<string, unknown> & { fromId?: unknown; signature?: unknown },
): Promise<boolean> {
  if (typeof wire.fromId !== 'string' || typeof wire.signature !== 'string') return false
  try {
    return await verifyStringWithDid(wire.fromId, signingPayload(wire), wire.signature)
  } catch {
    return false
  }
}

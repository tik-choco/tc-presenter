import { createRoomConsumers, createSharedNodeScope, formatMistaiError, MESSAGES_EN, MESSAGES_JA } from '@tik-choco/mistai'
import { SharedMistNode } from './mistNode'
import { getLocale } from '../i18n'
/** Reference-counted room handles on the one physical node, also used by the vault and talk sharing. */
export const createSharedNode = createSharedNodeScope(() => new SharedMistNode())
export const rooms = createRoomConsumers(createSharedNode, {
  nodeIdStorageKey: 'tc-presenter-mistllm-node-id-v1',
  requestTimeoutMs: 120_000, providerWaitTimeoutMs: 30_000,
  retry: true,
})
export function localizeNetworkError(err: unknown, fallback: string): string {
  return formatMistaiError(err, getLocale() === 'ja' ? MESSAGES_JA : MESSAGES_EN, fallback)
}

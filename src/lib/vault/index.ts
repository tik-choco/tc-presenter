// MistVault: optional encrypted backup and device sync of presentations.
// Off until the user enables it in Settings; no node is created before that.
import { createMistVaultTransport, createVault } from '@tik-choco/mistvault'
import type { VaultAdapter } from '@tik-choco/mistvault'
import { storage_add } from '@tik-choco/mistlib-web'
import { MAX_ASSET_BYTES, assetId, mergeState, parseState, talkAssets } from '../../features/chat/model'
import type { TalkState } from '../../features/chat/model'
import { applyState, getAsset, hasAsset, putAsset, readState, subscribeEdits } from '../../features/chat/store'
import { createSharedNode } from '../aiNetwork'
import { getNode, localNodeId, storage_get } from '../mistNode'

const assets = (state: TalkState) => [...new Map(state.talks.flatMap(talkAssets).map((asset) => [asset.id, asset])).values()]

const adapter: VaultAdapter<TalkState> = {
  app: 'tc-presenter',
  // Version 2 added slides. Apps that only know 1 refuse it instead of dropping them.
  schema: 'tc-presenter/vault/2',
  legacySchemas: ['tc-presenter/vault/1'],
  snapshot: async () => mergeState(await readState(), { talks: [], deleted: [] }),
  parse: parseState,
  merge: mergeState,
  apply: (next) => applyState(next),
  subscribe: subscribeEdits,
  parts: {
    maxBytes: MAX_ASSET_BYTES,
    list: (state) => assets(state).map(({ id, size }) => ({ id, size })),
    has: hasAsset,
    read: async (id) => {
      const blob = await getAsset(id)
      return blob ? new Uint8Array(await blob.arrayBuffer()) : null
    },
    write: async (id, bytes) => {
      const data = new Uint8Array(bytes)
      if ((await assetId(data)) !== id) throw new Error('Vault file does not match its id')
      const asset = assets(await readState()).find((entry) => entry.id === id)
      if (asset) await putAsset(id, new Blob([data], { type: asset.mime }))
    },
  },
}

export const vault = createVault({
  adapter,
  transport: () => createMistVaultTransport({
    createNode: () => createSharedNode(localNodeId()),
    storageAdd: async (name, bytes) => { await getNode(); return storage_add(name, bytes) },
    storageGet: async (cid) => { await getNode(); return storage_get(cid) },
  }),
})

// The app's own sharing and vault, on a browser that starts empty: the library
// of the CLI is copied in, and every change goes both ways by merging.
import { parseLinkHash, publicAssets, talkAssets, toPublic } from '../../src/features/chat/model'
import type { PublicAsset, PublicTalk, TalkLink, TalkState } from '../../src/features/chat/model'
import { dataUri } from '../../src/features/chat/assets'
import { applyState, getAsset, getShare, getTalk, hasAsset, putAsset, readState, subscribe, updateShare } from '../../src/features/chat/store'
import { shareStatus, startShareHost, subscribeShareStatus } from '../../src/features/chat/share'
import { followTalk } from '../../src/features/chat/viewer'
import { useRelays } from '../../src/lib/mistNode'
import { fetchAsset } from './files'

/** Functions of the CLI (cli/network.ts) that the page can call. */
declare global {
  interface Window {
    cliStatus(status: string): Promise<void>
  }
}

export interface ShareKeys { link: TalkLink; privateKey: JsonWebKey; rev: number }

export { readState, useRelays }

/** `edited`: the vault should save what is new in it. */
export async function load(state: TalkState, edited: boolean): Promise<void> {
  // Files first, so that a talk is never announced before its files are there.
  for (const { id, mime } of state.talks.flatMap(talkAssets)) {
    if (await hasAsset(id)) continue
    const file = await fetchAsset(id)
    if (file) await putAsset(id, new Blob([file], { type: mime }))
  }
  await applyState(state, edited)
}

export async function share(talkId: string, { link, privateKey, rev }: ShareKeys): Promise<void> {
  const key = await crypto.subtle.importKey('jwk', privateKey, 'Ed25519', false, ['sign'])
  // This browser has no uploads of earlier runs, so everything is announced anew.
  await updateShare(talkId, () => ({ talkId, link, privateKey: key, active: true, rev, head: null, source: '', cids: {} }))
  subscribeShareStatus(() => void window.cliStatus(shareStatus(talkId)))
  startShareHost()
}

/** Whether the latest state of the talk was announced. */
export async function isAnnounced(talkId: string): Promise<boolean> {
  const [share, talk] = await Promise.all([getShare(talkId), getTalk(talkId)])
  return !!share?.head && !!talk && share.source === JSON.stringify(toPublic(talk))
}

export async function readAsset(id: string): Promise<string | null> {
  const blob = await getAsset(id)
  return blob ? (await dataUri(blob)).split(',')[1] ?? '' : null
}

/** Resolves once the talk and all of its files have arrived. */
export function receive(hash: string): Promise<PublicTalk> {
  const link = parseLinkHash(hash)
  if (!link) throw new Error('Invalid link')
  return new Promise((resolve) => {
    let talk: PublicTalk | null = null
    const check = async () => {
      const current = talk
      if (current && (await Promise.all(publicAssets(current).map(({ id }: PublicAsset) => hasAsset(id)))).every(Boolean) && current === talk) resolve(current)
    }
    subscribe(() => void check())
    followTalk(link, (state) => { talk = state.talk; void check() })
  })
}

// ---- MistVault --------------------------------------------------------------

/** The settings must already be in localStorage: the vault starts with them when it is imported. */
export async function startVault(): Promise<void> {
  const { vault } = await import('../../src/lib/vault')
  vault.subscribe(({ status, error }) => void window.cliStatus(error ? `${status}: ${error}` : status))
}

/** One round: fetch and merge what the vault has, then save what it lacks. */
export async function syncVault(): Promise<{ status: string; error?: string; missing: number }> {
  const { vault } = await import('../../src/lib/vault')
  while (['searching', 'noProvider', 'restoring', 'saving'].includes(vault.getView().status)) await new Promise((resolve) => setTimeout(resolve, 100))
  await vault.restoreNow()
  if (vault.getView().status !== 'error') await vault.saveNow()
  const { status, error, parts } = vault.getView()
  const needed = (await readState()).talks.flatMap(talkAssets)
  const missing = (await Promise.all(needed.map(({ id }) => hasAsset(id)))).filter((there) => !there).length
  return { status, error, missing: Math.max(missing, parts.omitted) }
}

// The audience's view of a talk as a web page.
import { mergeState, publicAssets, publishItem, preparedItems, toPublic } from '../src/features/chat/model'
import type { PublicTalk, Talk } from '../src/features/chat/model'
import { talkHtml } from '../src/features/chat/talkHtml'
import type { Store } from './store'

/** `all` shows the prepared messages as if they had been sent. */
export function audienceView(talk: Talk, all: boolean): PublicTalk {
  if (!all) return toPublic(talk)
  const [copy] = mergeState({ talks: [talk], deleted: [] }, { talks: [], deleted: [] }).talks
  return { ...toPublic(preparedItems(copy).reduce((next, item) => publishItem(next, item.id), copy)), status: talk.phase.status }
}

export function standaloneHtml(view: PublicTalk, getAsset: Store['getAsset']): string {
  const uris = new Map(publicAssets(view).map(({ id, mime }) => {
    const bytes = getAsset(id)
    if (!bytes) throw new Error(`A file of this presentation is missing: ${id}`)
    return [id, `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`]
  }))
  return talkHtml(view, { src: (id) => uris.get(id) })
}

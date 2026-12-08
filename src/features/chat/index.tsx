// Chat-style presentations: a talk is a timeline of Markdown messages, images
// and videos that the presenter sends one by one.
import { useVault } from '@tik-choco/mistvault/preact'
import { vaultMessage } from '@tik-choco/mistvault'
import { MessageSquarePlus, Trash2, X } from 'lucide-preact'
import { useEffect, useState } from 'preact/hooks'
import { getLocale, t } from '../../i18n'
import { vault } from '../../lib/vault'
import { createTalk, lastChange, linkHash, publishedItems } from './model'
import type { Talk } from './model'
import { audienceUrl, stopSharing } from './share'
import { addTalk, deleteReceived, deleteTalk, listReceived, listShares, listTalks, subscribe } from './store'
import type { Received, Share } from './store'
import { TalkScreen } from './TalkScreen'
import { useUndo } from './useUndo'
import './chat.css'

// The tab unmounts when another one is opened; keep the same talk on return.
let lastOpenId: string | null = null

export default function ChatTab() {
  const [data, setData] = useState<{ talks: Talk[]; shares: Share[]; received: Received[] } | null>(null)
  const [openId, setOpenId] = useState(lastOpenId)
  const [error, setError] = useState('')
  /** Deleted from the list, but kept until undoing is no longer offered. */
  const [hidden, setHidden] = useState<string[]>([])
  const { toast, offer } = useUndo()
  const report = (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause))
  const open = (id: string | null) => { lastOpenId = id; setOpenId(id) }

  useEffect(() => {
    let latest = 0
    const load = () => {
      const turn = ++latest
      Promise.all([listTalks(), listShares(), listReceived()]).then(([talks, shares, received]) => {
        if (turn === latest) setData({ talks, shares, received })
      }).catch(report)
    }
    load()
    const unsubscribe = subscribe(load)
    return () => { latest = -1; unsubscribe() }
  }, [])

  const talk = data?.talks.find(({ id }) => id === openId)

  async function create() {
    // Carry the presenter's profile over from the talk edited last.
    const previous = data?.talks.toSorted((a, b) => b.meta.updatedAt - a.meta.updatedAt)[0]?.meta
    const created = createTalk(t('chat.untitled'), previous)
    try {
      await addTalk(created)
      open(created.id)
    } catch (cause) {
      report(cause)
    }
  }

  function remove(key: string, title: string, commit: () => Promise<void>) {
    const reveal = () => setHidden((current) => current.filter((entry) => entry !== key))
    setHidden((current) => [...current, key])
    offer({
      label: t('chat.talkDeleted', { title: title || t('chat.untitled') }),
      undo: reveal,
      commit: () => void commit().catch((cause) => { report(cause); reveal() }),
    })
  }
  const talks = data?.talks.filter(({ id }) => !hidden.includes(id)) ?? []
  const received = data?.received.filter(({ room }) => !hidden.includes(room)) ?? []

  return (
    <div class="cp-tab">
      {error && (
        <p class="cp-error" role="alert">{error}
          <button type="button" class="cp-icon" aria-label={t('common.close')} onClick={() => setError('')}><X size={16} /></button>
        </p>
      )}
      {!data ? !error && <div class="app-loading">{t('common.loading')}</div>
        : talk ? <TalkScreen key={talk.id} talk={talk} share={data.shares.find(({ talkId }) => talkId === talk.id)} onBack={() => open(null)} offerUndo={offer} onError={report} />
          : (
            <div class="cp-library">
              <div class="cp-library__head">
                <div><h2>{t('chat.heading')}</h2><p class="cp-hint">{t('chat.intro')}</p></div>
                <button type="button" class="cp-button cp-button--primary" onClick={() => void create()}><MessageSquarePlus size={16} aria-hidden="true" />{t('chat.create')}</button>
              </div>
              <VaultStatus />
              {talks.length === 0 && <p class="cp-empty">{t('chat.empty')}</p>}
              <ul class="cp-list">
                {talks.toSorted((a, b) => lastChange(b) - lastChange(a)).map((entry) => (
                  <li key={entry.id}>
                    <button type="button" class="cp-list__open" onClick={() => open(entry.id)}>
                      <strong>{entry.meta.title || t('chat.untitled')}</strong>
                      <span class="cp-hint">{t(`chat.status.${entry.phase.status}`)} · {t('chat.sentCount', { sent: publishedItems(entry).length, total: entry.items.length })} · {new Date(lastChange(entry)).toLocaleString()}</span>
                    </button>
                    <button type="button" class="cp-icon" aria-label={t('common.delete')} title={t('common.delete')} onClick={() => remove(entry.id, entry.meta.title, async () => { await stopSharing(entry.id); await deleteTalk(entry.id) })}><Trash2 size={16} /></button>
                  </li>
                ))}
              </ul>
              {received.length > 0 && (
                <>
                  <h3>{t('chat.received')}</h3>
                  <ul class="cp-list">
                    {received.toSorted((a, b) => b.receivedAt - a.receivedAt).map((entry) => (
                      <li key={entry.room}>
                        <a class="cp-list__open" href={audienceUrl(linkHash(entry.link))} target="_blank" rel="noopener">
                          <strong>{entry.talk.title || t('chat.untitled')}</strong>
                          <span class="cp-hint">{entry.talk.name && `${entry.talk.name} · `}{new Date(entry.receivedAt).toLocaleString()}</span>
                        </a>
                        <button
                          type="button" class="cp-icon" aria-label={t('common.delete')} title={t('common.delete')}
                          onClick={() => remove(entry.room, entry.talk.title, () => deleteReceived(entry.room))}
                        ><Trash2 size={16} /></button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
      {toast}
    </div>
  )
}

function VaultStatus() {
  const view = useVault(vault)
  const enabled = view.mode !== 'off' && view.appEnabled
  return (
    <p class="cp-vault">
      <span>{enabled ? `MistVault: ${vaultMessage(getLocale(), `status_${view.status}`)}` : t('chat.vaultOff')}</span>
      <button type="button" class="cp-button" onClick={() => window.dispatchEvent(new CustomEvent('tc-presenter:navigate', { detail: { tab: 'settings' } }))}>{t('chat.vaultSettings')}</button>
    </p>
  )
}

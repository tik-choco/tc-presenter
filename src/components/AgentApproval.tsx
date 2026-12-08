// Asks before an AI agent changes a presentation (lib/agentTools).
import { useEffect, useRef, useState } from 'preact/hooks'
import { Markdown } from '../features/chat/Timeline'
import '../features/chat/chat.css'
import { t } from '../i18n'
import { subscribeApproval } from '../lib/agentTools'
import type { Approval } from '../lib/agentTools'

export default function AgentApproval() {
  const [approval, setApproval] = useState<Approval | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => subscribeApproval(setApproval), [])
  useEffect(() => { if (approval) dialog.current!.showModal() }, [approval])
  if (!approval) return null
  const { tool, preview, answer } = approval
  return (
    <dialog class="cp-approval" ref={dialog} aria-labelledby="cp-approval-title" onCancel={(event) => { event.preventDefault(); answer(false) }}>
      <h2 id="cp-approval-title">{t('agent.ask')}</h2>
      <p><strong>{t(`agent.tool.${tool.name}` as 'agent.tool.create')}</strong> · {preview.talk || t('chat.untitled')}</p>
      {preview.note && <p class="cp-approval__note">{preview.note}</p>}
      {preview.messages.length > 0 && (
        <div class="cp-approval__messages" tabIndex={0}>
          {preview.messages.map((message, index) => <div class="ct-bubble" key={index}><Markdown text={message} /></div>)}
        </div>
      )}
      <div class="cp-composer__bar">
        <span class="cp-spacer" />
        <button type="button" class="cp-button" autofocus onClick={() => answer(false)}>{t('agent.deny')}</button>
        <button type="button" class="cp-button cp-button--primary" onClick={() => answer(true)}>{t('agent.allow')}</button>
      </div>
    </dialog>
  )
}

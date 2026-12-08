import { useEffect, useState } from 'preact/hooks'
import { t } from '../../i18n'
import { agentProvider } from '../../lib/agentTools'
import { agentTools } from '../../lib/agentTools/tools'

/** Pairs this site with the user's mistl so that AI agents can use the chat tools. */
export function AgentSettings() {
  const [status, setStatus] = useState(agentProvider.status)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => agentProvider.onStatus(setStatus), [])

  async function run(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await work()
      setCode('')
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t('agent.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section class="set-vault set-agent">
      <h2>{t('agent.title')}</h2>
      <p>{t('agent.intro')}</p>
      <p role="status"><strong>{t(`agent.${status.state}`)}</strong></p>
      {status.fingerprint && <p>{t('agent.fingerprint')}: <code>{status.fingerprint}</code></p>}
      {status.state === 'unpaired' || status.state === 'error'
        ? (
          <form onSubmit={(event) => { event.preventDefault(); if (code.trim()) void run(() => agentProvider.pair(code.trim())) }}>
            <label>{t('agent.code')}<input type="password" autocomplete="off" value={code} disabled={busy} onInput={(event) => setCode(event.currentTarget.value)} /></label>
            <button type="submit" disabled={busy || !code.trim()}>{t('agent.pair')}</button>
          </form>
        )
        : null}
      {status.state !== 'unpaired' && <button type="button" disabled={busy} onClick={() => void run(() => agentProvider.unpair())}>{t('agent.unpair')}</button>}
      <p class="set-agent__note">{t('agent.shared')}</p>
      {error && <p role="alert" class="set-agent__error">{error}</p>}
      <ul>{agentTools.map((tool) => <li key={tool.name}>{t(`agent.tool.${tool.name}` as 'agent.tool.create')} <code>{tool.name}</code></li>)}</ul>
    </section>
  )
}

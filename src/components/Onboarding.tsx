// First-run wizard shown by app.tsx as a modal overlay. The welcome screen
// opens either the feature tour directly or the LLM connection form first.
// Closing at any point counts as "done" via the caller's `onClose`.
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { MistaiError } from '@tik-choco/mistai'
import { Sparkles, Cpu, Check, X, ArrowLeft, ArrowRight, Plug, FileText, WandSparkles, Presentation, Settings } from 'lucide-preact'
import { t, type TranslationKey } from '../i18n'
import {
  emptyLlmConfig,
  createProvider,
  patchProvider,
  normalizeBaseUrl,
  setDefaultModel,
  loadLlmConfig,
  resolveModel,
  saveLlmConfig,
  type ResolvedLlmTargetV1,
} from '../lib/llmConfig'
import { requestApiChatCompletionStreaming } from '../lib/llm'
import './onboarding.css'

const STEP_COUNT = 3

interface LlmDraft {
  baseUrl: string
  apiKey: string
  model: string
}

type TestState = { phase: 'idle' } | { phase: 'busy' } | { phase: 'ok' } | { phase: 'error'; hint: TranslationKey }

function connectionErrorHint(error: unknown): TranslationKey {
  if (error instanceof Error && error.name === 'TimeoutError') return 'onboarding.llm.testTimeout'
  if (error instanceof TypeError) return 'onboarding.llm.testNetwork'
  if (error instanceof MistaiError) {
    const status = error.details?.status
    if (error.code === 'UPSTREAM_REQUEST_FAILED') return 'onboarding.llm.testNetwork'
    if (status === 401 || status === 403) return 'onboarding.llm.testAuth'
    if (status === 408 || status === 504) return 'onboarding.llm.testTimeout'
    if (error.code === 'UPSTREAM_HTTP_ERROR' && /model_not_found|\bmodel\b[^\n]*(?:\bnot found\b|\bdoes not exist\b)|\bunknown model\b/i.test(error.message)) {
      return 'onboarding.llm.testModel'
    }
    if (status === 404 || error.code === 'UPSTREAM_BAD_RESPONSE') return 'onboarding.llm.testEndpoint'
  }
  return 'onboarding.llm.testError'
}

function inputValue(event: Event): string {
  return (event.target as HTMLInputElement).value
}

export function Onboarding(props: { onClose: () => void; onPlaySample: () => void }) {
  const [step, setStep] = useState(0)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const opener = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
    }
  }, [])

  useLayoutEffect(() => {
    dialogRef.current?.querySelector<HTMLElement>('.ob-title')?.focus()
  }, [step])

  // LLM draft starts from the shared config's current default model so
  // re-running the wizard shows (and edits) the real current connection
  // instead of blank fields.
  const [llm, setLlm] = useState<LlmDraft>(() => {
    const target = resolveModel(loadLlmConfig() ?? emptyLlmConfig())
    return {
      baseUrl: target?.baseUrl ?? '',
      apiKey: target?.apiKey ?? '',
      model: target?.model ?? '',
    }
  })
  const [testState, setTestState] = useState<TestState>({ phase: 'idle' })

  function updateLlm(patch: Partial<LlmDraft>) {
    setLlm((prev) => ({ ...prev, ...patch }))
    // Edited connection values invalidate a previous test result.
    setTestState({ phase: 'idle' })
  }

  /** Persists the draft into the default model: edits it in place if one
   * already exists, otherwise creates a provider and model and sets it as
   * default. Mirrors tc-town's Onboarding.tsx saveLlmDraft. */
  function saveLlmDraft() {
    const cfg = loadLlmConfig() ?? emptyLlmConfig()
    const baseUrl = normalizeBaseUrl(llm.baseUrl)
    const providerId = cfg.providers.find(p => p.baseUrl === baseUrl && p.apiKey === llm.apiKey)?.id ?? createProvider(cfg, baseUrl)
    patchProvider(cfg, providerId, { baseUrl, apiKey: llm.apiKey, models: [...new Set([...(cfg.providers.find(p => p.id === providerId)?.models ?? []), llm.model.trim()])] })
    setDefaultModel(cfg, { providerId, model: llm.model.trim() })
    saveLlmConfig(cfg)
  }

  async function handleTest() {
    if (testState.phase === 'busy') return
    setTestState({ phase: 'busy' })
    // Tests the draft directly (before it's saved) so the user can verify a
    // connection before committing it.
    const target: ResolvedLlmTargetV1 = {
      providerId: '',
      label: '',
      baseUrl: llm.baseUrl,
      apiKey: llm.apiKey,
      model: llm.model,
    }
    try {
      await requestApiChatCompletionStreaming(
        target,
        [{ role: 'user', content: 'Connection test. Reply with just "OK".' }],
        undefined,
        () => {},
      )
      setTestState({ phase: 'ok' })
    } catch (error) {
      setTestState({ phase: 'error', hint: connectionErrorHint(error) })
    }
  }

  function handleLlmNext() {
    saveLlmDraft()
    setStep(2)
  }

  return (
    <dialog
      class="ob-overlay"
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        props.onClose()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        const dialog = event.currentTarget
        const controls = dialog.querySelectorAll<HTMLElement>('button:enabled, input:enabled')
        const first = controls[0]
        const last = controls[controls.length - 1]
        const active = document.activeElement
        const boundary = event.shiftKey ? first : last
        if (active === boundary || !Array.from(controls).some(control => control === active)) {
          event.preventDefault()
          const next = event.shiftKey ? last : first
          next?.focus()
        }
      }}
    >
      <div class="ob-card">
        <button class="ob-close" type="button" onClick={props.onClose} title={t('common.close')} aria-label={t('common.close')}>
          <X size={18} />
        </button>

        {step === 0 && (
          <div class="ob-body">
            <div class="ob-hero">
              <Sparkles size={36} />
            </div>
            <h2 class="ob-title" id={titleId} tabIndex={-1}>{t('onboarding.welcome.title')}</h2>
            <p class="ob-text">{t('onboarding.welcome.body1')}</p>
            <p class="ob-text">{t('onboarding.welcome.body2')}</p>
            <button class="ob-btn" type="button" onClick={props.onPlaySample}>
              <Presentation size={16} />
              {t('onboarding.welcome.playSample')}
            </button>
          </div>
        )}

        {step === 1 && (
          <div class="ob-body">
            <div class="ob-step-head">
              <Cpu size={22} />
              <h2 class="ob-title" id={titleId} tabIndex={-1}>{t('onboarding.llm.title')}</h2>
            </div>
            <p class="ob-text">{t('onboarding.llm.body')}</p>

            <div class="ob-field">
              <label class="ob-label">{t('onboarding.llm.baseUrl')}</label>
              <input
                class="ob-input"
                type="text"
                placeholder="https://api.openai.com/v1"
                value={llm.baseUrl}
                onInput={(e) => updateLlm({ baseUrl: inputValue(e) })}
              />
            </div>
            <div class="ob-field">
              <label class="ob-label">{t('onboarding.llm.apiKey')}</label>
              <input
                class="ob-input"
                type="password"
                placeholder="sk-..."
                value={llm.apiKey}
                onInput={(e) => updateLlm({ apiKey: inputValue(e) })}
              />
            </div>
            <div class="ob-field">
              <label class="ob-label">{t('onboarding.llm.model')}</label>
              <input
                class="ob-input"
                type="text"
                placeholder="gpt-4o-mini"
                value={llm.model}
                onInput={(e) => updateLlm({ model: inputValue(e) })}
              />
            </div>

            <div class="ob-test-row">
              <button
                class="ob-btn"
                type="button"
                onClick={() => void handleTest()}
                disabled={testState.phase === 'busy' || !llm.baseUrl.trim()}
              >
                {testState.phase === 'busy' ? <span class="ob-spinner" /> : <Plug size={16} />}
                {testState.phase === 'busy' ? t('onboarding.llm.testing') : t('onboarding.llm.test')}
              </button>
              {testState.phase === 'ok' && (
                <span class="ob-test-ok">
                  <Check size={16} />
                  {t('onboarding.llm.testOk')}
                </span>
              )}
            </div>
            {testState.phase === 'error' && (
              <>
                <p class="ob-error" role="alert">{t(testState.hint)}</p>
                <button class="ob-btn" type="button" onClick={props.onPlaySample}>
                  <Presentation size={16} />
                  {t('common.trySample')}
                </button>
              </>
            )}
          </div>
        )}

        {step === 2 && (
          <div class="ob-body">
            <div class="ob-step-head">
              <Check size={22} />
              <h2 class="ob-title" id={titleId} tabIndex={-1}>{t('onboarding.features.title')}</h2>
            </div>
            <p class="ob-text">{t('onboarding.features.body')}</p>
            <ul class="ob-feature-list">
              <li>
                <FileText size={16} />
                <span>{t('onboarding.features.sources')}</span>
              </li>
              <li>
                <WandSparkles size={16} />
                <span>{t('onboarding.features.editor')}</span>
              </li>
              <li>
                <Presentation size={16} />
                <span>{t('onboarding.features.present')}</span>
              </li>
              <li>
                <Settings size={16} />
                <span>{t('onboarding.features.settings')}</span>
              </li>
            </ul>
            <p class="ob-text ob-text-subtle">{t('onboarding.features.footer')}</p>
          </div>
        )}

        <footer class="ob-footer">
          <div class="ob-dots" aria-hidden="true">
            {Array.from({ length: STEP_COUNT }, (_, i) => (
              <span key={i} class={'ob-dot' + (i === step ? ' is-active' : '')} />
            ))}
          </div>
          <div class="ob-footer-actions">
            {step > 0 && step < 2 && (
              <button class="ob-btn" type="button" onClick={() => setStep(step - 1)}>
                <ArrowLeft size={16} />
                {t('onboarding.nav.back')}
              </button>
            )}
            {step === 0 && (
              <>
                <button class="ob-btn ob-btn-accent" type="button" onClick={() => setStep(2)}>
                  {t('onboarding.nav.continueWithoutAi')}
                  <ArrowRight size={16} />
                </button>
                <button class="ob-btn" type="button" onClick={() => setStep(1)}>
                  {t('onboarding.nav.setUpAi')}
                </button>
              </>
            )}
            {step === 1 && (
              <button class="ob-btn ob-btn-accent" type="button" onClick={handleLlmNext}>
                {t('onboarding.nav.next')}
                <ArrowRight size={16} />
              </button>
            )}
            {step === 2 && (
              <button class="ob-btn ob-btn-accent" type="button" onClick={props.onClose}>
                <Check size={16} />
                {t('onboarding.nav.done')}
              </button>
            )}
          </div>
        </footer>
      </div>
    </dialog>
  )
}

// The language model that generates and judges, for the app's own modules.
// They read their settings from localStorage; here it only exists in memory.
import { note, string } from './command'
import type { Values } from './command'
import { findMistlApi } from './mistl'

export const AI_HELP = `Model options of generate, evaluate and present --speak
  --ai-url <url>                        An OpenAI-compatible API (default: $TC_PRESENTER_AI_URL, or mistl's,
                                        where "mistl ai status" says it serves; mistl is $TC_PRESENTER_MISTL)
  --ai-room <room>                      The models of a mistl AI room, through mistl's API
  --model <id>, --worker-model <id>, --vision-model <id>
                                        Models for planning, for slides and for looking at slides
                                        (default: $TC_PRESENTER_AI_MODEL, or the first one of the API)
  $TC_PRESENTER_AI_KEY is the API key, if one is needed.`

export const aiOptions = { 'ai-url': string, 'ai-room': string, model: string, 'worker-model': string, 'vision-model': string } as const

interface Endpoint { baseUrl: string; apiKey: string }

function memoryStorage(): Storage {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)) },
    removeItem: (key) => { values.delete(key) },
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  }
}

/** The API of mistl that was found, for what to do when it does not answer. */
const mistlUrls = new Set<string>()

/** What to do when nothing answers at `baseUrl`. */
export const noAnswer = (baseUrl: string) => `No AI answers at ${baseUrl}. ${[...mistlUrls].some((url) => baseUrl.startsWith(url)) ? 'Start mistl\'s with "mistl ai serve start", or set' : 'Check'} --ai-url`

/** The API the options name, and a localStorage for the app's modules. */
export async function aiEndpoint(values: Values): Promise<Endpoint> {
  const room = values['ai-room']
  if (room !== undefined && values['ai-url'] !== undefined) throw new Error('Use either --ai-url or --ai-room')
  if (room !== undefined && !String(room).trim()) throw new Error('--ai-room is empty')
  let url = room === undefined ? values['ai-url'] ?? process.env.TC_PRESENTER_AI_URL : undefined
  if (!url) {
    const mistl = (await findMistlApi()).url
    mistlUrls.add(mistl)
    url = room === undefined ? mistl : `${mistl}/rooms/${encodeURIComponent(String(room).trim())}`
  }
  const baseUrl = String(url).replace(/\/+$/, '')
  if (!/^https?:\/\//.test(baseUrl)) throw new Error('--ai-url must be an http URL')
  Object.defineProperty(globalThis, 'localStorage', { value: memoryStorage(), configurable: true })
  return { baseUrl, apiKey: process.env.TC_PRESENTER_AI_KEY ?? '' }
}

/** Checks that the API answers, and returns the last problem that the app's modules met and hid. */
export async function setupAi(values: Values): Promise<{ problem: () => string }> {
  const { baseUrl, apiKey } = await aiEndpoint(values)
  let model = String(values.model ?? process.env.TC_PRESENTER_AI_MODEL ?? '')
  let response
  try {
    response = await fetch(`${baseUrl}/models`, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(15_000) })
  } catch {
    throw new Error(noAnswer(baseUrl))
  }
  if (response.status === 401 || response.status === 403) throw new Error(`The AI at ${baseUrl} refused the key in $TC_PRESENTER_AI_KEY`)
  const list = await response.json().catch(() => null)
  if (!model) {
    model = String(list?.data?.[0]?.id ?? '')
    if (!model) throw new Error(`The AI at ${baseUrl} lists no models; choose one with --model`)
    note(`Using the model ${model}`)
  }

  const { emptyLlmConfig, saveLlmConfig } = await import('../src/lib/llmConfig')
  const { saveAiSettings } = await import('../src/lib/aiSettings')
  const ref = (id: unknown) => ({ providerId: 'cli', model: String(id ?? model) })
  saveLlmConfig({ ...emptyLlmConfig(), providers: [{ id: 'cli', label: 'CLI', baseUrl, apiKey, enabled: true }], defaultModel: ref(model) })
  saveAiSettings({
    tasks: {
      default: { ref: ref(model), reasoningEffort: 'none' }, orchestrator: { ref: ref(model), reasoningEffort: 'none' },
      worker: { ref: ref(values['worker-model']), reasoningEffort: 'none' }, vision: { ref: ref(values['vision-model']), reasoningEffort: 'none' },
    },
    roomProvide: {}, recentModels: [],
  })

  // The generator replaces what a failed request should have brought, without saying why.
  let problem = 'the model gave no usable answer'
  const request = globalThis.fetch
  globalThis.fetch = async (...args) => {
    try {
      const answer = await request(...args)
      if (!answer.ok) problem = `the AI answered with status ${answer.status}`
      return answer
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error)
      throw error
    }
  }
  return { problem: () => problem }
}

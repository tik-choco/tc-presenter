// Where mistl serves its OpenAI-compatible API, asked as TC Streaming asks it
// (its cli/mistl.mjs), so that both find the same one without being told.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** Where `mistl ai serve start` listens unless its `ai.api_listen` says otherwise. */
export const MISTL_DEFAULT_API = 'http://127.0.0.1:6478/v1'

export const mistlCommand = () => process.env.TC_PRESENTER_MISTL || 'mistl'

/**
 * The API for the `serving` address of `mistl ai status` ("127.0.0.1:6478").
 * An address for every interface is reached through loopback. Undefined when it is not an address.
 */
export function mistlApiUrl(serving: unknown): string | undefined {
  if (typeof serving !== 'string') return undefined
  const match = /^(\[[0-9a-fA-F:.]+\]|[\w.-]+):(\d{1,5})$/.exec(serving.trim())
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535) return undefined
  const host = ({ '0.0.0.0': '127.0.0.1', '[::]': '[::1]' } as Record<string, string>)[match[1]] ?? match[1]
  return `http://${host}:${match[2]}/v1`
}

type Run = (args: string[]) => Promise<{ stdout: string }>

/**
 * Asks mistl where its API listens. Falls back to the default address when mistl is missing,
 * stopped or not serving yet, so that what to do next can still be said about it.
 */
export async function findMistlApi(run: Run = (args) => exec(mistlCommand(), args, { timeout: 5_000 })): Promise<{ url: string; found: boolean }> {
  try {
    const { stdout } = await run(['ai', 'status'])
    const url = mistlApiUrl(JSON.parse(stdout).serving)
    if (url) return { url, found: true }
  } catch {
    // mistl is optional.
  }
  return { url: MISTL_DEFAULT_API, found: false }
}

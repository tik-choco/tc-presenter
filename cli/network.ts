// Sharing a presentation with an audience, receiving one, and MistVault. WebRTC needs
// a browser, so the app's own code runs in one (cli/engine/network.ts); links,
// keys and settings stay in the library.
import type { Page } from 'playwright-core'
import {
  SETTINGS_KEY, appStateKey, defaultSettings, deriveAutoRoom, generateVaultCode, loadAppState, loadSettings, parseVaultCode, saveSettings, validVaultRoom,
} from '@tik-choco/mistvault'
import type { VaultMode } from '@tik-choco/mistvault'
import { createLink, linkHash, parseLinkHash, parseState, publicAssets, talkAssets } from '../src/features/chat/model'
import type { TalkLink } from '../src/features/chat/model'
import { withEngine } from './browser'
import { flag, integer, note, print, readText, string, talkOf } from './command'
import type { Command, Output } from './command'
import type { ShareKeys } from './engine/network'
import { itemMarkdown } from '../src/features/chat/slides'
import { saveView } from './export'
import { untilStopped } from './stop'
import type { Store } from './store'

export const NETWORK_HELP = `Sharing over the network (needs a browser, see below)
  share <talk> [--app-url <url>]        Print the audience link and keep sharing until Ctrl+C
  unshare <talk>                        Forget the link; the next share makes a new one
  receive <link> [file] [--wait <seconds>] [--force]
                                        Show a shared presentation, or save it in a format of export
  vault status                          Show the MistVault settings
  vault enable, vault disable           Turn encrypted backup and device sync on (with a new code) or off
  vault code                            Show the secret code for other devices
  vault import <file>                   Use the code of another device (- reads it from standard input)
  vault room <auto | room>              Choose the room of the mistl node that keeps the vault
  vault sync [--watch] [--wait <seconds>]
                                        Sync once, or until Ctrl+C`

const APP_URL = 'https://tik-choco.github.io/tc-presenter/'

function relays(): string[] {
  const urls = (process.env.TC_PRESENTER_RELAYS ?? '').split(',').map((url) => url.trim()).filter(Boolean)
  for (const url of urls) if (!/^wss?:\/\//.test(url)) throw new Error('$TC_PRESENTER_RELAYS must list ws:// or wss:// URLs')
  return urls
}

/** A page with the network code loaded. `status` gets every change of the connection. */
function withNetwork<T>(store: Store, status: (status: string) => void, run: (page: Page) => Promise<T>): Promise<T> {
  const urls = relays()
  return withEngine(store.getAsset, async (page) => {
    await page.exposeFunction('cliStatus', status)
    await page.evaluate(async (list) => (await window.engine.network()).useRelays(list), urls)
    return run(page)
  })
}

/** Runs `work` now and whenever `poke` is called, one at a time. */
function repeat(work: () => Promise<unknown>, failed: (error: Error) => void) {
  let running: Promise<void> | null = null
  let again = false
  const poke = () => {
    if (running) { again = true; return }
    running = (async () => {
      do { again = false; await work().catch(failed) } while (again)
    })().finally(() => { running = null; if (again) poke() })
  }
  return { poke, idle: async () => { while (running) await running } }
}

// ---- Audience links ---------------------------------------------------------

/** Every run announces revisions of its own range, so none is ever used twice, even by two runs at once. */
const REVISIONS = 2 ** 20

async function claimShare(store: Store, talkId: string): Promise<ShareKeys> {
  const { link, privateKey } = await createLink(true)
  const created = { link, privateKey: await crypto.subtle.exportKey('jwk', privateKey), rev: 0 }
  let claimed: ShareKeys = created
  store.shares.update(talkId, (current) => {
    claimed = current ? JSON.parse(current) : created
    return JSON.stringify({ ...claimed, rev: claimed.rev + REVISIONS })
  })
  return claimed
}

function audienceUrl(link: TalkLink, app: unknown): string {
  const url = new URL(String(app ?? APP_URL))
  if (!/^https?:$/.test(url.protocol)) throw new Error('--app-url must be a web address')
  url.hash = linkHash(link)
  return url.toString()
}

/** Shares the talk until `stopped` resolves; with true, only after the audience could receive its last state. */
export async function shareTalk(store: Store, talkId: string, app: unknown, announce: (url: string) => void, stopped: Promise<boolean | void>): Promise<void> {
  audienceUrl({ room: '', publicKey: '', secret: '' }, app)
  const status = (value: string) => note(value === 'ready' ? 'Sharing: connected' : value === 'error' ? 'Sharing: no connection, trying again' : 'Sharing: connecting')
  await withNetwork(store, status, async (page) => {
    const keys = await claimShare(store, talkId)
    const state = () => ({ talks: store.listTalks().filter(({ id }) => id === talkId), deleted: [] })
    const load = () => page.evaluate(async (next) => (await window.engine.network()).load(next, false), state())
    await load()
    await page.evaluate(async ({ id, share }) => (await window.engine.network()).share(id, share), { id: talkId, share: keys })
    announce(audienceUrl(keys.link, app))
    let stop = () => {}
    const gone = new Promise<never>((_, reject) => {
      page.once('close', () => reject(new Error('The browser was closed')))
      const { poke } = repeat(load, (error) => { if (!page.isClosed()) note(error.message) })
      stop = store.watch(() => {
        const link = store.shares.get(talkId)
        if (!link || JSON.parse(link).link.room !== keys.link.room) reject(new Error('This presentation is no longer shared'))
        else poke()
      })
    })
    try {
      if (await Promise.race([stopped, gone]) === true) {
        await load()
        await page.evaluate(async (id) => {
          const { isAnnounced } = await window.engine.network()
          for (const end = Date.now() + 15_000; Date.now() < end && !await isAnnounced(id);) await new Promise((resolve) => setTimeout(resolve, 100))
        }, talkId)
        await new Promise((resolve) => setTimeout(resolve, 5_000))
      }
    } finally { stop() }
  })
}

function withTimeout<T>(work: Promise<T>, seconds: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), seconds * 1000) })]).finally(() => clearTimeout(timer))
}

// ---- MistVault ---------------------------------------------------------------

const APP = 'tc-presenter'

/** The part of localStorage that MistVault uses, in the library. */
const storageOf = ({ settings }: Store) => ({
  getItem: (key: string) => settings.get(key) ?? null,
  setItem: (key: string, value: string) => settings.update(key, () => value),
  get length() { return settings.list().length },
  key: (index: number) => settings.list()[index]?.[0] ?? null,
}) as Storage

async function vaultStatus(store: Store): Promise<Output> {
  const { mode, code, room: custom } = loadSettings(storageOf(store))
  const { savedAt, restoredAt } = loadAppState(APP, storageOf(store))
  const room = mode === 'off' || !code ? null : mode === 'custom' ? custom : await deriveAutoRoom('tc-vault', code)
  const synced = Math.max(savedAt, restoredAt)
  return {
    text: !room ? 'MistVault is off' : [`MistVault is on`, `Room: ${room}`, `Last synced: ${synced ? new Date(synced).toLocaleString() : 'never'}`,
      ...(synced ? [] : [`Let your mistl node keep it with: mistl escrow rooms add ${room}`])].join('\n'),
    json: { enabled: !!room, room, savedAt: savedAt || null, restoredAt: restoredAt || null },
  }
}

function configureVault(store: Store, mode: VaultMode, change: { code?: string; room?: string } = {}): Promise<Output> {
  const storage = storageOf(store)
  const current = loadSettings(storage)
  saveSettings({ ...defaultSettings(), rev: current.rev, code: change.code ?? (current.code || generateVaultCode()), mode, room: change.room ?? '' }, storage)
  return vaultStatus(store)
}

function requireVault(store: Store) {
  const settings = loadSettings(storageOf(store))
  if (settings.mode === 'off' || !settings.code) throw new Error('MistVault is off; use "vault enable" or "vault import" first')
  return settings
}

async function syncVault(store: Store, watch: boolean, seconds: number): Promise<Output | void> {
  requireVault(store)
  const keys = [SETTINGS_KEY, appStateKey(APP)]
  const stopped = watch ? untilStopped() : null
  let last = ''
  const status = (value: string) => { if (value !== last) note(`MistVault: ${last = value}`) }
  return withNetwork(store, status, async (page) => {
    /** Takes over what the vault brought, and what it remembers about the last sync. */
    async function save(): Promise<void> {
      const state = parseState(await page.evaluate(async () => (await window.engine.network()).readState()))
      const before = store.readState()
      if (JSON.stringify(state) !== JSON.stringify(parseState(before))) store.applyState(state)
      for (const asset of store.listTalks().flatMap(talkAssets)) {
        if (store.hasAsset(asset.id)) continue
        const bytes = await page.evaluate(async (id) => (await window.engine.network()).readAsset(id), asset.id)
        if (bytes !== null) store.putAsset({ asset, bytes: new Uint8Array(Buffer.from(bytes, 'base64')) })
      }
      const vault = await page.evaluate((key) => localStorage.getItem(key), keys[1])
      if (vault !== null && vault !== store.settings.get(keys[1])) store.settings.update(keys[1], () => vault)
    }
    const load = (edited: boolean) => page.evaluate(async ({ state, edited }) => (await window.engine.network()).load(state, edited), { state: store.readState(), edited })

    // The node id is not among these keys, so every run meets mistl with a new one. Keep it so:
    // with mistlib 0.8.0-beta.6 (mistl 0.4.0-beta.1), a node that comes back with the same id is
    // not heard again, and the second sync of a fixed id fails with "Escrow request timed out".
    await page.evaluate((entries) => { for (const [key, value] of entries) if (value !== undefined) localStorage.setItem(key, value) }, keys.map((key) => [key, store.settings.get(key)] as [string, string | undefined]))
    await load(false)
    await page.evaluate(async () => (await window.engine.network()).startVault())
    const round = async () => {
      const result = await page.evaluate(async () => (await window.engine.network()).syncVault())
      await save()
      if (result.status === 'error' || result.status === 'noProvider') throw new Error(`MistVault could not sync: ${result.error ?? 'no mistl node keeps this vault'}`)
      if (result.missing) note(`${result.missing} files are not available yet`)
      return result
    }
    const first = withTimeout(round(), seconds, 'No mistl node that keeps this vault was found. Check that it is running and has the room shown by "vault status"')
    if (!stopped) { await first; return vaultStatus(store) }

    if (await Promise.race([first.then(() => true), stopped])) print('Synced. Press Ctrl+C to stop')
    else return
    const { poke, idle } = repeat(async () => { await load(edited); edited = false; await round() }, (error) => { if (!page.isClosed()) note(error.message) })
    // Edits here are synced at once; other devices are asked every minute.
    let edited = false
    let known = JSON.stringify(store.readState())
    const stop = store.watch(() => {
      const now = JSON.stringify(store.readState())
      if (now === known) return
      known = now
      edited = true
      poke()
    })
    const timer = setInterval(poke, 60_000)
    await stopped
    clearInterval(timer)
    stop()
    await withTimeout(idle(), 10, 'The last edits were not synced').catch((error) => note(error.message))
  })
}

export const networkCommands: Record<string, Command> = {
  share: {
    args: [1, 1],
    options: { 'app-url': string },
    run: (store, [ref], values) => shareTalk(store, talkOf(store, ref).id, values['app-url'],
      (url) => print(values.json ? JSON.stringify({ url }) : `${url}\nAnyone with this link can read what you have shown. Press Ctrl+C to stop`), untilStopped()),
  },
  unshare: {
    args: [1, 1],
    run: (store, [ref]) => {
      const talk = talkOf(store, ref)
      const shared = store.shares.get(talk.id) !== undefined
      store.shares.update(talk.id, () => null)
      return { text: shared ? `Forgot the link of ${talk.meta.title}. People who opened it keep what they received` : 'This presentation has no link', json: { talkId: talk.id, unshared: shared } }
    },
  },
  receive: {
    args: [1, 2],
    options: { wait: string, force: flag },
    run: async (store, [link, file], values) => {
      const hash = link.slice(link.indexOf('#'))
      if (!link.includes('#') || !parseLinkHash(hash)) throw new Error('This is not an audience link')
      const seconds = integer(values.wait, 'wait', [1, 3600], 60)
      const files = new Map<string, Uint8Array>()
      const talk = await withNetwork(store, () => {}, async (page) => {
        const received = await withTimeout(page.evaluate(async (value) => (await window.engine.network()).receive(value), hash), seconds, 'The presentation did not arrive. The presenter, or someone who has it open, must be online')
        for (const { id } of file === undefined ? [] : publicAssets(received)) {
          if (!files.has(id)) files.set(id, Buffer.from(await page.evaluate(async (asset) => (await window.engine.network()).readAsset(asset), id) ?? '', 'base64'))
        }
        return received
      })
      const items = talk.items.map((item) => ({ id: item.id, kind: item.kind, markdown: itemMarkdown(item), ...(item.slide ? { slide: item.slide } : {}) }))
      const saved = file === undefined ? [] : await saveView(talk, file, (id) => files.get(id), values.force)
      return {
        text: file === undefined ? [`${talk.title} (${talk.status})`, ...items.map(({ kind, markdown }) => [kind === 'image' || kind === 'video' ? `[${kind}]` : '', markdown].filter(Boolean).join(' '))].join('\n\n') : `Saved ${saved.join('\n      ')}`,
        json: { title: talk.title, name: talk.name, format: talk.deck ? 'slides' : 'chat', status: talk.status, items, ...(talk.deck ? { total: talk.deck.total } : {}), files: saved },
      }
    },
  },
  'vault status': { args: [0, 0], run: vaultStatus },
  'vault enable': { args: [0, 0], run: (store) => configureVault(store, 'auto') },
  'vault disable': {
    args: [0, 0],
    run: (store) => {
      const { code } = loadSettings(storageOf(store))
      return code ? configureVault(store, 'off') : vaultStatus(store)
    },
  },
  'vault code': {
    args: [0, 0],
    run: (store) => {
      const { code } = requireVault(store)
      return { text: code, json: { code } }
    },
  },
  'vault import': {
    args: [1, 1],
    run: (store, [file]) => {
      const code = parseVaultCode(readText(file).trim())
      if (!code) throw new Error('This is not a MistVault code')
      return configureVault(store, 'auto', { code })
    },
  },
  'vault room': {
    args: [1, 1],
    run: (store, [room]) => {
      requireVault(store)
      if (room === 'auto') return configureVault(store, 'auto')
      if (!validVaultRoom(room)) throw new Error('This is not a valid room')
      return configureVault(store, 'custom', { room })
    },
  },
  'vault sync': {
    args: [0, 0],
    options: { watch: flag, wait: string },
    run: (store, _, values) => syncVault(store, !!values.watch, integer(values.wait, 'wait', [1, 3600], 60)),
  },
}

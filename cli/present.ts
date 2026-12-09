// Shows a presentation from this machine: `preview` while writing, `present`
// for the audience's window or a stream. The keyboard here is the remote, or
// the presentation runs by itself. Besides its page, the server offers what
// any other program needs to follow it: subtitles, its state and events.
import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { emitKeypressEvents } from 'node:readline'
import { describeTalk, goBack, goForward, preparedItems, publicAssets, publishedItems, setStatus, stepForward } from '../src/features/chat/model'
import type { Talk } from '../src/features/chat/model'
import { describeItems } from '../src/features/chat/slides'
import { DEFAULT_FALLBACK_CPS } from '../src/features/present/timing'
import { aiOptions } from './ai'
import { ENGINE, TYPES } from './browser'
import { flag, integer, itemText, line, note, print, string, talkOf } from './command'
import type { Command, Values } from './command'
import type { StageState } from './engine/stage'
import { audienceView } from './export'
import { createNarrator, readNarration, recordNarration, setupSpeech, sleep } from './narration'
import type { Outlet, Sound } from './narration'
import { shareTalk } from './network'
import { untilStopped } from './stop'
import { STREAMING_URL, checkStreaming, streamingOutlet } from './streaming'
import type { Store } from './store'

export const PRESENT_HELP = `Presenting from this machine
  preview <talk> [--port <number>]      Serve a page with everything in it that follows edits
  present <talk> [--port <number>]      Serve a page with what was shown; the arrow keys go on and back
      [--auto] [--now]                  Go on by itself, to the end, and exit: from when the page is opened
                                        (--now: at once), as long as each text, sound or video takes
      [--pace <number>]                 Characters per second of texts that are not read aloud (${DEFAULT_FALLBACK_CPS})
      [--speak] [--voice <name>] [--speech-model <id>] [--ai-url <url> | --ai-room <room>]
                                        Read messages and speaker notes aloud in the page
      [--share] [--app-url <url>]       Also share it over the network, as the share command does
      [--subtitles] [--avatar] [--streaming-url <url>]
                                        Also pass what is said to TC Streaming (default: ${STREAMING_URL});
                                        its avatar then speaks instead of the page, and the next line waits for it
  The server of present is for programs on this machine, such as TC Streaming or OBS:
    /            the page, with its sound         /subtitles  what is said, on a transparent page
    /state       where it is, as JSON              /feed       events: state, line, line-end, done, ended
  These and what is passed to TC Streaming follow Stage Link v1 (tc-stage-link/1) of tik-choco-lab/protocol.
  Agents follow and steer it with the MCP tools of "tc-presenter mcp" (status, next, back, wait).
  For example: tc-streaming source add web slides <url>`

const POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'"

/** Serves one presentation on the loopback interface only. Nothing can be changed through it. */
export async function serveTalk(store: Store, talkId: string, { preview, port }: { preview: boolean; port: number }) {
  const followers = new Set<ServerResponse>()
  const listeners = new Set<ServerResponse>()
  /** The latest sounds, for the page and for other programs that follow the feed. */
  const sounds = new Map<string, Sound>()
  let offered: { name: string; data: Sound } | null = null
  let count = 0
  const offer = (data: Sound) => {
    const name = String(count += 1)
    sounds.set(name, data)
    for (const old of sounds.keys()) if (sounds.size > 8) sounds.delete(old)
    return (offered = { name, data }).name
  }
  let open = () => {}
  const opened = new Promise<void>((resolve) => { open = resolve })
  const current = () => store.listTalks().find(({ id }) => id === talkId)
  const message = () => {
    const talk = current()
    return talk && `data: ${JSON.stringify({ talk: audienceView(talk, preview), preview } satisfies StageState)}\n\n`
  }
  /** Only what was shown, as for the page. */
  const state = () => {
    const talk = current()
    if (!talk) return null
    const last = (preview ? [...publishedItems(talk), ...preparedItems(talk)] : publishedItems(talk)).at(-1)
    return { ...describeTalk(talk), last: last ? { id: last.id, kind: last.kind } : null, narration: readNarration(store, talkId) }
  }
  const event = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`
  let last = message()
  let lastState = JSON.stringify(state())

  const server = createServer((request, response) => {
    const send = (type: string, body: Uint8Array | string | undefined, headers = {}) => {
      if (body) response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }).end(body)
      else response.writeHead(404).end()
    }
    const page = (file: string) => send('text/html; charset=utf-8', readFileSync(path.join(ENGINE, file)), { 'Content-Security-Policy': POLICY })
    const subscribe = (set: Set<ServerResponse>, first: string) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).write(first)
      set.add(response)
      response.on('close', () => set.delete(response))
    }
    // A site on the internet can point its own name at this address.
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.host ?? '')) { response.writeHead(403).end(); return }
    if (request.method !== 'GET') { response.writeHead(405).end(); return }
    const [, part, name] = /^\/(\w*)\/?([\w.%-]*)$/.exec(request.url ?? '') ?? []
    if (part === '') page('stage.html')
    else if (part === 'subtitles' && !name) page('subtitles.html')
    else if (part === 'assets' && /^\w[\w.-]*$/.test(name)) {
      const file = path.join(ENGINE, 'assets', name)
      send(TYPES[path.extname(file)] ?? 'application/octet-stream', existsSync(file) ? readFileSync(file) : undefined)
    } else if (part === 'files') {
      const talk = current()
      const asset = talk && publicAssets(audienceView(talk, preview)).find(({ id }) => encodeURIComponent(id) === name)
      send(asset?.mime ?? '', asset && store.getAsset(asset.id))
    } else if (part === 'sound') {
      const sound = sounds.get(name)
      send(sound?.type || 'application/octet-stream', sound?.bytes)
    } else if (part === 'events' && !name) {
      subscribe(followers, message() ?? '\n')
      open()
    } else if (part === 'state' && !name) {
      const now = state()
      send('application/json', now ? JSON.stringify(now) : undefined)
    } else if (part === 'feed' && !name) {
      subscribe(listeners, event('state', state()))
    } else response.writeHead(404).end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use; choose another with --port`) : error))
    server.listen(port, '127.0.0.1', resolve)
  })
  const broadcast = (to: Set<ServerResponse>, text: string) => { for (const response of to) response.write(text) }
  const tell = (type: string, data: unknown) => broadcast(listeners, event(type, data))
  const update = () => {
    const next = message()
    if (next && next !== last) broadcast(followers, last = next)
    const now = state()
    const text = JSON.stringify(now)
    if (text === lastState) return
    const ended = now?.status === 'ended' && JSON.parse(lastState)?.status !== 'ended'
    lastState = text
    tell('state', now)
    if (ended) tell('ended', { talkId })
  }
  const stopWatching = store.watch(update)
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    /** Resolves when a page is there for the first time. */
    opened,
    /** Does not wait for the next look at the library. */
    update,
    /** Pages that are open play it once; null stops it. */
    play(data: Sound | null) {
      const name = data && (offered?.data === data ? offered.name : offer(data))
      broadcast(followers, `event: sound\ndata: ${name ?? ''}\n\n`)
    },
    /** Events of the narration for the feed. */
    outlet: {
      say: ({ itemId, index, lines, text, sound, lineId }) => {
        tell('line', { itemId, index, lines, text, sound: sound && `/sound/${offer(sound)}`, ms: sound?.ms ?? null, lineId })
      },
      said: ({ itemId, index }) => tell('line-end', { itemId, index }),
      done: (itemId) => tell('done', { itemId }),
    } satisfies Outlet,
    close: () => { stopWatching(); server.close(); server.closeAllConnections() },
  }
}

/** Reads single keys while `run` is going on. Without a terminal there are none. */
async function withKeys(press: (key: string) => void, run: () => Promise<void>): Promise<void> {
  const { stdin } = process
  if (!stdin.isTTY) return run()
  emitKeypressEvents(stdin)
  stdin.setRawMode(true)
  const listener = (_: string, key: { name?: string; ctrl?: boolean }) => {
    if (key.name === 'q' || (key.ctrl && key.name === 'c')) process.emit('SIGINT')
    else if (key.name) press(key.name)
  }
  stdin.on('keypress', listener)
  try {
    await run()
  } finally {
    stdin.off('keypress', listener)
    stdin.setRawMode(false)
    stdin.pause()
  }
}

const portOf = (values: Values) => integer(values.port, 'port', [0, 65535], 0)

type Narrator = ReturnType<typeof createNarrator>

/** Performs what is shown from now on, whichever command or device shows it. Something newer interrupts it. */
function follow(store: Store, talkId: string, narrator: Narrator): () => void {
  const shown = () => { const talk = store.listTalks().find(({ id }) => id === talkId); return talk ? publishedItems(talk) : [] }
  let before = shown()
  let running = new AbortController()
  const stop = store.watch(() => {
    const now = shown()
    if (now.at(-1)?.id === before.at(-1)?.id) return
    const known = new Set(before.map(({ id }) => id))
    before = now
    running.abort()
    running = new AbortController()
    const item = now.at(-1)
    if (item && !known.has(item.id)) void narrator.perform(item, running.signal)
    else void narrator.settle(item?.id)
  })
  return () => { stop(); running.abort() }
}

/** From the next item to the end of the presentation. */
async function runAll(store: Store, talkId: string, narrator: Narrator, changed: (talk: Talk) => void, signal: AbortSignal): Promise<void> {
  const current = () => store.listTalks().find(({ id }) => id === talkId)
  for (let talk = current(); talk && !signal.aborted; talk = current()) {
    const [next] = preparedItems(talk)
    if (!next || talk.phase.status === 'ended') break
    await narrator.prepare(next).catch((error) => note(error.message))
    if (signal.aborted) return
    const now = store.updateTalk(talkId, (latest) => stepForward(latest) ?? latest)
    changed(now)
    const item = publishedItems(now).at(-1)
    if (item) await narrator.perform(item, signal)
  }
  if (!signal.aborted && current()) changed(store.updateTalk(talkId, (talk) => setStatus(talk, 'ended')))
}

export const presentCommands: Record<string, Command> = {
  preview: {
    args: [1, 1],
    options: { port: string },
    run: async (store, [ref], values) => {
      const server = await serveTalk(store, talkOf(store, ref).id, { preview: true, port: portOf(values) })
      print(values.json ? JSON.stringify({ url: server.url }) : `${server.url}\nPress Ctrl+C to stop`)
      await untilStopped()
      server.close()
    },
  },
  present: {
    args: [1, 1],
    options: {
      port: string, auto: flag, now: flag, pace: string, speak: flag, voice: string, 'speech-model': string, 'ai-url': aiOptions['ai-url'], 'ai-room': aiOptions['ai-room'],
      share: flag, 'app-url': string, subtitles: flag, avatar: flag, 'streaming-url': string,
    },
    run: async (store, [ref], values) => {
      const talk = talkOf(store, ref)
      const { id } = talk
      for (const [option, needed] of [['now', ['auto']], ['voice', ['speak']], ['speech-model', ['speak']], ['ai-url', ['speak']], ['ai-room', ['speak']], ['app-url', ['share']], ['streaming-url', ['subtitles', 'avatar']]] as const) {
        if (values[option] !== undefined && !needed.some((name) => values[name])) throw new Error(`Use --${option} with --${needed.join(' or --')}`)
      }
      const pace = integer(values.pace, 'pace', [1, 100], DEFAULT_FALLBACK_CPS)
      const streaming = values.subtitles || values.avatar ? { url: String(values['streaming-url'] ?? STREAMING_URL), subtitles: !!values.subtitles, avatar: !!values.avatar } : null
      if (streaming && !/^https?:\/\//.test(streaming.url)) throw new Error('--streaming-url must be an http URL')
      if (streaming) await checkStreaming(streaming)
      const speak = values.speak ? await setupSpeech(values, pace) : null
      if (values.auto) goForward(talk)

      const server = await serveTalk(store, id, { preview: false, port: portOf(values) })
      // Agents (tc-presenter mcp) learn from the library what is being said.
      const record = recordNarration(store, id)
      record.start(publishedItems(talk).at(-1)?.id)
      const outlets: Outlet[] = [...(streaming ? [streamingOutlet(streaming)] : []), server.outlet, record]
      const narrator = createNarrator({ store, speak, outlets, pace, play: server.play })
      const ending = new AbortController()
      const stopped = untilStopped().then(() => ending.abort())
      let stopFollowing = () => {}
      let stopShowing = () => {}
      try {
        // A voice that does not work is better known before anybody watches.
        const [first] = preparedItems(talk)
        if (first) await narrator.prepare(first)
        const tell = (json: object, text: string) => print(values.json ? JSON.stringify(json) : text)
        tell({ url: server.url }, `${server.url}\nPress Ctrl+C to stop`)
        const show = (now: Talk | undefined) => {
          if (!now) return
          const [next] = preparedItems(now)
          print(`\n${line(now)}\n${next ? `Next: ${itemText(now)(next)}` : 'Nothing is left to show'}`)
        }

        let finished: Promise<boolean | void> = stopped
        if (values.auto) {
          const changed = (now: Talk) => {
            server.update()
            const item = publishedItems(now).at(-1)
            if (now.phase.status === 'ended') tell({ status: 'ended' }, 'The presentation has ended')
            else if (item) tell({ shown: describeItems(now)(item) }, itemText(now)(item))
          }
          const run = async () => {
            if (!values.now) {
              if (!values.json) print('It begins when the page is opened')
              await Promise.race([server.opened, stopped])
            }
            // The page needs a moment until it is painted, and a stream until it has the page.
            await sleep(1_000, ending.signal)
            await runAll(store, id, narrator, changed, ending.signal)
            await sleep(1_000, ending.signal)
            return !ending.signal.aborted
          }
          finished = run()
          // Reported below, also when sharing has not begun to wait for it.
          finished.catch(() => {})
        } else {
          stopFollowing = follow(store, id, narrator)
          if (!values.json && process.stdin.isTTY) {
            print('→ Space Enter: go on   ← : go back   q: quit')
            show(talk)
            stopShowing = store.watch(() => show(store.listTalks().find((entry) => entry.id === id)))
          }
        }
        await withKeys((key) => {
          const edit = values.auto ? null : ['right', 'space', 'return', 'enter', 'pagedown'].includes(key) ? goForward : ['left', 'pageup'].includes(key) ? goBack : null
          try {
            if (edit) store.updateTalk(id, edit)
          } catch (error) {
            note((error as Error).message)
          }
        }, async () => {
          if (values.share) await shareTalk(store, id, values['app-url'], (url) => tell({ audienceUrl: url }, `Audience link: ${url}`), finished)
          else await finished
        })
      } finally {
        ending.abort()
        stopShowing()
        stopFollowing()
        server.close()
        record.close()
      }
    },
  },
}

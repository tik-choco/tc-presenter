// Shows a talk in the browser from this machine: `preview` while writing,
// `present` for the audience's window, with the keyboard here as the remote.
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { emitKeypressEvents } from 'node:readline'
import { preparedItems, publicAssets, publishedItems } from '../src/features/chat/model'
import { talkHtml } from '../src/features/chat/talkHtml'
import { flag, integer, line, messageText, note, print, string, talkOf } from './command'
import type { Command, Values } from './command'
import { audienceView } from './html'
import { STREAMING_URL, checkStreaming, streamItem } from './streaming'
import type { Streaming } from './streaming'
import type { Store } from './store'
import { sendNext, takeBack } from './talks'
import { shareTalk } from './network'
import { untilStopped } from './stop'

export const PRESENT_HELP = `Showing a presentation on this machine
  preview <talk> [--port <number>]      Show every message in the browser and follow edits
  present <talk> [--port <number>]      Show the sent messages; the arrow keys send and take back
      [--share]                         Also share them over the network, as the share command does
      [--subtitles] [--avatar] [--streaming-url <url>]
                                        Also pass sent messages to TC Streaming (default: ${STREAMING_URL})`

/** Updates the list in place, so that a playing video goes on. */
const SCRIPT = `
const update = async () => {
  const response = await fetch('/')
  if (!response.ok) return
  const page = new DOMParser().parseFromString(await response.text(), 'text/html')
  const list = document.querySelector('.ct-list'), before = list.children.length
  document.title = page.title
  document.querySelector('h1').textContent = page.querySelector('h1').textContent
  const items = [...page.querySelectorAll('.ct-item')]
  items.forEach((item, index) => {
    const old = document.getElementById(item.id)
    const node = old && old.outerHTML === item.outerHTML ? old : item
    if (old && node !== old) old.replaceWith(node)
    if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null)
  })
  while (list.children.length > items.length) list.lastChild.remove()
  if (items.length > before) list.lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'end' })
}
let queue = Promise.resolve()
new EventSource('/events').onmessage = () => { queue = queue.then(update).catch(() => {}) }`

/** Serves one talk on the loopback interface only. Nothing can be changed through it. */
export async function serveTalk(store: Store, talkId: string, { all, port }: { all: boolean; port: number }) {
  const followers = new Set<ServerResponse>()
  const view = () => {
    const talk = store.listTalks().find(({ id }) => id === talkId)
    return talk && audienceView(talk, all)
  }

  function file(request: IncomingMessage, response: ServerResponse, id: string): void {
    const asset = publicAssets(view()!).find((entry) => entry.id === id)
    const bytes = asset && store.getAsset(id)
    if (!bytes) { response.writeHead(404).end(); return }
    const headers = { 'Content-Type': asset.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
    if (!range) { response.writeHead(200, { ...headers, 'Content-Length': bytes.length }).end(bytes); return }
    const start = Number(range[1])
    const end = Math.min(range[2] ? Number(range[2]) : Infinity, bytes.length - 1)
    if (start > end) { response.writeHead(416, { 'Content-Range': `bytes */${bytes.length}` }).end(); return }
    response.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${bytes.length}` }).end(bytes.subarray(start, end + 1))
  }

  const server = createServer((request, response) => {
    // A site on the internet can point its own name at this address.
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(request.headers.host ?? '')) { response.writeHead(403).end(); return }
    const talk = view()
    if (request.method !== 'GET' || !talk) { response.writeHead(talk ? 405 : 404).end(); return }
    if (request.url === '/events') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }).write('data:\n\n')
      followers.add(response)
      response.on('close', () => followers.delete(response))
    } else if (request.url === '/') {
      const nonce = randomBytes(16).toString('base64')
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end(talkHtml(talk, {
        src: (id) => `/files/${id.slice(2)}`, media: "'self'",
        script: { policy: `script-src 'nonce-${nonce}'; connect-src 'self'`, html: `<script nonce="${nonce}">${SCRIPT}</script>` },
      }))
    } else if (request.url?.startsWith('/files/')) {
      file(request, response, `f:${request.url.slice(7)}`)
    } else response.writeHead(404).end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use; choose another with --port`) : error))
    server.listen(port, '127.0.0.1', resolve)
  })
  const stopWatching = store.watch(() => { for (const response of followers) response.write('data:\n\n') })
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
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

const report = (url: string, values: Values) => print(values.json ? JSON.stringify({ url }) : `${url}\nPress Ctrl+C to stop`)

/** Passes on what is sent from now on, whichever command or device sends it. */
function follow(store: Store, talkId: string, streaming: Streaming): () => void {
  const sent = () => publishedItems(store.listTalks().find(({ id }) => id === talkId) ?? { items: [] } as never)
  const seen = new Set(sent().map(({ id }) => id))
  let queue = Promise.resolve()
  return store.watch(() => {
    for (const item of sent()) {
      if (seen.has(item.id)) continue
      seen.add(item.id)
      queue = queue.then(() => streamItem(streaming, item)).catch((error) => note(error.message))
    }
  })
}

export const presentCommands: Record<string, Command> = {
  preview: {
    args: [1, 1],
    options: { port: string },
    run: async (store, [ref], values) => {
      const server = await serveTalk(store, talkOf(store, ref).id, { all: true, port: integer(values.port, 'port', [0, 65535], 0) })
      report(server.url, values)
      await untilStopped()
      server.close()
    },
  },
  present: {
    args: [1, 1],
    options: { port: string, share: flag, 'app-url': string, subtitles: flag, avatar: flag, 'streaming-url': string },
    run: async (store, [ref], values) => {
      const { id } = talkOf(store, ref)
      const streaming = { url: String(values['streaming-url'] ?? STREAMING_URL), subtitles: !!values.subtitles, avatar: !!values.avatar }
      if (values['streaming-url'] !== undefined && !/^https?:\/\//.test(streaming.url)) throw new Error('--streaming-url must be an http URL')
      const stream = streaming.subtitles || streaming.avatar
      if (values['streaming-url'] !== undefined && !stream) throw new Error('Use --subtitles or --avatar with --streaming-url')
      if (stream) await checkStreaming(streaming)
      const server = await serveTalk(store, id, { all: false, port: integer(values.port, 'port', [0, 65535], 0) })
      const stopFollowing = stream ? follow(store, id, streaming) : () => {}
      report(server.url, values)
      const interactive = !values.json && process.stdin.isTTY
      const show = () => {
        const talk = store.listTalks().find((entry) => entry.id === id)
        if (!talk) return
        const [next] = preparedItems(talk)
        print(`\n${line(talk)}\n${next ? `Next: ${messageText(next)}` : 'No more prepared messages'}`)
      }
      if (interactive) { print('→ Space Enter: send the next message   ← : take it back   q: quit'); show() }
      const stopShowing = interactive ? store.watch(show) : () => {}
      try {
        await withKeys((key) => {
          const edit = ['right', 'space', 'return', 'enter', 'pagedown'].includes(key) ? sendNext : ['left', 'pageup'].includes(key) ? takeBack : null
          try {
            if (edit) store.updateTalk(id, edit)
          } catch (error) {
            note((error as Error).message)
          }
        }, async () => {
          const stopped = untilStopped()
          if (values.share) await shareTalk(store, id, values['app-url'], (url) => print(values.json ? JSON.stringify({ audienceUrl: url }) : `Audience link: ${url}`), stopped)
          else await stopped
        })
      } finally {
        stopShowing()
        stopFollowing()
        server.close()
      }
    },
  },
}

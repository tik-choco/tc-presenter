// A Nostr relay on this machine with just what mistlib's signaling needs, so
// that the network tests do not touch the internet.
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'

function frame(text) {
  const body = Buffer.from(text)
  const head = body.length < 126 ? Buffer.from([0x81, body.length])
    : body.length < 65536 ? Buffer.from([0x81, 126, body.length >> 8, body.length & 255])
      : Buffer.concat([Buffer.from([0x81, 127, 0, 0, 0, 0]), Buffer.from(new Uint32Array([body.length]).buffer).swap32()])
  return Buffer.concat([head, body])
}

/** Calls `receive` with every text message of a client. */
function read(socket, receive) {
  let data = Buffer.alloc(0)
  let parts = []
  socket.on('data', (chunk) => {
    data = Buffer.concat([data, chunk])
    for (;;) {
      if (data.length < 2) return
      const short = data[1] & 127
      const offset = short < 126 ? 2 : short === 126 ? 4 : 10
      if (data.length < offset + 4) return
      const length = short < 126 ? short : short === 126 ? data.readUInt16BE(2) : data.readUInt32BE(6)
      if (data.length < offset + 4 + length) return
      const mask = data.subarray(offset, offset + 4)
      const body = Buffer.from(data.subarray(offset + 4, offset + 4 + length)).map((byte, index) => byte ^ mask[index % 4])
      const [final, opcode] = [data[0] & 128, data[0] & 15]
      data = data.subarray(offset + 4 + length)
      if (opcode === 8) { socket.end(); return }
      if (opcode === 9) socket.write(Buffer.concat([Buffer.from([0x8a, body.length]), body]))
      if (opcode > 2) continue
      parts.push(body)
      if (final) { receive(Buffer.concat(parts).toString()); parts = [] }
    }
  })
}

const matches = (event, filter) => Object.entries(filter).every(([key, value]) => (
  key === 'ids' ? value.includes(event.id) : key === 'authors' ? value.includes(event.pubkey) : key === 'kinds' ? value.includes(event.kind)
    : key === 'since' ? event.created_at >= value : key === 'until' ? event.created_at <= value
      : key[0] === '#' ? event.tags.some(([name, tag]) => name === key.slice(1) && value.includes(tag)) : true))

export async function startRelay() {
  const clients = new Set()
  const events = []
  const server = createServer((_, response) => response.writeHead(404).end())
  server.on('upgrade', (request, socket) => {
    const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    const client = { subscriptions: new Map(), send: (message) => { if (socket.writable) socket.write(frame(JSON.stringify(message))) } }
    clients.add(client)
    socket.on('close', () => clients.delete(client)).on('error', () => {})
    read(socket, (text) => {
      const [type, value, ...filters] = JSON.parse(text)
      if (type === 'REQ') {
        client.subscriptions.set(value, filters)
        for (const event of events) if (filters.some((filter) => matches(event, filter))) client.send(['EVENT', value, event])
        client.send(['EOSE', value])
      } else if (type === 'CLOSE') client.subscriptions.delete(value)
      else if (type === 'EVENT') {
        events.push(value)
        client.send(['OK', value.id, true, ''])
        for (const other of clients) {
          for (const [id, wanted] of other.subscriptions) if (wanted.some((filter) => matches(value, filter))) other.send(['EVENT', id, value])
        }
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `ws://127.0.0.1:${server.address().port}`, events, close: () => { server.close(); server.closeAllConnections() } }
}

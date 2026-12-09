// The MCP tools of the app (lib/agentTools) for this library, over standard
// input and output. The app asks before every change; here that is up to the
// MCP client the user configured. While `present` runs, agents also learn
// from the library what it is saying (narration.ts).
import { createInterface } from 'node:readline'
import { Ajv } from 'ajv'
import { createAgentTools } from '../src/lib/agentTools/tools'
import { string } from './command'
import type { Command } from './command'
import { readNarration } from './narration'
import type { Store } from './store'

export const MCP_HELP = `AI agents
  mcp [--access <read | write | all>]   Serve the presentations to an MCP client over standard input and output:
                                        write them, show them step by step (next, back), and follow
                                        a running present (status, wait). --access limits the client to
                                        reading (read), also creating, adding and stepping (write, the
                                        default), or also editing and deleting (all)`

const ACCESS = ['read', 'write', 'all'] as const
type Access = typeof ACCESS[number]

/** What a tool needs, by its annotations: changes that overwrite or remove what is there need all. */
function needs({ readOnlyHint, destructiveHint }: { readOnlyHint?: boolean; destructiveHint?: boolean }): Access {
  return readOnlyHint ? 'read' : destructiveHint === false ? 'write' : 'all'
}

const allows = (access: Access, need: Access) => ACCESS.indexOf(need) <= ACCESS.indexOf(access)

function accessOf(value: unknown): Access {
  // Editing and deleting what is there is never allowed without asking for it, as in tc-books.
  if (value === undefined) return 'write'
  if (!ACCESS.includes(value as Access)) throw new Error('--access must be read, write or all')
  return value as Access
}

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

class RpcError extends Error {
  readonly code: number
  constructor(code: number, message: string) { super(message); this.code = code }
}

function toolsOf(store: Store) {
  const tools = createAgentTools({
    listTalks: async () => store.listTalks(),
    getTalk: async (id) => store.listTalks().find((talk) => talk.id === id),
    addTalk: async (talk) => store.addTalk(talk),
    updateTalk: async (id, edit, files = []) => {
      const bytes = await Promise.all(files.map(async ({ asset, blob }) => ({ asset, bytes: new Uint8Array(await blob.arrayBuffer()) })))
      store.updateTalk(id, edit, bytes)
    },
    narration: async (id) => readNarration(store, id),
  })
  const ajv = new Ajv()
  return new Map(tools.map((tool) => [tool.name, { ...tool, need: needs(tool.definition.annotations ?? {}), validate: ajv.compile(tool.definition.inputSchema) }]))
}

export async function serveMcp(store: Store, input: NodeJS.ReadableStream, send: (message: object) => void, access: Access = 'write'): Promise<void> {
  const tools = toolsOf(store)
  const running = new Map<unknown, AbortController>()

  async function call(id: unknown, params: Record<string, any>): Promise<object> {
    const tool = tools.get(params.name)
    if (!tool) throw new RpcError(-32602, `Unknown tool: ${params.name}`)
    if (!allows(access, tool.need)) return { content: [{ type: 'text', text: `${tool.name} is not allowed; serve with "tc-presenter mcp --access ${tool.need}" to allow it` }], isError: true }
    const args: Record<string, unknown> = params.arguments ?? {}
    const controller = new AbortController()
    running.set(id, controller)
    try {
      const valid: boolean = tool.validate(args)
      if (!valid) throw new Error(`Invalid arguments: ${tool.validate.errors?.map(({ instancePath, message }) => `${instancePath} ${message}`.trim()).join(', ')}`)
      const result = await tool.run(args, controller.signal)
      return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result }
    } catch (error) {
      return { content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true }
    } finally {
      running.delete(id)
    }
  }

  async function answer(id: unknown, method: string, params: Record<string, any>): Promise<object> {
    switch (method) {
      case 'initialize': return {
        protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
        capabilities: { tools: {} }, serverInfo: { name: 'tc-presenter', title: 'TC Presenter', version: '1.0.0' },
      }
      case 'ping': return {}
      case 'tools/list': return { tools: [...tools.values()].filter(({ need }) => allows(access, need)).map(({ name, definition }) => ({ name, ...definition })) }
      case 'tools/call': return call(id, params)
      default: throw new RpcError(-32601, `Unknown method: ${method}`)
    }
  }

  const pending = new Set<Promise<void>>()
  for await (const text of createInterface({ input })) {
    if (!text.trim()) continue
    let message
    try { message = JSON.parse(text) } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }); continue }
    const { id, method, params } = message ?? {}
    if (typeof method !== 'string') {
      if (id === undefined) send({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } })
      continue
    }
    if (id === undefined) {
      if (method === 'notifications/cancelled') running.get(params?.requestId)?.abort()
      continue
    }
    const work = answer(id, method, params ?? {}).then(
      (result) => send({ jsonrpc: '2.0', id, result }),
      (error) => send({ jsonrpc: '2.0', id, error: { code: error instanceof RpcError ? error.code : -32603, message: error instanceof Error ? error.message : String(error) } }),
    ).finally(() => pending.delete(work))
    pending.add(work)
  }
  await Promise.all(pending)
}

export const mcpCommands: Record<string, Command> = {
  mcp: {
    args: [0, 0],
    options: { access: string },
    run: (store, _, values) => serveMcp(store, process.stdin, (message) => process.stdout.write(`${JSON.stringify(message)}\n`), accessOf(values.access)),
  },
}

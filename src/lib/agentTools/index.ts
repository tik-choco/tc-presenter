// Publishes the chat tools to the user's own mistl (MCP) once they have
// paired this site with it. Until then the provider stays off the network.
import { createProvider, fromSharedNodeScope, toolResult } from '@tik-choco/mistlib-mcp'
import type { Json, Provider } from '@tik-choco/mistlib-mcp'
import { createSharedNode } from '../aiNetwork'
import { localNodeId } from '../mistNode'
import * as store from '../../features/chat/store'
import { createAgentTools } from './tools'
import type { AgentTool, Preview } from './tools'

export interface Approval { tool: AgentTool; preview: Preview; answer: (allowed: boolean) => void }

export const agentTools = createAgentTools(store)

let approval: Approval | null = null
const listeners = new Set<(approval: Approval | null) => void>()

/** The request waiting for the user, shown by components/AgentApproval.tsx. */
export function subscribeApproval(listener: (approval: Approval | null) => void): () => void {
  listeners.add(listener)
  listener(approval)
  return () => listeners.delete(listener)
}

function show(next: Approval | null): void {
  approval = next
  for (const listener of listeners) listener(next)
}

// Requests that cannot be carried out. The library hides errors thrown while
// confirming, so the call goes on to runTool, which only reports the reason.
const rejected = new WeakMap<AbortSignal, unknown>()

export async function askApproval(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<boolean> {
  const tool = agentTools.find((entry) => entry.name === name)
  // Nobody could answer without the dialog, and only one request fits in it.
  if (!tool?.preview || approval || listeners.size === 0) return false
  let preview: Preview
  try {
    preview = await tool.preview(args)
  } catch (error) {
    rejected.set(signal, error)
    return true
  }
  if (approval || signal.aborted) return false
  return new Promise((resolve) => {
    const answer = (allowed: boolean) => {
      signal.removeEventListener('abort', expire)
      show(null)
      resolve(allowed && !signal.aborted)
    }
    const expire = () => answer(false)
    signal.addEventListener('abort', expire)
    show({ tool, preview, answer })
  })
}

export async function runTool(tool: AgentTool, args: Record<string, unknown>, signal: AbortSignal) {
  try {
    signal.throwIfAborted()
    if (rejected.has(signal)) throw rejected.get(signal)
    return await tool.run(args, signal) as Json
  } catch (error) {
    return toolResult({ content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true })
  }
}

function start(): Provider {
  const provider = createProvider({
    namespace: 'tc-presenter',
    title: 'TC Presenter',
    transport: fromSharedNodeScope(createSharedNode, localNodeId()),
    confirm: (request) => askApproval(request.name, request.arguments, request.signal),
  })
  for (const tool of agentTools) {
    provider.registerTool(tool.name, tool.definition, (args, { signal }) => runTool(tool, args, signal))
  }
  return provider
}

export const agentProvider = start()

#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
import { homedir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { AI_HELP } from './ai'
import { BROWSER_HELP } from './browser'
import { flag, printable, string } from './command'
import type { Command, Values } from './command'
import { DECK_HELP, deckCommands } from './decks'
import { GENERATE_HELP, generateCommands } from './generate'
import { MCP_HELP, mcpCommands } from './mcp'
import { PRESENT_HELP, presentCommands } from './present'
import { NETWORK_HELP, networkCommands } from './network'
import { openStore } from './store'
import { TALK_HELP, talkCommands } from './talks'

const commands: Record<string, Command> = { ...talkCommands, ...presentCommands, ...networkCommands, ...deckCommands, ...generateCommands, ...mcpCommands }

const HELP = `Usage: tc-presenter <command> [options]

${[TALK_HELP, PRESENT_HELP, NETWORK_HELP, DECK_HELP, GENERATE_HELP, AI_HELP, MCP_HELP].join('\n\n')}

<talk> and <message> are ids, or their first 4 or more characters.
Pass - instead of a Markdown file to read standard input.
${BROWSER_HELP}

Options
  --json         Print JSON
  --dir <path>   Library to use (default: $TC_PRESENTER_DIR, or the user's data directory)
  -h, --help     Show this help
`

function defaultDir(): string {
  const { TC_PRESENTER_DIR, LOCALAPPDATA, XDG_DATA_HOME } = process.env
  if (TC_PRESENTER_DIR) return TC_PRESENTER_DIR
  const data = process.platform === 'win32' ? LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local')
    : process.platform === 'darwin' ? path.join(homedir(), 'Library', 'Application Support')
      : XDG_DATA_HOME || path.join(homedir(), '.local', 'share')
  return path.join(data, 'tc-presenter')
}

async function main(argv: string[]): Promise<void> {
  const [first] = argv
  if (first === undefined || first === 'help' || first === '-h' || first === '--help') { process.stdout.write(HELP); return }
  // Some commands are two words: "vault status".
  const pair = argv.slice(0, 2).join(' ')
  const name = Object.hasOwn(commands, pair) ? pair : first
  if (!Object.hasOwn(commands, name)) throw new Error(`Unknown command: ${Object.keys(commands).some((entry) => entry.startsWith(`${first} `)) ? pair : first}. See tc-presenter --help`)
  const command = commands[name]
  const { values, positionals } = parseArgs({
    args: argv.slice(name === pair && argv.length > 1 ? 2 : 1), allowPositionals: true,
    options: { ...command.options, json: flag, dir: string, help: { type: 'boolean', short: 'h' } },
  }) as { values: Values; positionals: string[] }
  if (values.help) { process.stdout.write(HELP); return }
  const [least, most] = command.args
  if (positionals.length < least || positionals.length > most) throw new Error(`Wrong number of arguments for ${name}. See tc-presenter --help`)
  if (values.dir === '') throw new Error('--dir is empty')

  const store = openStore(path.resolve(String(values.dir ?? defaultDir())))
  try {
    const output = await command.run(store, positionals, values)
    if (output) process.stdout.write(`${values.json ? JSON.stringify(output.json, null, 2) : printable(output.text)}\n`)
  } finally {
    store.close()
  }
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`tc-presenter: ${printable(error instanceof Error ? error.message : String(error))}\n`)
  process.exitCode = 1
})

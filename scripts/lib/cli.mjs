// Helpers of the CLI tests.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { build } from 'vite'

const root = fileURLToPath(new URL('../..', import.meta.url))

/** Builds into a directory inside node_modules, so that the bundle finds its packages. */
export async function setup(name, { engine = false } = {}) {
  const outDir = path.join(root, 'node_modules/.tmp', name)
  await build({ configFile: path.join(root, 'cli/vite.config.ts'), logLevel: 'error', build: { outDir } })
  if (engine) await build({ configFile: path.join(root, 'cli/engine/vite.config.ts'), logLevel: 'error', build: { outDir: path.join(outDir, 'engine') } })
  const main = path.join(outDir, 'main.js')
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-presenter-cli-'))
  after(() => fs.rmSync(temp, { recursive: true, maxRetries: 5 }))
  // A failed test leaves its commands running, which would keep this process alive.
  const children = new Set()
  after(() => { for (const child of children) child.kill('SIGKILL') })
  const at = (file) => path.join(temp, file)
  const command = (dir, args) => [main, ...args, '--dir', at(dir)]
  const exec = (dir, args, input = '', env = {}) => spawnSync(process.execPath, command(dir, args), { input, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 120_000 })

  /** Runs a command without blocking this process, which may be serving it. */
  function start(dir, args, env = {}) {
    const child = spawn(process.execPath, command(dir, args), { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    children.add(child)
    child.on('close', () => children.delete(child))
    const out = { stdout: '', stderr: '' }
    for (const stream of ['stdout', 'stderr']) child[stream].setEncoding('utf8').on('data', (data) => { out[stream] += data })
    const done = new Promise((resolve) => child.on('close', (status) => resolve({ status, ...out })))
    return { child, out, done, stop: () => { child.kill('SIGINT'); return done } }
  }
  const library = (dir, env) => ({
    run(args, input) {
      const { status, stdout, stderr } = exec(dir, [...args, '--json'], input, env)
      assert.equal(status, 0, stderr)
      return JSON.parse(stdout)
    },
    fails(args, reason, input) {
      const { status, stdout, stderr } = exec(dir, args, input, env)
      assert.equal(status, 1, stderr)
      assert.equal(stdout, '')
      assert.match(stderr, reason)
    },
  })
  return { at, exec, start, library }
}

export async function until(check, what, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const value = await check()
    if (value) return value
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out: ${what}`)
}

/** For `skip`: the reason why tests that need a browser cannot run. */
export const noBrowser = !process.env.TC_PRESENTER_BROWSER && !fs.existsSync(chromium.executablePath()) && 'run "npx playwright-core install chromium" first'

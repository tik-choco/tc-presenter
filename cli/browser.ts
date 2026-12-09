// Runs the parts of the app that need a browser (rendering, WebRTC) in an
// installed Chrome, Edge or Chromium, without a window or the user's profile.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright-core'
import type { Browser, Page } from 'playwright-core'
import { note } from './command'
import type {} from './engine/main'
import type { Store } from './store'

export const BROWSER_HELP = `Commands that need a browser use an installed Chrome, Edge or Chromium. Set $TC_PRESENTER_BROWSER
to the path of another one, or install one with "npx playwright-core install chromium".
The browser keeps its sandbox, as what peers send is shown in it. Where Linux does not allow it, see
"Chromium's sandbox" in the README; TC_PRESENTER_NO_SANDBOX=1 turns it off, as a last resort.`

/** What others send (slides, images, videos) is decoded in the browser, so its sandbox stays on unless the user says otherwise. */
const sandboxed = () => process.env.TC_PRESENTER_NO_SANDBOX !== '1'

/** Ubuntu 23.10 and later let only programs with an AppArmor profile create the namespaces of the sandbox. */
function restrictedNamespaces(): boolean {
  try {
    return readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim() === '1'
  } catch {
    return false
  }
}

/** How to keep the sandbox on this machine; the last resort, without it, comes last. */
export function sandboxHelp(): string {
  const ways = ['The browser cannot start with its sandbox here.']
  if (process.platform === 'linux') {
    ways.push(restrictedNamespaces()
      ? 'AppArmor restricts unprivileged user namespaces: allow them for the browser with an AppArmor profile, use a browser that has one (such as Google Chrome) in $TC_PRESENTER_BROWSER, or pass a setuid chrome-sandbox in $CHROME_DEVEL_SANDBOX.'
      : 'Pass a setuid chrome-sandbox (owned by root, mode 4755) in $CHROME_DEVEL_SANDBOX.')
    ways.push('See "Chromium\'s sandbox" in the README.')
  }
  ways.push('If none of these is possible, TC_PRESENTER_NO_SANDBOX=1 starts it without the sandbox.')
  return ways.join(' ')
}

/** A secure context that only exists inside the browser; requests to it never leave this process. */
const ORIGIN = 'https://tc-presenter.localhost'
export const ENGINE = path.join(import.meta.dirname, 'engine')
export const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' }

async function launch(): Promise<Browser> {
  const executablePath = process.env.TC_PRESENTER_BROWSER
  const choices = executablePath ? [{ executablePath }]
    : [{ channel: 'chrome' }, { channel: 'msedge' }, { executablePath: chromium.executablePath() }, { executablePath: '/usr/bin/chromium' }]
  // Chrome and Edge come first: plain Chromium cannot write MP4 videos.
  const chromiumSandbox = sandboxed()
  if (!chromiumSandbox) note('The browser runs without its sandbox (TC_PRESENTER_NO_SANDBOX=1)')
  let reason: unknown
  let sandbox = false
  for (const choice of choices) {
    try {
      // The caller handles Ctrl+C, so that it can say goodbye to peers first.
      return await chromium.launch({ ...choice, chromiumSandbox, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false })
    } catch (error) {
      reason ??= error
      // A browser that is there but cannot make its sandbox matters more than those that are missing.
      if (chromiumSandbox && /sandbox/i.test((error as Error).message)) sandbox = true
    }
  }
  if (sandbox) throw new Error(sandboxHelp())
  if (executablePath) throw new Error(`The browser in $TC_PRESENTER_BROWSER does not start: ${(reason as Error).message.split('\n')[0]}`)
  throw new Error('This command needs Chrome, Edge or Chromium. Install one, or run "npx playwright-core install chromium"')
}

/** An empty page. */
export async function withBrowser<T>(run: (page: Page) => Promise<T>): Promise<T> {
  const browser = await launch()
  try {
    return await run(await browser.newPage())
  } finally {
    await browser.close()
  }
}

/** A page with `window.engine` (cli/engine). It finds the files of talks at `/files/<asset id>`. */
export function withEngine<T>(getAsset: Store['getAsset'], run: (page: Page) => Promise<T>): Promise<T> {
  return withBrowser(async (page) => {
    await page.route(`${ORIGIN}/**`, (route) => {
      const { pathname } = new URL(route.request().url())
      if (pathname.startsWith('/files/')) {
        const bytes = getAsset(decodeURIComponent(pathname.slice(7)))
        return route.fulfill(bytes ? { body: Buffer.from(bytes) } : { status: 404 })
      }
      const file = path.join(ENGINE, pathname === '/' ? 'index.html' : pathname)
      return route.fulfill(existsSync(file) ? { body: readFileSync(file), contentType: TYPES[path.extname(file)] ?? 'application/octet-stream' } : { status: 404 })
    })
    // For relays and mistl nodes on this machine or network. The page only runs the code next to this file.
    await page.context().grantPermissions(['local-network-access'], { origin: ORIGIN })
    await page.goto(`${ORIGIN}/`)
    await page.waitForFunction(() => !!window.engine)
    return run(page)
  })
}

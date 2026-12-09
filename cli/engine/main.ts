// Runs in the browser that cli/browser.ts starts. Each part is loaded when a
// command needs it; commands call it with `page.evaluate`.
import '../../src/styles/tokens.css'
import '../../src/styles/global.css'

const engine = {
  network: () => import('./network'),
  slides: () => import('./slides'),
}

export type Engine = typeof engine
declare global { interface Window { engine: Engine } }

window.engine = engine

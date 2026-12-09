import path from 'node:path'
import preact from '@preact/preset-vite'
import { defineConfig } from 'vite'

// The parts of the app that need a browser, loaded by cli/browser.ts.
export default defineConfig({
  root: import.meta.dirname,
  plugins: [preact()],
  build: { outDir: path.resolve(import.meta.dirname, '../../dist-cli/engine'), emptyOutDir: true, rolldownOptions: { input: ['index.html', 'stage.html', 'subtitles.html'].map((file) => path.join(import.meta.dirname, file)) } },
})

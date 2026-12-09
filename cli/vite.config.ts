import path from 'node:path'
import { defineConfig } from 'vite'

// Bundles the CLI with the app modules it shares; packages stay in node_modules.
export default defineConfig({
  root: path.resolve(import.meta.dirname, '..'),
  build: {
    ssr: 'cli/main.ts',
    outDir: 'dist-cli',
    emptyOutDir: true,
    copyPublicDir: false,
    target: 'node22',
  },
})

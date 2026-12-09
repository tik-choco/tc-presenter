// Loads modules of the app in Node.
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'vite'

const root = fileURLToPath(new URL('../..', import.meta.url))

/** `files` are relative to src/. The exports of all of them share one copy of the modules they import. */
export async function load(name, files) {
  // Inside node_modules, so that the bundle finds its packages.
  const outDir = path.join(root, 'node_modules/.tmp', name)
  const input = Object.fromEntries(files.map((file, index) => [`m${index}`, path.join(root, 'src', file)]))
  await build({ root, configFile: false, logLevel: 'error', build: { ssr: true, outDir, emptyOutDir: true, copyPublicDir: false, rolldownOptions: { input, output: { entryFileNames: '[name].mjs' } } } })
  const modules = await Promise.all(files.map((_, index) => import(pathToFileURL(path.join(outDir, `m${index}.mjs`)))))
  return Object.assign({}, ...modules)
}

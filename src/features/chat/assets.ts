// Where the parts that show a presentation find its files. Usually that is
// this browser's storage; the page the CLI serves replaces it.
import { getAsset, subscribe } from './store'

export const assetSource: { get: (id: string) => Promise<Blob | undefined>; subscribe: (listener: () => void) => () => void } = { get: getAsset, subscribe }

export function dataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
}

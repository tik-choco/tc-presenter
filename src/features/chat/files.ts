import { t } from '../../i18n'
import { MAX_ASSET_BYTES, assetId, kindForMime } from './model'
import type { Asset } from './model'
import type { AssetData } from './store'

export async function readFile(file: Blob): Promise<AssetData> {
  const name = file instanceof File && file.name ? `${file.name}: ` : ''
  if (!kindForMime(file.type)) throw new Error(name + t('chat.fileUnsupported'))
  if (file.size > MAX_ASSET_BYTES) throw new Error(name + t('chat.fileTooLarge'))
  const bytes = new Uint8Array(await file.arrayBuffer())
  const asset: Asset = { id: await assetId(bytes), mime: file.type, size: bytes.length }
  return { asset, blob: new Blob([bytes], { type: file.type }) }
}

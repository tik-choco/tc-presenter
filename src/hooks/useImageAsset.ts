import { useEffect, useState } from 'preact/hooks'
import { getCachedImageAsset, watchImageAsset } from '../lib/imageStore'

/** The image of a slide as a data URI; null until it is loaded. */
export function useImageAsset(assetId: string | undefined): string | null {
  const [, setLoaded] = useState('')
  useEffect(() => (assetId && !getCachedImageAsset(assetId) ? watchImageAsset(assetId, setLoaded) : undefined), [assetId])
  return assetId ? getCachedImageAsset(assetId) : null
}

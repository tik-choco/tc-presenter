/** A file of the library; the CLI answers these requests (browser.ts, present.ts). */
export async function fetchAsset(id: string): Promise<Blob | undefined> {
  const response = await fetch(`/files/${encodeURIComponent(id)}`)
  return response.ok ? response.blob() : undefined
}

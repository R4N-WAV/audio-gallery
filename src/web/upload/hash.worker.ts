/// <reference lib="webworker" />
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'

// Incremental SHA-256 of a File without loading it whole: 8 MiB slices.
self.onmessage = async (e: MessageEvent<{ file: File }>) => {
  const { file } = e.data
  const h = sha256.create()
  const step = 8 * 1024 * 1024
  try {
    for (let pos = 0; pos < file.size; pos += step) {
      h.update(new Uint8Array(await file.slice(pos, Math.min(file.size, pos + step)).arrayBuffer()))
      ;(self as unknown as Worker).postMessage({ progress: Math.min(1, (pos + step) / file.size) })
    }
    ;(self as unknown as Worker).postMessage({ digest: bytesToHex(h.digest()) })
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ error: (err as Error).message })
  }
}

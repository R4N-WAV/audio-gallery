/** Storage connection for this device. Lives only in this browser; never in the site or the repo. */
export interface StorageConfig {
  endpoint: string // e.g. s3.eu-central-003.backblazeb2.com
  bucket: string
  keyId: string
  appKey: string
  scheme?: 'https' | 'http' // http only for local tests
}

const KEY = 'ag.storage.v1'

export function regionOf(endpoint: string): string {
  const m = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(endpoint)
  return m ? m[1]! : 'us-east-1'
}

export function validateConfig(c: Partial<StorageConfig>): string | null {
  if (!c.endpoint || !/^[a-z0-9.-]+(:\d+)?$/i.test(c.endpoint)) return 'Enter the S3 endpoint shown on the bucket, like s3.eu-central-003.backblazeb2.com.'
  // B2 bucket names: 6–63 letters (either case), digits and dashes.
  if (!c.bucket || !/^[A-Za-z0-9-]{6,63}$/.test(c.bucket)) return 'Enter the bucket name exactly as it appears in Backblaze (6–63 letters, numbers and dashes, no spaces).'
  if (!c.keyId || !/^[A-Za-z0-9]{12,40}$/.test(c.keyId)) return 'The keyID looks wrong. Copy it again from Application Keys.'
  if (!c.appKey || !/^[A-Za-z0-9+/=_-]{20,80}$/.test(c.appKey)) return 'The applicationKey looks wrong. Copy it again (it is shown only once when created).'
  return null
}

export function loadConfig(): StorageConfig | null {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return null
    const c = JSON.parse(raw) as StorageConfig
    return validateConfig(c) ? null : c
  } catch { return null }
}
export function saveConfig(c: StorageConfig) { localStorage.setItem(KEY, JSON.stringify(c)) }
export function clearConfig() { localStorage.removeItem(KEY) }

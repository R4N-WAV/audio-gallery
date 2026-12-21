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
  if (!c.bucket || !/^[a-z0-9-]{6,63}$/.test(c.bucket)) return 'Enter the bucket name exactly as created (lowercase letters, numbers and dashes).'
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

/** Connection link for another device. The secret travels in the URL fragment, which browsers never send to servers. */
export function connectLink(c: StorageConfig): string {
  const payload = btoa(JSON.stringify([c.endpoint, c.bucket, c.keyId, c.appKey, c.scheme ?? 'https']))
  return `${location.origin}${location.pathname}#connect=${encodeURIComponent(payload)}`
}

/** Reads and removes a #connect= fragment. */
export function consumeConnectFragment(): StorageConfig | null {
  const m = /#connect=([^&]+)/.exec(location.hash)
  if (!m) return null
  history.replaceState(null, '', location.pathname + location.search)
  try {
    const [endpoint, bucket, keyId, appKey, scheme] = JSON.parse(atob(decodeURIComponent(m[1]!))) as string[]
    const c: StorageConfig = { endpoint: endpoint!, bucket: bucket!, keyId: keyId!, appKey: appKey!, scheme: scheme === 'http' ? 'http' : 'https' }
    return validateConfig(c) ? null : c
  } catch { return null }
}

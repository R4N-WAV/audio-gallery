import { useState } from 'react'
import { saveConfig, validateConfig, type StorageConfig } from '../b2/config'
import { S3Client, StorageError } from '../b2/s3'

/** First run on a device in serverless mode: connect to the owner's Backblaze B2 bucket. */
export function ConnectScreen({ onConnected }: { onConnected: (c: StorageConfig) => void }) {
  const [f, setF] = useState<StorageConfig>({ endpoint: '', bucket: '', keyId: '', appKey: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function connect() {
    const raw = f.endpoint.trim()
    // Plain http is accepted only for a local test endpoint on this machine.
    const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(raw)
    const c: StorageConfig = { endpoint: raw.replace(/^https?:\/\//, '').replace(/\/.*$/, ''), bucket: f.bucket.trim(), keyId: f.keyId.trim(), appKey: f.appKey.trim(), ...(local ? { scheme: 'http' as const } : {}) }
    const bad = validateConfig(c)
    if (bad) { setError(bad); return }
    setBusy(true); setError(null)
    try {
      await new S3Client(c).list('events/', undefined, 1)
      saveConfig(c)
      onConnected(c)
    } catch (e) {
      if (e instanceof StorageError && e.status === 0) {
        setError('The browser could not reach the bucket. Check the endpoint, and that the bucket’s CORS rules allow this site (see the steps above).')
      } else setError((e as Error).message)
    } finally { setBusy(false) }
  }

  const field = (k: keyof StorageConfig, label: string, hint: string, secret = false) => (
    <label className="field">{label}
      <input value={f[k] ?? ''} type={secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} autoCapitalize="none"
        onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder={hint} />
    </label>
  )
  return (
    <div className="state-box connect">
      <h2>Connect your storage</h2>
      <p>Your recordings live in your own private Backblaze B2 bucket. Enter its details once on this computer; your phone connects by scanning a code afterwards. The key stays on your devices only.</p>
      <form onSubmit={(e) => { e.preventDefault(); void connect() }}>
        {field('endpoint', 'S3 endpoint', 's3.eu-central-003.backblazeb2.com')}
        {field('bucket', 'Bucket name', 'my-audio-gallery')}
        {field('keyId', 'keyID', '005…')}
        {field('appKey', 'applicationKey', 'K005…', true)}
        {error && <p className="field-error" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
      </form>
    </div>
  )
}

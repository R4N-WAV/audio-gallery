import { useEffect, useState } from 'react'
import { saveConfig, validateConfig, type StorageConfig } from '../b2/config'
import { S3Client, StorageError } from '../b2/s3'
import { fetchVault, openVault, type Vault } from '../b2/vault'
import { PasswordSetup } from './PasswordSetup'

type Stage = 'checking' | 'signin' | 'setup' | 'password'

/** Sign in with the gallery password, or (first device) connect the Backblaze B2 bucket and choose that password. */
export function ConnectScreen({ onConnected }: { onConnected: (c: StorageConfig) => void }) {
  const [stage, setStage] = useState<Stage>('checking')
  const [vault, setVault] = useState<Vault | null>(null)
  const [password, setPassword] = useState('')
  const [f, setF] = useState<StorageConfig>({ endpoint: '', bucket: '', keyId: '', appKey: '' })
  const [connected, setConnected] = useState<StorageConfig | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { void fetchVault().then((v) => { setVault(v); setStage(v ? 'signin' : 'setup') }) }, [])

  /** Read and write test: catches CORS rules that allow downloads but block uploads from this site. */
  async function check(c: StorageConfig): Promise<boolean> {
    const s3 = new S3Client(c)
    try { await s3.list('events/', undefined, 1) } catch (e) {
      setError(e instanceof StorageError && e.status === 0
        ? 'The browser could not reach the bucket. Check the endpoint, and that the bucket’s CORS rule allows this site.'
        : (e as Error).message)
      return false
    }
    try { await s3.putJson('probe/connect-check.json', { at: Date.now() }) } catch (e) {
      setError(e instanceof StorageError && e.status === 0
        ? 'Reading works, but the bucket’s CORS rule blocks uploads from this site. Tell Claude: “uploads are blocked by CORS”, and it will fix the bucket rule.'
        : `Reading works, but saving was refused: ${(e as Error).message} Check the key has Read and Write access.`)
      return false
    }
    return true
  }

  async function signIn() {
    setBusy(true); setError(null)
    try {
      const c = await openVault(vault!, password)
      if (!c) { setError('That password isn’t right.'); return }
      if (await check(c)) { saveConfig(c); onConnected(c) }
    } finally { setBusy(false) }
  }

  async function connect() {
    const raw = f.endpoint.trim()
    // Plain http is accepted only for a local test endpoint on this machine.
    const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(raw)
    const c: StorageConfig = { endpoint: raw.replace(/^https?:\/\//, '').replace(/\/.*$/, ''), bucket: f.bucket.trim(), keyId: f.keyId.trim(), appKey: f.appKey.trim(), ...(local ? { scheme: 'http' as const } : {}) }
    const bad = validateConfig(c)
    if (bad) { setError(bad); return }
    setBusy(true); setError(null)
    try { if (await check(c)) { saveConfig(c); setConnected(c); setStage('password') } } finally { setBusy(false) }
  }

  if (stage === 'checking') return <p className="placeholder" role="status">Loading…</p>

  if (stage === 'signin') return (
    <div className="state-box connect">
      <h2>Sign in</h2>
      <p>Enter your gallery password.</p>
      <form onSubmit={(e) => { e.preventDefault(); void signIn() }}>
        <label className="field">Gallery password
          <input type="password" autoComplete="current-password" value={password} autoFocus onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <p className="field-error" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
      <button type="button" className="link setup-link" onClick={() => { setError(null); setStage('setup') }}>Set up storage instead</button>
    </div>
  )

  if (stage === 'password' && connected) return (
    <div className="state-box connect">
      <h2>Choose a password</h2>
      <PasswordSetup cfg={connected} doneLabel="Open my gallery" onDone={() => onConnected(connected)} />
    </div>
  )

  const field = (k: keyof StorageConfig, label: string, hint: string, secret = false) => (
    <label className="field">{label}
      <input value={f[k] ?? ''} type={secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} autoCapitalize="none"
        onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder={hint} />
    </label>
  )
  return (
    <div className="state-box connect">
      <h2>Set up storage</h2>
      <p>Your recordings live in your own private Backblaze B2 bucket. Enter its details once, on this computer. Afterwards you choose a password, and every other device just signs in with it.</p>
      <form onSubmit={(e) => { e.preventDefault(); void connect() }}>
        {field('endpoint', 'S3 endpoint', 's3.eu-central-003.backblazeb2.com')}
        {field('bucket', 'Bucket name', 'my-audio-gallery')}
        {field('keyId', 'keyID', '005…')}
        {field('appKey', 'applicationKey', 'K005…', true)}
        {error && <p className="field-error" role="alert">{error}</p>}
        <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</button>
      </form>
      {vault && <button type="button" className="link setup-link" onClick={() => { setError(null); setStage('signin') }}>Sign in with a password instead</button>}
    </div>
  )
}

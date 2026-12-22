import { useEffect, useState } from 'react'
import type { StorageConfig } from '../b2/config'
import { fetchVault, githubPublishUrl, passwordProblem, sealVault, type Vault } from '../b2/vault'

/** Choose the gallery password and publish the encrypted sign-in next to the site (one click on GitHub), then wait until it is live. */
export function PasswordSetup({ cfg, onDone, doneLabel = 'Done' }: { cfg: StorageConfig; onDone: () => void; doneLabel?: string }) {
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sealed, setSealed] = useState<{ vault: Vault; url: string | null } | null>(null)
  const [live, setLive] = useState(false)

  useEffect(() => {
    if (!sealed || live) return
    const check = () => void fetchVault().then((v) => { if (v?.data === sealed.vault.data) setLive(true) })
    check()
    const id = setInterval(check, 4000)
    return () => clearInterval(id)
  }, [sealed, live])

  async function save() {
    const bad = passwordProblem(pw)
    if (bad) { setError(bad); return }
    if (pw !== pw2) { setError('The two passwords don’t match.'); return }
    setBusy(true); setError(null)
    try {
      const vault = await sealVault(cfg, pw)
      const testEndpoint = import.meta.env.VITE_TEST_VAULT_ENDPOINT as string | undefined
      if (testEndpoint) { await fetch(testEndpoint, { method: 'PUT', body: JSON.stringify(vault) }) } // local test harness only
      const url = githubPublishUrl(vault)
      if (!url && !testEndpoint) { setError('Publishing the sign-in only works on the published site.'); return }
      setSealed({ vault, url })
    } finally { setBusy(false) }
  }

  if (live) return (
    <div className="password-setup">
      <p role="status"><strong>Done.</strong> Every device can now sign in with this password. Each browser asks for it once.</p>
      <button type="button" className="btn primary" onClick={onDone}>{doneLabel}</button>
    </div>
  )
  if (sealed) return (
    <div className="password-setup">
      <p>One step left: open GitHub and press <strong>Commit changes</strong>. The page is already filled in, and your storage key in it is encrypted.</p>
      <p className="hint" role="status">Waiting for the sign-in to go live… This takes about a minute after you commit. Keep this page open.</p>
      <div className="notice-actions">
        {sealed.url && <a className="btn primary" href={sealed.url} target="_blank" rel="noopener noreferrer">Open GitHub</a>}
        <button type="button" className="btn ghost" onClick={onDone}>{doneLabel}</button>
      </div>
    </div>
  )
  return (
    <form className="password-setup" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <p className="hint">Your phone and other devices sign in with this password instead of the storage details. It protects your recordings, so make it long: a short sentence you’ll remember works well.</p>
      <label className="field">Gallery password<input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></label>
      <label className="field">Type it again<input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="notice-actions">
        <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Encrypting…' : 'Save password'}</button>
        <button type="button" className="btn ghost" onClick={onDone}>Skip for now</button>
      </div>
    </form>
  )
}

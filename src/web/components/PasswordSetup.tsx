import { useState } from 'react'
import type { StorageConfig } from '../b2/config'
import { githubPublishUrl, passwordProblem, sealVault } from '../b2/vault'

/** Choose the gallery password and publish the encrypted sign-in next to the site (one click on GitHub). */
export function PasswordSetup({ cfg, onDone, doneLabel = 'Done' }: { cfg: StorageConfig; onDone: () => void; doneLabel?: string }) {
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [published, setPublished] = useState(false)

  async function save() {
    const bad = passwordProblem(pw)
    if (bad) { setError(bad); return }
    if (pw !== pw2) { setError('The two passwords don’t match.'); return }
    setBusy(true); setError(null)
    try {
      const vault = await sealVault(cfg, pw)
      const testEndpoint = import.meta.env.VITE_TEST_VAULT_ENDPOINT as string | undefined
      if (testEndpoint) { await fetch(testEndpoint, { method: 'PUT', body: JSON.stringify(vault) }) } // local test harness only
      else {
        const url = githubPublishUrl(vault)
        if (!url) { setError('Publishing the sign-in only works on the published site.'); return }
        window.open(url, '_blank', 'noopener')
      }
      setPublished(true)
    } finally { setBusy(false) }
  }

  if (published) return (
    <div className="password-setup">
      <p>On the GitHub page that just opened, press <strong>Commit changes</strong>.</p>
      <p className="hint">About a minute later, open this site on your phone and sign in with the password. Every device works the same way.</p>
      <button type="button" className="btn primary" onClick={onDone}>{doneLabel}</button>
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

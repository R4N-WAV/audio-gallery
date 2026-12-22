import { useState } from 'react'
import { clearConfig, loadConfig } from '../b2/config'
import { Sheet } from './Sheet'
import { Icon } from './Glyph'
import { PasswordSetup } from './PasswordSetup'

/** How other devices sign in, changing the password, and disconnecting this device. */
export function DevicesSheet({ onClose, onDisconnect, setPassword = false }: { onClose: () => void; onDisconnect: () => void; setPassword?: boolean }) {
  const cfg = loadConfig()
  const [changing, setChanging] = useState(setPassword)
  const [confirm, setConfirm] = useState(false)
  const site = `${location.host}${location.pathname}`.replace(/\/$/, '')
  return (
    <Sheet label="Devices" onClose={onClose}>
      <header className="sheet-head">
        <h2>Devices</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="sheet-scroll devices">
        {cfg ? (
          <>
            <h3>Your phone and other devices</h3>
            <p className="hint">Open <strong>{site}</strong> and sign in with your gallery password.</p>
            {changing ? <PasswordSetup cfg={cfg} onDone={() => setChanging(false)} />
              : <button type="button" className="btn ghost" onClick={() => setChanging(true)}>Set or change the password</button>}
            <h3>This device</h3>
            <p className="hint">Signed in to your storage.</p>
            {confirm ? (
              <div className="notice-actions">
                <button type="button" className="btn" onClick={() => { clearConfig(); onDisconnect() }}>Sign out of this device</button>
                <button type="button" className="btn ghost" onClick={() => setConfirm(false)}>Cancel</button>
              </div>
            ) : <button type="button" className="btn ghost" onClick={() => setConfirm(true)}>Sign out…</button>}
            <p className="hint">Signing out only forgets the key on this device. Your recordings stay in your storage.</p>
          </>
        ) : <p>This device isn’t signed in.</p>}
      </div>
    </Sheet>
  )
}

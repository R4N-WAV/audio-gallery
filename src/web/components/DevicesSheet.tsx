import { useMemo, useState } from 'react'
import qrcode from 'qrcode-generator'
import { clearConfig, connectLink, loadConfig } from '../b2/config'
import { Sheet } from './Sheet'
import { Icon } from './Glyph'

/** Show a QR code that connects another device (the key rides in the URL fragment, never sent to a server). */
export function DevicesSheet({ onClose, onDisconnect }: { onClose: () => void; onDisconnect: () => void }) {
  const cfg = loadConfig()
  const [reveal, setReveal] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const link = cfg ? connectLink(cfg) : ''
  const qr = useMemo(() => {
    if (!link) return ''
    const q = qrcode(0, 'M'); q.addData(link); q.make()
    return q.createDataURL(6, 2)
  }, [link])
  return (
    <Sheet label="Devices" onClose={onClose}>
      <header className="sheet-head">
        <h2>Devices</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="sheet-scroll devices">
        {cfg ? (
          <>
            <h3>Connect your phone</h3>
            <p className="hint">Open the Camera on your iPhone and point it at this code, then tap the link. Anyone who scans it gets full access to your recordings, so only show it to your own devices.</p>
            {reveal ? <img className="qr" src={qr} alt="QR code that connects another device to this gallery" width={240} height={240} />
              : <button type="button" className="btn primary" onClick={() => setReveal(true)}>Show code</button>}
            <h3>This device</h3>
            <p className="hint">Connected to bucket {cfg.bucket}.</p>
            {confirm ? (
              <div className="notice-actions">
                <button type="button" className="btn" onClick={() => { clearConfig(); onDisconnect() }}>Disconnect this device</button>
                <button type="button" className="btn ghost" onClick={() => setConfirm(false)}>Cancel</button>
              </div>
            ) : <button type="button" className="btn ghost" onClick={() => setConfirm(true)}>Disconnect this device…</button>}
            <p className="hint">Disconnecting only forgets the key here. Your recordings stay in your storage.</p>
          </>
        ) : <p>This device isn’t connected to storage.</p>}
      </div>
    </Sheet>
  )
}

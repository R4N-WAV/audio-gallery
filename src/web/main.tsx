import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { refresh, startPolling } from './store'
import { setBackend } from './backend'
import { B2Backend } from './b2/backend'
import { consumeConnectFragment, saveConfig } from './b2/config'
import { prepareListening, resumePendingListening } from './b2/upload'
import { hasUnsaved, isBusy, restorePersisted } from './upload/controller'
import { opaquePreferred } from './optics'
import './styles.css'

document.documentElement.dataset.surface = opaquePreferred() ? 'opaque' : 'glass'
window.addEventListener('beforeunload', (e) => { if (hasUnsaved()) { e.preventDefault(); e.returnValue = '' } })
// Serverless build (GitHub Pages): the library lives in the owner's own B2 bucket.
if (import.meta.env.VITE_STORAGE === 'b2') {
  const linked = consumeConnectFragment()
  if (linked) { saveConfig(linked); sessionStorage.setItem('ag.justConnected', '1') }
  const b2 = new B2Backend()
  b2.retryHandler = async (revId) => {
    const r = await prepareListening(b2, revId, null)
    if (r === 'unsupported') throw new Error('This browser can’t make listening copies. Open the gallery on your computer to prepare it; the original plays meanwhile.')
  }
  setBackend(b2)
  // A capable desktop quietly finishes listening copies other devices could not make.
  const finish = () => { if (b2.s3 && document.visibilityState === 'visible') void resumePendingListening(b2).then(() => refresh()).catch(() => undefined) }
  setTimeout(finish, 4000); setInterval(finish, 120_000)
}
startPolling(isBusy)
void restorePersisted()

const root = createRoot(document.getElementById('root')!)
if (import.meta.env.DEV && new URLSearchParams(location.search).has('calibrate')) {
  void import('./components/Calibrate').then(({ Calibrate }) => root.render(<StrictMode><Calibrate /></StrictMode>))
} else {
  root.render(<StrictMode><App /></StrictMode>)
}

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { startPolling } from './store'
import { hasUnsaved, isBusy, restorePersisted } from './upload/controller'
import { opaquePreferred } from './optics'
import './styles.css'

document.documentElement.dataset.surface = opaquePreferred() ? 'opaque' : 'glass'
window.addEventListener('beforeunload', (e) => { if (hasUnsaved()) { e.preventDefault(); e.returnValue = '' } })
startPolling(isBusy)
void restorePersisted()

const root = createRoot(document.getElementById('root')!)
if (import.meta.env.DEV && new URLSearchParams(location.search).has('calibrate')) {
  void import('./components/Calibrate').then(({ Calibrate }) => root.render(<StrictMode><Calibrate /></StrictMode>))
} else {
  root.render(<StrictMode><App /></StrictMode>)
}

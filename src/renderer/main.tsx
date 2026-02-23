import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import StatusOverlay from './components/StatusOverlay'
import { useRecordingStatus } from './hooks/useIPC'
import './styles/globals.css'

function OverlayRoot() {
  const { status } = useRecordingStatus()
  return <StatusOverlay status={status} />
}

const isOverlayRoute = window.location.hash === '#overlay'
if (isOverlayRoute) {
  document.documentElement.classList.add('overlay-mode')
  document.body.classList.add('overlay-mode')
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isOverlayRoute ? <OverlayRoot /> : <App />}
  </React.StrictMode>
)

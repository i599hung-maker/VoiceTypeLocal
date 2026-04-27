import { useState } from 'react'
import Sidebar, { type Page } from './components/Sidebar'
import Dashboard from './components/Dashboard'
import LiveTranscribe from './components/LiveTranscribe'
import Settings from './components/Settings'
import History from './components/History'
import PersonalDictionary from './components/PersonalDictionary'
import FileTranscribe from './components/FileTranscribe'
import { ToastProvider } from './components/Toast'

export default function App() {
  const [page, setPage] = useState<Page>('dashboard')

  return (
    <ToastProvider>
      <div className="flex h-screen bg-background-main font-display">
        {/* macOS window drag region */}
        <div className="fixed top-0 left-0 right-0 h-7 z-50" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties} />
        <Sidebar current={page} onNavigate={setPage} />
        <main className="flex-1 flex flex-col overflow-hidden">
          {/* macOS title bar spacer */}
          <div className="h-7 flex-shrink-0" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties} />
          {/* Page Content */}
          <div className="flex-1 overflow-auto">
            {page === 'dashboard' && <Dashboard />}
            {page === 'live-transcribe' && <LiveTranscribe />}
            {page === 'file-transcribe' && <FileTranscribe />}
            {page === 'settings' && <Settings />}
            {page === 'dictionary' && <PersonalDictionary />}
            {page === 'history' && <History />}
          </div>
        </main>
      </div>
    </ToastProvider>
  )
}

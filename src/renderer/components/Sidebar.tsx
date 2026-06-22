export type Page =
  | 'dashboard'
  | 'live-transcribe'
  | 'file-transcribe'
  | 'history'
  | 'dictionary'
  | 'settings'

interface SidebarProps {
  current: Page
  onNavigate: (page: Page) => void
}

const navItems: { id: Page; label: string; icon: string }[] = [
  { id: 'dashboard', label: '控制台', icon: 'dashboard' },
  { id: 'live-transcribe', label: '即時逐字稿', icon: 'graphic_eq' },
  { id: 'file-transcribe', label: '檔案逐字稿', icon: 'upload_file' },
  { id: 'history', label: '歷史記錄', icon: 'history' },
  { id: 'dictionary', label: '自定義詞典', icon: 'menu_book' },
  { id: 'settings', label: '系統設定', icon: 'settings' }
]

export default function Sidebar({ current, onNavigate }: SidebarProps) {
  return (
    <aside className="w-64 flex-shrink-0 bg-white border-r border-border-light flex flex-col justify-between pt-12 pb-6">
      {/* Logo & Nav */}
      <div className="flex flex-col gap-8">
        {/* Logo */}
        <div className="px-6 flex items-center gap-2.5">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" className="w-7 h-7 flex-shrink-0">
            <rect fill="currentColor" className="text-primary" x="126.96" y="437.54" width="70.01" height="148.92" rx="35" ry="35"/>
            <rect fill="currentColor" className="text-primary" x="266.97" y="245.52" width="70.01" height="532.97" rx="35" ry="35"/>
            <rect fill="currentColor" className="text-primary" x="406.99" y="357.35" width="70.01" height="309.3" rx="35" ry="35"/>
            <rect fill="currentColor" className="text-primary" x="547" y="135.71" width="70.01" height="752.58" rx="35" ry="35"/>
            <rect fill="currentColor" className="text-primary" x="687.02" y="357.35" width="70.01" height="309.3" rx="35" ry="35"/>
            <rect fill="currentColor" className="text-primary" x="827.03" y="437.54" width="70.01" height="148.92" rx="35" ry="35"/>
          </svg>
          <h1 className="text-lg font-bold tracking-tight text-slate-900 leading-none">VoiceTypeLocal</h1>
        </div>

        {/* Nav Items */}
        <nav className="flex flex-col gap-1 px-3">
          {navItems.map(item => (
            <button
              key={item.id}
              onClick={() => onNavigate(item.id)}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg font-semibold transition-colors text-left ${current === item.id
                  ? 'nav-item-active'
                  : 'text-text-muted hover:bg-slate-50'
                }`}
            >
              <span className="material-symbols-outlined">{item.icon}</span>
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      </div>

    </aside>
  )
}

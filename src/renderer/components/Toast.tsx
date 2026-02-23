import { createContext, useContext, useState, useCallback, useEffect } from 'react'

type ToastType = 'success' | 'error' | 'info'

interface ToastItem {
  id: number
  message: string
  type: ToastType
}

interface ToastContextValue {
  toast: (message: string, type?: ToastType) => void
}

const ToastContext = createContext<ToastContextValue>({ toast: () => {} })

export const useToast = () => useContext(ToastContext)

let nextId = 0

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const toast = useCallback((message: string, type: ToastType = 'info') => {
    const id = nextId++
    setToasts(prev => [...prev, { id, message, type }])
  }, [])

  const dismiss = useCallback((id: number) => {
    setToasts(prev => prev.filter(t => t.id !== id))
  }, [])

  return (
    <ToastContext.Provider value={{ toast }}>
      {children}
      <div className="fixed bottom-6 right-6 z-[9999] flex flex-col gap-3 pointer-events-none">
        {toasts.map(t => (
          <ToastCard key={t.id} item={t} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  )
}

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  useEffect(() => {
    const timer = setTimeout(() => onDismiss(item.id), 3000)
    return () => clearTimeout(timer)
  }, [item.id, onDismiss])

  const styles: Record<ToastType, { bg: string; icon: string; iconColor: string }> = {
    success: { bg: 'bg-zinc-50 border-zinc-300', icon: 'check_circle', iconColor: 'text-zinc-700' },
    error: { bg: 'bg-zinc-100 border-zinc-400', icon: 'error', iconColor: 'text-zinc-800' },
    info: { bg: 'bg-zinc-50 border-zinc-200', icon: 'info', iconColor: 'text-zinc-600' }
  }

  const s = styles[item.type]

  return (
    <div
      className={`pointer-events-auto flex items-center gap-3 px-5 py-3 rounded-xl border shadow-lg backdrop-blur-sm animate-slide-in ${s.bg}`}
    >
      <span className={`material-symbols-outlined text-xl ${s.iconColor}`}>{s.icon}</span>
      <span className="text-sm font-semibold text-slate-800">{item.message}</span>
      <button
        onClick={() => onDismiss(item.id)}
        className="ml-2 text-slate-400 hover:text-slate-600 cursor-pointer"
      >
        <span className="material-symbols-outlined text-base">close</span>
      </button>
    </div>
  )
}

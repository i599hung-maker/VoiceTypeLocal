import { useEffect, useState } from 'react'
import { useToast } from './Toast'
import type { LocalLLMStatus } from '../../shared/types'
import { LOCAL_LLM_MODEL_LABEL } from '../../shared/types'

function formatBytes(n: number | undefined): string {
  if (!n || n <= 0) return '-'
  const gb = n / (1024 * 1024 * 1024)
  if (gb >= 1) return `${gb.toFixed(2)} GB`
  const mb = n / (1024 * 1024)
  return `${mb.toFixed(1)} MB`
}

export default function LocalModelPanel() {
  const { toast } = useToast()
  const [status, setStatus] = useState<LocalLLMStatus | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let mounted = true
    void window.api.getLocalLLMStatus().then(s => {
      if (mounted) setStatus(s)
    })
    const off = window.api.onLocalLLMProgress((s: LocalLLMStatus) => {
      setStatus(s)
    })
    return () => {
      mounted = false
      off()
    }
  }, [])

  const handleDownload = async () => {
    setBusy(true)
    try {
      const s = await window.api.downloadLocalLLM()
      setStatus(s)
      if (s.state === 'ready') toast('本地模型下載完成', 'success')
      else if (s.state === 'error') toast(`下載失敗：${s.error ?? ''}`, 'error')
    } catch (e) {
      toast(`下載失敗：${String(e)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const handleCancel = async () => {
    try {
      const s = await window.api.cancelLocalLLMDownload()
      setStatus(s)
    } catch (e) {
      toast(`取消失敗：${String(e)}`, 'error')
    }
  }

  const handleDelete = async () => {
    if (!confirm(`確定要刪除 ${LOCAL_LLM_MODEL_LABEL} 模型嗎？`)) return
    setBusy(true)
    try {
      const s = await window.api.deleteLocalLLM()
      setStatus(s)
      toast('已刪除本地模型', 'success')
    } catch (e) {
      toast(`刪除失敗：${String(e)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  const state = status?.state ?? 'not-downloaded'
  const progress = Math.max(0, Math.min(100, status?.progress ?? 0))

  const stateBadge = (() => {
    switch (state) {
      case 'ready':
        return <span className="bg-emerald-50 text-emerald-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-emerald-200 flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
          已就緒
        </span>
      case 'loading':
        return <span className="bg-sky-50 text-sky-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-sky-200 flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse" />
          載入中
        </span>
      case 'downloading':
        return <span className="bg-sky-50 text-sky-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-sky-200 flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-sky-500 animate-pulse" />
          下載中
        </span>
      case 'error':
        return <span className="bg-red-50 text-red-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-red-200 flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500" />
          錯誤
        </span>
      default:
        return <span className="bg-slate-100 text-slate-500 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-slate-200 flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
          未下載
        </span>
    }
  })()

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h3 className="text-slate-900 text-lg font-bold">本地 LLM 模型</h3>
          {stateBadge}
        </div>
        <p className="text-slate-500 text-sm">
          {LOCAL_LLM_MODEL_LABEL} · 全離線推論，不送雲端，預估 ~8 GB。
        </p>
      </div>

      {status?.modelPath && (
        <p className="text-[11px] text-slate-400 break-all">
          儲存位置：{status.modelPath}
        </p>
      )}

      {state === 'downloading' && (
        <div>
          <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full bg-primary transition-all" style={{ width: `${progress}%` }} />
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {Math.round(progress)}% · {formatBytes(status?.bytesDownloaded)} / {formatBytes(status?.bytesTotal)}
          </p>
        </div>
      )}

      {state === 'error' && status?.error && (
        <p className="text-xs text-red-500">{status.error}</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {(state === 'not-downloaded' || state === 'error') && (
          <button
            onClick={handleDownload}
            disabled={busy}
            className="px-4 py-2 bg-primary text-white font-bold rounded-lg hover:brightness-110 transition-all text-sm cursor-pointer disabled:opacity-50"
          >
            下載模型
          </button>
        )}
        {state === 'downloading' && (
          <button
            onClick={handleCancel}
            className="px-4 py-2 bg-slate-100 text-slate-700 font-bold rounded-lg hover:bg-slate-200 transition-colors text-sm border border-slate-200 cursor-pointer"
          >
            取消下載
          </button>
        )}
        {(state === 'ready' || state === 'loading') && (
          <button
            onClick={handleDelete}
            disabled={busy}
            className="px-4 py-2 bg-red-50 text-red-600 font-bold rounded-lg hover:bg-red-100 transition-colors text-sm border border-red-200 cursor-pointer disabled:opacity-50"
          >
            刪除模型
          </button>
        )}
      </div>
    </div>
  )
}

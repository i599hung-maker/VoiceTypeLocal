import { useToast } from './Toast'
import { ALIGNMENT_MODEL } from '../../shared/alignment-model'
import { useAlignmentModelStatus } from '../hooks/useIPC'

function formatBytes(n: number | undefined): string {
  if (!n || n <= 0) return '-'
  const gb = n / (1024 * 1024 * 1024)
  if (gb >= 1) return `${gb.toFixed(2)} GB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

export default function AlignmentModelPanel() {
  const { toast } = useToast()
  const { status, download, cancel, delete: del } = useAlignmentModelStatus()
  const state = status.state
  const progress = Math.max(0, Math.min(100, status.progress ?? 0))

  const handleDownload = async () => {
    try {
      const s = await download()
      if (s.state === 'ready') toast(`${ALIGNMENT_MODEL.label} 下載完成`, 'success')
      else if (s.state === 'error') toast(`下載失敗：${s.error ?? ''}`, 'error')
    } catch (e) {
      toast(`下載失敗：${String(e)}`, 'error')
    }
  }

  const handleCancel = async () => {
    try {
      await cancel()
    } catch (e) {
      toast(`取消失敗：${String(e)}`, 'error')
    }
  }

  const handleDelete = async () => {
    if (!confirm(`確定要刪除 ${ALIGNMENT_MODEL.label} 嗎？`)) return
    try {
      await del()
      toast('已刪除對齊模型', 'success')
    } catch (e) {
      toast(`刪除失敗：${String(e)}`, 'error')
    }
  }

  const stateBadge = (() => {
    switch (state) {
      case 'ready':
        return <span className="bg-emerald-50 text-emerald-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-emerald-200 flex items-center gap-1">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
          已下載
        </span>
      case 'downloading':
        return <span className="bg-blue-50 text-blue-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-blue-200">
          下載中
        </span>
      case 'error':
        return <span className="bg-red-50 text-red-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-red-200">
          下載失敗
        </span>
      default:
        return <span className="bg-slate-100 text-slate-500 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-slate-200">
          未下載
        </span>
    }
  })()

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h3 className="text-slate-900 text-lg font-bold">{ALIGNMENT_MODEL.label}</h3>
          {stateBadge}
        </div>
        <p className="text-slate-500 text-sm">
          wav2vec2-CTC（中文）· {ALIGNMENT_MODEL.sizeMB} MB · 為檔案轉錄提供精準時間戳對齊
        </p>
      </div>

      {state === 'downloading' && (
        <div>
          <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full bg-primary transition-all" style={{ width: `${progress}%` }} />
          </div>
          <p className="text-xs text-slate-500 mt-1">
            {Math.round(progress)}% · {formatBytes(status.bytesDownloaded)} / {formatBytes(status.totalBytes)}
          </p>
        </div>
      )}

      {state === 'error' && status.error && (
        <p className="text-xs text-red-500">{status.error}</p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {(state === 'not-downloaded' || state === 'error') && (
          <button
            onClick={handleDownload}
            className="px-4 py-2 bg-primary text-white font-bold rounded-lg hover:brightness-110 transition-all text-sm cursor-pointer"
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
        {state === 'ready' && (
          <button
            onClick={handleDelete}
            className="px-4 py-2 bg-red-50 text-red-600 font-bold rounded-lg hover:bg-red-100 transition-colors text-sm border border-red-200 cursor-pointer"
          >
            刪除模型
          </button>
        )}
      </div>
    </div>
  )
}

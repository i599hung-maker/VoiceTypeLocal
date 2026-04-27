import { useEffect, useRef, useState } from 'react'
import { useLiveTranscribe } from '../hooks/useIPC'
import type { LiveTranscribeLanguage } from '../../shared/types'

const LANGUAGE_OPTIONS: { value: LiveTranscribeLanguage; label: string }[] = [
  { value: 'auto', label: '自動偵測' },
  { value: 'zh', label: '中文' },
  { value: 'en', label: '英文' }
]

export default function LiveTranscribe() {
  const {
    status,
    segments,
    durationSec,
    audioLevel,
    error,
    finalResult,
    start,
    stop,
    cancel
  } = useLiveTranscribe()

  const [startError, setStartError] = useState<string | null>(null)
  const [language, setLanguage] = useState<LiveTranscribeLanguage>('auto')
  const [useLLM, setUseLLM] = useState<boolean>(true)
  const transcriptRef = useRef<HTMLDivElement | null>(null)
  const userScrolledRef = useRef(false)

  const isPreparing = status === 'preparing'
  const isRecording = status === 'recording'
  const isFinalizing = status === 'finalizing'
  const isIdle = status === 'idle'

  // English mode: Gemma is Chinese-only, so the toggle is forced off and
  // disabled. Reflect that in the effective value sent to the backend.
  const llmEffective = useLLM && language !== 'en'

  // Wall-clock timer (recording only). The main process sends durationSec
  // when transcript updates arrive; for the in-between we tick locally.
  const [elapsedSec, setElapsedSec] = useState(0)
  useEffect(() => {
    if (!isRecording) {
      setElapsedSec(durationSec)
      return
    }
    const startedAt = Date.now() - durationSec * 1000
    const id = window.setInterval(() => {
      setElapsedSec((Date.now() - startedAt) / 1000)
    }, 250)
    return () => window.clearInterval(id)
  }, [isRecording, durationSec])

  // Auto-scroll to bottom unless the user has scrolled up.
  useEffect(() => {
    const el = transcriptRef.current
    if (!el || userScrolledRef.current) return
    el.scrollTop = el.scrollHeight
  }, [segments])

  const handleScroll = () => {
    const el = transcriptRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 24
    userScrolledRef.current = !atBottom
  }

  const handleStart = async () => {
    setStartError(null)
    const result = await start({ language })
    if (result?.error) {
      setStartError(result.error)
    }
  }

  const handleStop = async () => {
    await stop(llmEffective)
  }

  const handleCancel = async () => {
    await cancel()
  }

  // ESC during an active session = cancel. Bound at the document level so it
  // works even when focus is in the language dropdown / scrollable transcript.
  useEffect(() => {
    if (!isRecording && !isPreparing) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        void cancel()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [isRecording, isPreparing, cancel])

  return (
    <div className="flex-1 flex flex-col p-8 max-w-5xl mx-auto w-full h-full">
      {/* Header */}
      <div className="flex items-center justify-between mb-4 flex-shrink-0">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">graphic_eq</span>
            即時逐字稿
          </h1>
          <p className="text-text-muted text-sm mt-1 font-medium">
            連續聆聽麥克風,每隔 5 秒輸出一段文字。適合會議、演講、課程。
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2">
            <span className="text-xs text-text-muted font-bold uppercase tracking-wider">語言</span>
            <select
              value={language}
              onChange={e => setLanguage(e.target.value as LiveTranscribeLanguage)}
              disabled={!isIdle}
              className="h-8 px-3 pr-7 rounded-lg border border-slate-200 bg-white text-sm font-bold text-slate-900 disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary/30"
              title={!isIdle ? '錄音中無法切換語言;請先停止' : '切換語言會在下次開始時重啟 whisper server'}
            >
              {LANGUAGE_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label
            className={`flex items-center gap-1.5 ${language === 'en' ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
            title={
              language === 'en'
                ? 'Gemma 修正僅支援中文;英文模式不可用'
                : language === 'auto'
                  ? '結束時若內容偵測為中文才實際套用 Gemma'
                  : '結束時用 Gemma 修正逐字稿'
            }
          >
            <input
              type="checkbox"
              checked={llmEffective}
              onChange={e => setUseLLM(e.target.checked)}
              disabled={language === 'en'}
              className="w-4 h-4 rounded border-slate-300 text-primary focus:ring-primary/30 cursor-pointer disabled:cursor-not-allowed"
            />
            <span className="text-xs text-text-muted font-bold uppercase tracking-wider">Gemma 修正</span>
          </label>
          <StatusBadge status={status} />
          <span className="font-mono text-xl font-bold text-slate-900 tabular-nums">
            {formatTime(elapsedSec)}
          </span>
        </div>
      </div>

      {/* Transcript area */}
      <div
        ref={transcriptRef}
        onScroll={handleScroll}
        className="flex-1 min-h-0 overflow-auto soft-card rounded-2xl bg-white p-6"
      >
        {segments.length === 0 ? (
          <div className="h-full flex items-center justify-center text-text-muted text-sm">
            {isPreparing && '啟動麥克風中…'}
            {isRecording && '聆聽中,請開始說話。文字會在每段窗口轉錄完成後出現。'}
            {isFinalizing && '處理最後一段並彙整中…'}
            {isIdle && !finalResult && '按下「開始」開始即時逐字稿。'}
          </div>
        ) : (
          <div className="leading-relaxed text-slate-800 space-y-2">
            {segments.map(seg => (
              <span
                key={seg.id}
                className="inline mr-1"
                title={`${formatTime(seg.startSec)} → ${formatTime(seg.endSec)}`}
              >
                {seg.text}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Final result summary (after stop) */}
      {finalResult && isIdle && (
        <div className="mt-4 soft-card rounded-2xl p-5 bg-zinc-50/50 border border-zinc-100 flex-shrink-0">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <span className="material-symbols-outlined text-primary text-lg">auto_awesome</span>
              已完成 · {finalResult.recordId ? '已存入歷史紀錄' : '未儲存'}
              {finalResult.llmRequested && !finalResult.llmApplied && (
                <span className="ml-2 text-[11px] font-normal text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                  LLM 未套用 · 內容偵測為非中文
                </span>
              )}
              {finalResult.llmApplied && (
                <span className="ml-2 text-[11px] font-normal text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                  Gemma 已修正
                </span>
              )}
            </h3>
            <button
              onClick={() => navigator.clipboard.writeText(finalResult.correctedText)}
              className="h-9 px-4 bg-zinc-900 hover:bg-zinc-800 text-white rounded-lg text-sm font-bold flex items-center gap-1.5 transition-all"
            >
              <span className="material-symbols-outlined text-base">content_copy</span>
              複製
            </button>
          </div>
          <p className="text-slate-800 leading-relaxed text-sm">
            {finalResult.correctedText}
          </p>
        </div>
      )}

      {/* Error banners */}
      {(startError || error) && (
        <div className="mt-4 px-4 py-2 bg-zinc-100 border border-zinc-300 rounded-lg flex-shrink-0">
          <p className="text-sm text-zinc-700">{startError ?? error}</p>
        </div>
      )}

      {/* Bottom control bar */}
      <div className="mt-4 flex items-center gap-4 flex-shrink-0">
        {/* Audio level meter */}
        <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
          <div
            className={`h-full transition-[width] duration-100 ${isRecording ? 'bg-primary' : 'bg-slate-300'}`}
            style={{ width: `${Math.min(100, audioLevel * 100)}%` }}
          />
        </div>

        {/* Action buttons */}
        {isIdle && (
          <button
            onClick={handleStart}
            className="h-12 px-8 bg-primary hover:bg-zinc-800 text-white rounded-xl font-bold flex items-center gap-2 transition-all shadow-lg shadow-primary/30"
          >
            <span className="material-symbols-outlined">mic</span>
            開始
          </button>
        )}

        {(isPreparing || isFinalizing) && (
          <button
            disabled
            className="h-12 px-8 bg-zinc-500 text-white rounded-xl font-bold flex items-center gap-2 cursor-not-allowed"
          >
            <span className="material-symbols-outlined animate-spin">progress_activity</span>
            {isPreparing ? '啟動中…' : '處理中…'}
          </button>
        )}

        {isRecording && (
          <>
            <button
              onClick={handleCancel}
              title="放棄此次錄音(快捷鍵 ESC)"
              className="h-12 px-5 bg-white hover:bg-slate-50 text-slate-700 rounded-xl font-bold flex items-center gap-2 transition-all border border-slate-200"
            >
              <span className="material-symbols-outlined">close</span>
              取消
            </button>
            <button
              onClick={handleStop}
              className="h-12 px-8 bg-zinc-800 hover:bg-zinc-700 text-white rounded-xl font-bold flex items-center gap-2 transition-all recording-pulse shadow-lg shadow-zinc-800/30"
            >
              <span className="material-symbols-outlined">stop</span>
              結束
            </button>
          </>
        )}
      </div>
    </div>
  )
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; className: string }> = {
    idle: { label: '待機', className: 'bg-slate-100 text-slate-700 border-slate-200' },
    preparing: { label: '啟動中', className: 'bg-amber-50 text-amber-700 border-amber-200' },
    recording: { label: '錄音中', className: 'bg-zinc-900 text-white border-zinc-900' },
    finalizing: { label: '處理中', className: 'bg-amber-50 text-amber-700 border-amber-200' },
    error: { label: '錯誤', className: 'bg-rose-50 text-rose-700 border-rose-200' }
  }
  const cfg = map[status] ?? map.idle
  return (
    <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wider border ${cfg.className}`}>
      {cfg.label}
    </span>
  )
}

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) {
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

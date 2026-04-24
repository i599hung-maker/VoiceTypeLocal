import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  FileTranscribeOptions,
  FileTranscribeOutputFormat,
  FileTranscribeProgress,
  FileTranscriptionRecord
} from '../../shared/types'
import { useFileTranscribeProgress, useFileTranscriptions } from '../hooks/useIPC'
import { useToast } from './Toast'

type SelectedFile = { path: string; fileName: string; sizeBytes: number }
type ViewMode = 'segment' | 'timestamped' | 'paragraph'

export default function FileTranscribe() {
  const { toast } = useToast()
  const { records, reload, remove } = useFileTranscriptions()
  const { progress, reset: resetProgress } = useFileTranscribeProgress()

  const [selected, setSelected] = useState<SelectedFile | null>(null)
  const [outputFormat, setOutputFormat] = useState<FileTranscribeOutputFormat>('timestamped')
  const [useLLMCorrection, setUseLLMCorrection] = useState(false)
  const [keepAudio, setKeepAudio] = useState(false)
  const [currentJobId, setCurrentJobId] = useState<string | null>(null)
  const [resumedProgress, setResumedProgress] = useState<FileTranscribeProgress | null>(null)
  const [viewing, setViewing] = useState<FileTranscriptionRecord | null>(null)
  const [viewMode, setViewMode] = useState<ViewMode>('timestamped')
  const [llmJobId, setLlmJobId] = useState<string | null>(null)

  // On mount: ask main if there's an active job. If so, restore UI to
  // processing state so switching sidebars doesn't lose the view.
  useEffect(() => {
    let cancelled = false
    void window.api.getActiveFileTranscribeJob().then(active => {
      if (cancelled || !active) return
      setCurrentJobId(active.jobId)
      setSelected({
        path: '',
        fileName: active.fileName,
        sizeBytes: 0
      })
      setResumedProgress(active.lastProgress)
    })
    return () => { cancelled = true }
  }, [])

  // When a job completes, auto-open its result.
  useEffect(() => {
    if (!progress) return
    const isLLMJob = llmJobId !== null && progress.jobId === llmJobId

    if (progress.stage === 'done' && progress.record) {
      if (isLLMJob) {
        setViewing(progress.record)
        setLlmJobId(null)
        toast('LLM 修正完成', 'success')
      } else {
        setViewing(progress.record)
        setViewMode(normalizeViewMode(progress.record.outputFormat))
        setCurrentJobId(null)
        setSelected(null)
      }
      void reload()
    } else if (progress.stage === 'error') {
      toast(progress.error ?? '處理失敗', 'error')
      if (isLLMJob) setLlmJobId(null)
      else setCurrentJobId(null)
    } else if (progress.stage === 'cancelled') {
      if (isLLMJob) setLlmJobId(null)
      else setCurrentJobId(null)
    }
  }, [progress, reload, toast, llmJobId])

  const pickFile = useCallback(async () => {
    const result = await window.api.pickFileToTranscribe()
    if (result) setSelected(result)
  }, [])

  const onDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault()
    const file = e.dataTransfer.files[0]
    if (!file) return
    // Electron exposes `path` on DataTransfer File instances.
    const path = (file as unknown as { path?: string }).path
    if (!path) {
      toast('無法取得檔案路徑，請用「選擇檔案」按鈕。', 'error')
      return
    }
    setSelected({ path, fileName: file.name, sizeBytes: file.size })
  }, [toast])

  const start = useCallback(async () => {
    if (!selected) return
    resetProgress()
    try {
      const options: FileTranscribeOptions = {
        outputFormat,
        useLLMCorrection,
        keepAudio
      }
      const { jobId } = await window.api.startFileTranscription(selected.path, options)
      setCurrentJobId(jobId)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [selected, outputFormat, useLLMCorrection, keepAudio, resetProgress, toast])

  const cancel = useCallback(async () => {
    if (!currentJobId) return
    await window.api.cancelFileTranscription(currentJobId)
  }, [currentJobId])

  const openRecord = (record: FileTranscriptionRecord): void => {
    setViewing(record)
    setViewMode(normalizeViewMode(record.outputFormat))
  }

  const applyLLM = async (): Promise<void> => {
    if (!viewing) return
    try {
      const { jobId } = await window.api.applyLLMCorrection(viewing.id)
      setLlmJobId(jobId)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  // --- Views ---

  if (viewing) {
    return (
      <ResultView
        record={viewing}
        viewMode={viewMode}
        onViewMode={setViewMode}
        onBack={() => setViewing(null)}
        onApplyLLM={applyLLM}
        llmApplying={llmJobId !== null}
        llmProgress={llmJobId !== null ? progress : null}
      />
    )
  }

  const isProcessing = currentJobId !== null && progress?.stage !== 'done'
  const displayedProgress = progress ?? resumedProgress

  return (
    <div className="flex-1 max-w-5xl mx-auto w-full px-8 py-10">
      <header className="mb-8">
        <h2 className="text-3xl font-extrabold text-slate-900 tracking-tight mb-2">檔案轉錄</h2>
        <p className="text-slate-500 font-medium">上傳音訊或影片檔案，轉成帶時間戳記的逐字稿。</p>
      </header>

      {isProcessing ? (
        <ProcessingPanel progress={displayedProgress} fileName={selected?.fileName} onCancel={cancel} />
      ) : (
        <IdlePanel
          selected={selected}
          outputFormat={outputFormat}
          onOutputFormat={setOutputFormat}
          useLLMCorrection={useLLMCorrection}
          onUseLLMCorrection={setUseLLMCorrection}
          keepAudio={keepAudio}
          onKeepAudio={setKeepAudio}
          onPick={pickFile}
          onClear={() => setSelected(null)}
          onDrop={onDrop}
          onStart={start}
        />
      )}

      <section className="mt-12">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-slate-900">過往轉錄</h3>
          <span className="text-xs text-slate-500">共 {records.length} 筆</span>
        </div>
        {records.length === 0 ? (
          <p className="text-sm text-slate-400 py-6 text-center">尚未有紀錄</p>
        ) : (
          <ul className="space-y-2">
            {records.map(r => (
              <li
                key={r.id}
                className="group flex items-center justify-between gap-4 bg-white border border-slate-200 rounded-xl px-4 py-3 hover:border-slate-300 transition-colors cursor-pointer"
                onClick={() => openRecord(r)}
              >
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-slate-800 truncate">{r.sourceFileName}</p>
                  <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500 mt-0.5">
                    <span className="inline-flex items-center gap-0.5">
                      <span className="material-symbols-outlined text-xs">timer</span>
                      {formatClock(r.durationSeconds * 1000)}
                    </span>
                    <span>·</span>
                    {/* Stop propagation so hovering/clicking the badge doesn't trigger row open */}
                    <span onClick={e => e.stopPropagation()}>
                      <TimingBadge timing={r.timing} />
                    </span>
                    {r.llmCorrected && (
                      <>
                        <span>·</span>
                        <span className="text-violet-500 font-semibold">LLM</span>
                      </>
                    )}
                    <span>·</span>
                    <span>{new Date(r.createdAt).toLocaleString('zh-TW')}</span>
                  </div>
                </div>
                <button
                  className="opacity-0 group-hover:opacity-100 p-2 text-slate-400 hover:text-red-500 transition-all cursor-pointer"
                  onClick={e => { e.stopPropagation(); void remove(r.id) }}
                  title="刪除"
                >
                  <span className="material-symbols-outlined text-lg">delete</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

function IdlePanel(props: {
  selected: SelectedFile | null
  outputFormat: FileTranscribeOutputFormat
  onOutputFormat: (v: FileTranscribeOutputFormat) => void
  useLLMCorrection: boolean
  onUseLLMCorrection: (v: boolean) => void
  keepAudio: boolean
  onKeepAudio: (v: boolean) => void
  onPick: () => void
  onClear: () => void
  onDrop: (e: React.DragEvent) => void
  onStart: () => void
}) {
  const { selected } = props

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-8 shadow-sm">
      {/* Drop zone */}
      <div
        onDragOver={e => e.preventDefault()}
        onDrop={props.onDrop}
        className="border-2 border-dashed border-slate-200 rounded-xl p-10 text-center hover:border-primary/40 hover:bg-primary/[0.02] transition-colors cursor-pointer"
        onClick={props.onPick}
      >
        {selected ? (
          <div>
            <span className="material-symbols-outlined text-4xl text-primary block mb-2">audio_file</span>
            <p className="font-semibold text-slate-800">{selected.fileName}</p>
            <p className="text-xs text-slate-500 mt-1">{formatBytes(selected.sizeBytes)}</p>
            <button
              className="mt-3 text-xs text-slate-500 hover:text-slate-700 underline cursor-pointer"
              onClick={e => { e.stopPropagation(); props.onClear() }}
            >
              換一個檔案
            </button>
          </div>
        ) : (
          <div>
            <span className="material-symbols-outlined text-5xl text-slate-300 block mb-2">upload_file</span>
            <p className="font-semibold text-slate-700">拖曳檔案到此，或點擊選擇</p>
            <p className="text-xs text-slate-500 mt-1">
              支援 mp3、m4a、wav、flac、mp4、mov、mkv 等格式
            </p>
          </div>
        )}
      </div>

      {/* Options */}
      <div className="mt-6 space-y-5">
        <div>
          <label className="text-xs font-bold uppercase tracking-widest text-slate-500 mb-2 block">
            輸出格式
          </label>
          <div className="grid grid-cols-3 gap-2">
            <FormatOption
              active={props.outputFormat === 'segment'}
              label="逐句時間"
              desc="每句一行"
              onClick={() => props.onOutputFormat('segment')}
            />
            <FormatOption
              active={props.outputFormat === 'timestamped'}
              label="段落時間"
              desc="附段落時間"
              onClick={() => props.onOutputFormat('timestamped')}
            />
            <FormatOption
              active={props.outputFormat === 'paragraph'}
              label="純段落"
              desc="連續文字"
              onClick={() => props.onOutputFormat('paragraph')}
            />
          </div>
        </div>

        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={props.useLLMCorrection}
            onChange={e => props.onUseLLMCorrection(e.target.checked)}
            className="w-4 h-4"
          />
          <span className="text-sm font-medium text-slate-700">
            使用本地 LLM 修正文字
            <span className="text-xs text-slate-500 ml-2">(會更慢；長檔建議關閉)</span>
          </span>
        </label>

        <label className="flex items-center gap-3 cursor-pointer">
          <input
            type="checkbox"
            checked={props.keepAudio}
            onChange={e => props.onKeepAudio(e.target.checked)}
            className="w-4 h-4"
          />
          <span className="text-sm font-medium text-slate-700">
            保留擷取後的音訊檔
            <span className="text-xs text-slate-500 ml-2">(約每小時 100MB)</span>
          </span>
        </label>
      </div>

      <button
        disabled={!selected}
        onClick={props.onStart}
        className="mt-8 w-full py-3 bg-zinc-900 hover:bg-zinc-800 disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold rounded-xl transition-all active:scale-[0.99] cursor-pointer disabled:cursor-not-allowed"
      >
        開始轉錄
      </button>
    </div>
  )
}

function ToggleButton(props: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={props.onClick}
      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
        props.active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
      }`}
    >
      {props.children}
    </button>
  )
}

function normalizeViewMode(format: FileTranscriptionRecord['outputFormat']): ViewMode {
  if (format === 'segment') return 'segment'
  if (format === 'paragraph') return 'paragraph'
  return 'timestamped'
}

function FormatOption(props: { active: boolean; label: string; desc: string; onClick: () => void }) {
  return (
    <button
      onClick={props.onClick}
      className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
        props.active
          ? 'border-primary bg-primary/5 text-slate-900'
          : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300'
      }`}
    >
      <div className="font-bold text-sm">{props.label}</div>
      <div className="text-xs text-slate-500 mt-0.5">{props.desc}</div>
    </button>
  )
}

function ProcessingPanel(props: {
  progress: FileTranscribeProgress | null
  fileName?: string
  onCancel: () => void
}) {
  const { progress } = props
  const percent = Math.max(1, Math.min(99, Math.round((progress?.progress ?? 0) * 100)))
  const stageLabel = translateStage(progress?.stage)
  const audioDone = progress?.processedAudioMs
  const audioTotal = progress?.totalAudioMs

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-8 shadow-sm">
      <p className="text-xs font-bold uppercase tracking-widest text-slate-500 mb-1">{stageLabel}</p>
      <h3 className="text-lg font-semibold text-slate-900 truncate mb-6">{props.fileName ?? '處理中'}</h3>

      <div className="h-2.5 bg-slate-100 rounded-full overflow-hidden">
        <div
          className="h-full bg-primary transition-all duration-200"
          style={{ width: `${percent}%` }}
        />
      </div>
      <div className="mt-3 flex items-center justify-between text-xs text-slate-500">
        <span>{percent}%</span>
        {audioDone !== undefined && audioTotal !== undefined && audioTotal > 0 && (
          <span>
            {formatClock(audioDone)} / {formatClock(audioTotal)}
          </span>
        )}
      </div>

      {progress?.message && (
        <p className="mt-3 text-sm text-slate-600">{progress.message}</p>
      )}

      {progress?.etaMs !== undefined && progress.etaMs > 0 && (
        <p className="mt-1 text-xs text-slate-400">預計剩餘 {formatEta(progress.etaMs)}</p>
      )}

      <button
        onClick={props.onCancel}
        className="mt-6 px-4 py-2 text-sm font-semibold text-slate-600 hover:text-red-600 border border-slate-200 hover:border-red-200 rounded-lg transition-colors cursor-pointer"
      >
        取消
      </button>
    </div>
  )
}

function ResultView(props: {
  record: FileTranscriptionRecord
  viewMode: ViewMode
  onViewMode: (m: ViewMode) => void
  onBack: () => void
  onApplyLLM: () => void
  llmApplying: boolean
  llmProgress: FileTranscribeProgress | null
}) {
  const { record } = props
  const { toast } = useToast()

  // Both views are always available since we always capture segments + paragraphs.
  // The initial outputFormat selection just determines the default mode.
  const effectiveMode = props.viewMode

  const exportAs = async (format: 'txt' | 'srt' | 'md') => {
    const result = await window.api.exportFileTranscription(record, format)
    if (result) toast(`已匯出：${result.path}`, 'success')
  }

  const copyAll = async () => {
    const text = effectiveMode === 'segment'
      ? record.segments.map(s => s.text).join('\n')
      : record.paragraphs.map(p => p.text).join('\n\n')
    await navigator.clipboard.writeText(text)
    toast('已複製全文', 'success')
  }

  const items = useMemo(() => {
    if (effectiveMode === 'segment') {
      return record.segments.map((s, i) => ({ key: i, startMs: s.startMs, text: s.text }))
    }
    return record.paragraphs.map((p, i) => ({ key: i, startMs: p.startMs, text: p.text }))
  }, [record.segments, record.paragraphs, effectiveMode])

  return (
    <div className="flex-1 max-w-5xl mx-auto w-full px-8 py-10">
      <button
        onClick={props.onBack}
        className="flex items-center gap-1 text-sm text-slate-500 hover:text-slate-900 mb-4 cursor-pointer"
      >
        <span className="material-symbols-outlined text-lg">arrow_back</span>
        返回
      </button>

      <header className="mb-6">
        <h2 className="text-2xl font-extrabold text-slate-900 tracking-tight mb-2 break-all">
          {record.sourceFileName}
        </h2>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1 font-bold text-zinc-700 bg-zinc-100 border border-zinc-200 px-2.5 py-1 rounded-full">
            <span className="material-symbols-outlined text-sm">timer</span>
            {formatClock(record.durationSeconds * 1000)}
          </span>

          <TimingBadge timing={record.timing} />

          {record.llmCorrected && record.llmModel && (
            <span className="text-[10px] font-bold text-violet-500 bg-violet-50 px-2 py-0.5 rounded-full tracking-wide">
              {record.llmModel}
            </span>
          )}
          {record.whisperModel && (
            <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full uppercase tracking-wide">
              {record.whisperModel}
            </span>
          )}

          <span className="text-slate-400">·</span>
          <span className="font-mono text-slate-500">
            {new Date(record.createdAt).toLocaleString('zh-TW')}
          </span>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2 mb-5">
        <div className="inline-flex bg-slate-100 rounded-lg p-0.5 mr-2">
          <ToggleButton active={effectiveMode === 'segment'} onClick={() => props.onViewMode('segment')}>
            逐句
          </ToggleButton>
          <ToggleButton active={effectiveMode === 'timestamped'} onClick={() => props.onViewMode('timestamped')}>
            段落
          </ToggleButton>
          <ToggleButton active={effectiveMode === 'paragraph'} onClick={() => props.onViewMode('paragraph')}>
            純文字
          </ToggleButton>
        </div>
        <button onClick={copyAll} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer">
          <span className="material-symbols-outlined text-base">content_copy</span>
          複製全文
        </button>
        <button onClick={() => void exportAs('txt')} className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer">.txt</button>
        <button onClick={() => void exportAs('srt')} className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer">.srt</button>
        <button onClick={() => void exportAs('md')} className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:border-slate-300 hover:bg-slate-50 transition-colors cursor-pointer">.md</button>

        <div className="flex-1" />

        {!record.llmCorrected && !props.llmApplying && (
          <button
            onClick={props.onApplyLLM}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-violet-700 bg-violet-50 border border-violet-200 rounded-lg hover:bg-violet-100 transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-base">magic_button</span>
            用 LLM 修正
          </button>
        )}
      </div>

      {props.llmApplying && props.llmProgress && (
        <div className="mb-5 p-4 bg-violet-50 border border-violet-100 rounded-xl">
          <p className="text-xs font-bold text-violet-700 mb-2">
            {props.llmProgress.message ?? 'LLM 修正中...'}
          </p>
          <div className="h-1.5 bg-violet-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-violet-500 transition-all duration-200"
              style={{ width: `${Math.max(2, Math.round((props.llmProgress.progress ?? 0) * 100))}%` }}
            />
          </div>
        </div>
      )}

      <article className="space-y-5 bg-white border border-slate-200 rounded-2xl p-6">
        {effectiveMode === 'segment' ? (
          // Dense per-line layout matching SRT/video-editor subtitle style
          <div className="font-mono text-[14px] leading-7">
            {items.map(item => (
              <div key={item.key} className="flex gap-3">
                <span className="text-slate-400 shrink-0 select-none">[{formatClock(item.startMs)}]</span>
                <span className="text-slate-800">{item.text}</span>
              </div>
            ))}
          </div>
        ) : (
          items.map(item => (
            <div key={item.key}>
              {effectiveMode === 'timestamped' && (
                <div className="text-xs font-mono font-bold text-slate-400 mb-1">
                  [{formatClock(item.startMs)}]
                </div>
              )}
              <p className="text-[15px] leading-relaxed text-slate-800 whitespace-pre-wrap">
                {item.text}
              </p>
            </div>
          ))
        )}
      </article>
    </div>
  )
}

function TimingBadge({ timing }: { timing: FileTranscriptionRecord['timing'] }) {
  return (
    <div className="relative group/timing">
      <div className="inline-flex items-center gap-1 font-bold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full cursor-default">
        <span className="material-symbols-outlined text-sm">speed</span>
        {formatMs(timing.totalMs)}
      </div>
      <div className="absolute left-0 top-full mt-2 z-50 hidden group-hover/timing:block">
        <div className="bg-slate-800 text-white text-xs rounded-lg px-4 py-3 shadow-lg whitespace-nowrap space-y-1.5 min-w-[180px]">
          <TimingRow label="抽取音軌" value={formatMs(timing.decodeMs)} />
          <TimingRow label="語音辨識" value={formatMs(timing.asrMs)} />
          {timing.llmMs !== null && (
            <TimingRow label="LLM 修正" value={formatMs(timing.llmMs)} />
          )}
          <div className="border-t border-slate-600 pt-1.5">
            <TimingRow label="總處理時間" value={formatMs(timing.totalMs)} />
          </div>
          <div className="absolute left-4 -top-1 w-2 h-2 bg-slate-800 rotate-45" />
        </div>
      </div>
    </div>
  )
}

function TimingRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-6">
      <span className="text-slate-300">{label}</span>
      <span className="font-mono font-bold">{value}</span>
    </div>
  )
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${ms} ms`
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return `${(ms / 1000).toFixed(1)} 秒`
  const m = Math.floor(totalSec / 60)
  const s = totalSec % 60
  if (m < 60) return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分`
  const h = Math.floor(m / 60)
  const mm = m % 60
  return mm > 0 ? `${h} 小時 ${mm} 分` : `${h} 小時`
}

function translateStage(stage: FileTranscribeProgress['stage'] | undefined): string {
  switch (stage) {
    case 'preparing': return '準備中'
    case 'decoding': return '抽取音軌'
    case 'transcribing': return '語音辨識'
    case 'correcting': return 'LLM 修正'
    case 'finalizing': return '儲存中'
    case 'done': return '完成'
    case 'error': return '錯誤'
    case 'cancelled': return '已取消'
    default: return '處理中'
  }
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

function formatEta(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  if (m >= 1) return `${m} 分 ${s} 秒`
  return `${s} 秒`
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

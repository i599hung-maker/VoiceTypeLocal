import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  EnhanceStrength,
  FileTranscribeOptions,
  FileTranscribeProgress,
  FileTranscriptionRecord,
  QueuedFileItem
} from '../../shared/types'
import { useFileTranscribeProgress, useFileTranscribeQueue, useFileTranscriptions } from '../hooks/useIPC'
import { useToast } from './Toast'
import { renderTranscriptText, formatClock } from '../../shared/transcript-render'

type SelectedFile = { path: string; fileName: string; sizeBytes: number }
type ViewMode = 'segment' | 'timestamped' | 'paragraph'

export default function FileTranscribe() {
  const { toast } = useToast()
  const { records, reload, remove } = useFileTranscriptions()
  const { progress, reset: resetProgress } = useFileTranscribeProgress()
  const { queueStatus, removeItem: removeQueueItem, clearQueue } = useFileTranscribeQueue()

  const [selectedFiles, setSelectedFiles] = useState<SelectedFile[]>([])
  const [enhanceDenoise, setEnhanceDenoise] = useState(true)
  const [enhanceStrength, setEnhanceStrength] = useState<EnhanceStrength>('subtle')
  const [enhanceLoudnorm, setEnhanceLoudnorm] = useState(true)
  const [useLLMCorrection, setUseLLMCorrection] = useState(false)
  const [currentJobId, setCurrentJobId] = useState<string | null>(null)
  const [resumedProgress, setResumedProgress] = useState<FileTranscribeProgress | null>(null)
  const [viewing, setViewing] = useState<FileTranscriptionRecord | null>(null)
  const [viewMode, setViewMode] = useState<ViewMode>('timestamped')
  const [llmJobId, setLlmJobId] = useState<string | null>(null)
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [audioState, setAudioState] = useState<{ currentMs: number; durationMs: number; paused: boolean }>({
    currentMs: 0,
    durationMs: 0,
    paused: true
  })
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const audioUrlRef = useRef<string | null>(null)

  const stopAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current = null
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current)
      audioUrlRef.current = null
    }
    setPlayingId(null)
    setAudioState({ currentMs: 0, durationMs: 0, paused: true })
  }, [])

  const playAudio = useCallback(async (record: FileTranscriptionRecord, startMs?: number) => {
    // Same record, no explicit seek → toggle stop
    if (playingId === record.id && startMs === undefined) {
      stopAudio()
      return
    }
    // Same record, with seek → just seek (and resume if paused)
    if (playingId === record.id && audioRef.current) {
      audioRef.current.currentTime = Math.max(0, (startMs ?? 0) / 1000)
      if (audioRef.current.paused) void audioRef.current.play()
      return
    }
    // New playback
    stopAudio()
    if (!record.audioFileName) return
    const buffer = await window.api.getFileTranscriptionAudio(record.audioFileName)
    const blob = new Blob([buffer], { type: 'audio/wav' })
    const url = URL.createObjectURL(blob)
    audioUrlRef.current = url
    const audio = new Audio(url)
    audio.addEventListener('loadedmetadata', () => {
      setAudioState(s => ({ ...s, durationMs: audio.duration * 1000 }))
      if (startMs && startMs > 0) audio.currentTime = startMs / 1000
    })
    audio.addEventListener('timeupdate', () => {
      setAudioState(s => ({ ...s, currentMs: audio.currentTime * 1000 }))
    })
    audio.addEventListener('play', () => setAudioState(s => ({ ...s, paused: false })))
    audio.addEventListener('pause', () => setAudioState(s => ({ ...s, paused: true })))
    audio.addEventListener('ended', () => setAudioState(s => ({ ...s, paused: true })))
    audioRef.current = audio
    setPlayingId(record.id)
    void audio.play()
  }, [playingId, stopAudio])

  const seekAudioMs = useCallback((ms: number) => {
    if (audioRef.current) {
      audioRef.current.currentTime = Math.max(0, ms / 1000)
    }
  }, [])

  const togglePlayPause = useCallback(() => {
    const a = audioRef.current
    if (!a) return
    if (a.paused) void a.play()
    else a.pause()
  }, [])

  // On mount: ask main if there's an active job. If so, restore UI to
  // processing state so switching sidebars doesn't lose the view.
  useEffect(() => {
    let cancelled = false
    void window.api.getActiveFileTranscribeJob().then(active => {
      if (cancelled || !active) return
      setCurrentJobId(active.jobId)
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
        // Only auto-open if queue has no more pending items
        const hasPending = queueStatus.items.some(q => q.status === 'pending')
        if (!hasPending) {
          setViewing(progress.record)
          setViewMode(normalizeViewMode(progress.record.outputFormat))
        }
        setCurrentJobId(null)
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
  }, [progress, reload, toast, llmJobId, queueStatus.items])

  const pickFile = useCallback(async () => {
    const results = await window.api.pickMultipleFiles()
    if (results.length > 0) {
      setSelectedFiles(prev => {
        const existingPaths = new Set(prev.map(f => f.path))
        const newFiles = results.filter(f => !existingPaths.has(f.path))
        return [...prev, ...newFiles]
      })
    }
  }, [])

  const onDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault()
    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return
    const newFiles: SelectedFile[] = []
    for (const file of files) {
      const path = (file as unknown as { path?: string }).path
      if (!path) {
        toast('無法取得檔案路徑，請用「選擇檔案」按鈕。', 'error')
        return
      }
      newFiles.push({ path, fileName: file.name, sizeBytes: file.size })
    }
    setSelectedFiles(prev => {
      const existingPaths = new Set(prev.map(f => f.path))
      const deduped = newFiles.filter(f => !existingPaths.has(f.path))
      return [...prev, ...deduped]
    })
  }, [toast])

  const start = useCallback(async () => {
    if (selectedFiles.length === 0) return

    // Pre-flight: alignment model is required for file transcription.
    // No silent fallback — user must download from Settings → 模型管理 → 檔案轉錄模型.
    const alignmentStatus = await window.api.getAlignmentModelStatus()
    if (alignmentStatus.state !== 'ready') {
      toast('請先到「設定 → 模型管理 → 檔案轉錄模型」下載精準時間戳模型', 'error')
      return
    }

    resetProgress()
    try {
      const options: FileTranscribeOptions = {
        outputFormat: 'timestamped',
        useLLMCorrection,
        enhance: {
          denoise: enhanceDenoise,
          denoiseStrength: enhanceStrength,
          loudnorm: enhanceLoudnorm
        }
      }
      await window.api.enqueueMultiFileTranscription(selectedFiles, options)
      setSelectedFiles([])
      toast(`已加入 ${selectedFiles.length} 個檔案到佇列`, 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [selectedFiles, useLLMCorrection, enhanceDenoise, enhanceStrength, enhanceLoudnorm, resetProgress, toast])

  const cancel = useCallback(async () => {
    await clearQueue()
  }, [clearQueue])

  const removeSelectedFile = useCallback((idx: number) => {
    setSelectedFiles(prev => prev.filter((_, i) => i !== idx))
  }, [])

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
        onPlayAudio={playAudio}
        playingId={playingId}
        audioState={audioState}
        onSeek={seekAudioMs}
        onTogglePlayPause={togglePlayPause}
      />
    )
  }

  const hasQueueItems = queueStatus.items.length > 0
  const activeQueueItem = queueStatus.items.find(q => q.status === 'active')
  const isProcessing = activeQueueItem !== undefined || (currentJobId !== null && progress?.stage !== 'done')
  const displayedProgress = progress ?? resumedProgress

  return (
    <div className="flex-1 max-w-5xl mx-auto w-full px-8 py-10">
      <header className="mb-8">
        <h2 className="text-3xl font-extrabold text-slate-900 tracking-tight mb-2">檔案轉錄</h2>
        <p className="text-slate-500 font-medium">上傳音訊或影片檔案，轉成帶時間戳記的逐字稿。支援多檔批次轉錄。</p>
      </header>

      <IdlePanel
        selectedFiles={selectedFiles}
        enhanceDenoise={enhanceDenoise}
        onEnhanceDenoise={setEnhanceDenoise}
        enhanceStrength={enhanceStrength}
        onEnhanceStrength={setEnhanceStrength}
        enhanceLoudnorm={enhanceLoudnorm}
        onEnhanceLoudnorm={setEnhanceLoudnorm}
        useLLMCorrection={useLLMCorrection}
        onUseLLMCorrection={setUseLLMCorrection}
        onPick={pickFile}
        onClear={() => setSelectedFiles([])}
        onRemoveFile={removeSelectedFile}
        onDrop={onDrop}
        onStart={start}
      />

      {hasQueueItems && (
        <QueuePanel
          items={queueStatus.items}
          progress={displayedProgress}
          onRemove={removeQueueItem}
          onClear={clearQueue}
          onOpenRecord={openRecord}
          records={records}
        />
      )}

      <RecordList
        records={records}
        onOpen={openRecord}
        onPlay={playAudio}
        onRemove={remove}
        playingId={playingId}
      />
    </div>
  )
}

function RecordList(props: {
  records: FileTranscriptionRecord[]
  onOpen: (r: FileTranscriptionRecord) => void
  onPlay: (r: FileTranscriptionRecord) => void
  onRemove: (id: string) => void
  playingId: string | null
}) {
  const { records } = props
  const { toast } = useToast()
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [batchMode, setBatchMode] = useState<ViewMode>('timestamped')
  const [batchFormat, setBatchFormat] = useState<'txt' | 'srt' | 'md'>('txt')
  const [exporting, setExporting] = useState(false)

  const clearSelection = () => setSelectedIds(new Set())

  const toggleId = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allSelected = records.length > 0 && selectedIds.size === records.length
  const toggleAll = () => {
    setSelectedIds(allSelected ? new Set() : new Set(records.map(r => r.id)))
  }

  const runBatchExport = async () => {
    const selected = records.filter(r => selectedIds.has(r.id))
    if (selected.length === 0) return
    setExporting(true)
    try {
      const result = await window.api.exportFileTranscriptionsBatch(selected, batchFormat, batchMode)
      if (!result) return
      if (result.failed > 0) {
        toast(`已匯出 ${result.written} 個、${result.failed} 個失敗`, 'error')
      } else {
        toast(`已匯出 ${result.written} 個檔到 ${result.dir}`, 'success')
        clearSelection()
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setExporting(false)
    }
  }

  return (
    <section className="mt-12">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-bold text-slate-900">過往轉錄</h3>
        <div className="flex items-center gap-3 text-xs">
          <span className="text-slate-500">共 {records.length} 筆</span>
          {records.length > 0 && (
            <button onClick={toggleAll} className="font-semibold text-slate-600 hover:text-slate-900 cursor-pointer">
              {allSelected ? '全不選' : '全選'}
            </button>
          )}
          {selectedIds.size > 0 && <span className="text-slate-500">已選 {selectedIds.size} 筆</span>}
        </div>
      </div>

      {records.length > 0 && (
        <div className="sticky top-0 z-30 -mx-8 px-8 py-3 mb-4 bg-background-main border-b border-slate-200 flex flex-wrap items-center gap-2">
          <div className="inline-flex bg-slate-100 rounded-lg p-0.5">
            <ToggleButton active={batchMode === 'segment'} onClick={() => setBatchMode('segment')}>逐句</ToggleButton>
            <ToggleButton active={batchMode === 'timestamped'} onClick={() => setBatchMode('timestamped')}>段落</ToggleButton>
            <ToggleButton active={batchMode === 'paragraph'} onClick={() => setBatchMode('paragraph')}>純文字</ToggleButton>
          </div>
          <div className="inline-flex bg-slate-100 rounded-lg p-0.5">
            <ToggleButton active={batchFormat === 'txt'} onClick={() => setBatchFormat('txt')}>.txt</ToggleButton>
            <ToggleButton active={batchFormat === 'srt'} onClick={() => setBatchFormat('srt')}>.srt</ToggleButton>
            <ToggleButton active={batchFormat === 'md'} onClick={() => setBatchFormat('md')}>.md</ToggleButton>
          </div>
          <div className="flex-1" />
          <button
            onClick={() => void runBatchExport()}
            disabled={selectedIds.size === 0 || exporting}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-zinc-900 rounded-lg hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <span className="material-symbols-outlined text-base">download</span>
            批次匯出 ({selectedIds.size})
          </button>
        </div>
      )}

      {records.length === 0 ? (
        <p className="text-sm text-slate-400 py-6 text-center">尚未有紀錄</p>
      ) : (
        <ul className="space-y-2">
          {records.map(r => {
            const checked = selectedIds.has(r.id)
            return (
              <li
                key={r.id}
                className={`group flex items-stretch overflow-hidden bg-white border rounded-xl transition-colors ${
                  checked ? 'border-zinc-400 bg-zinc-50' : 'border-slate-200 hover:border-slate-300'
                }`}
              >
                {/* Left zone: checkbox toggles selection (independent click target) */}
                <div
                  onClick={() => toggleId(r.id)}
                  className="flex items-center px-4 cursor-pointer hover:bg-slate-50"
                  title={checked ? '取消選取' : '選取'}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleId(r.id)}
                    onClick={e => e.stopPropagation()}
                    className="w-4 h-4 accent-zinc-900 cursor-pointer shrink-0"
                  />
                </div>

                {/* Divider */}
                <div className="w-px self-stretch bg-slate-200" />

                {/* Right zone: whole content opens the detail view */}
                <div
                  onClick={() => props.onOpen(r)}
                  className="flex items-center gap-4 flex-1 min-w-0 px-4 py-3 cursor-pointer hover:bg-slate-50"
                  title="點擊開啟"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold text-slate-800 truncate">{r.sourceFileName}</p>
                    <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500 mt-0.5">
                      <span className="inline-flex items-center gap-0.5">
                        <span className="material-symbols-outlined text-xs">timer</span>
                        {formatClock(r.durationSeconds * 1000)}
                      </span>
                      <span>·</span>
                      <span onClick={e => e.stopPropagation()}>
                        <TimingBadge timing={r.timing} />
                      </span>
                      {r.enhance?.denoise && (
                        <>
                          <span>·</span>
                          <span className="font-semibold">降噪 {strengthLabel(r.enhance.denoiseStrength)}</span>
                        </>
                      )}
                      {r.enhance?.loudnorm && (
                        <>
                          <span>·</span>
                          <span className="font-semibold">響度平衡</span>
                        </>
                      )}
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
                  <div className="flex items-center gap-1">
                    {r.audioFileName && (
                      <button
                        onClick={e => { e.stopPropagation(); void props.onPlay(r) }}
                        className={`p-2 rounded-lg transition-all cursor-pointer ${
                          props.playingId === r.id
                            ? 'text-zinc-900 bg-zinc-100'
                            : 'text-slate-400 hover:text-zinc-900 hover:bg-zinc-50'
                        }`}
                        title={props.playingId === r.id ? '停止播放' : '播放音訊'}
                      >
                        <span className="material-symbols-outlined text-lg">
                          {props.playingId === r.id ? 'stop' : 'play_arrow'}
                        </span>
                      </button>
                    )}
                    <button
                      className="opacity-0 group-hover:opacity-100 p-2 text-slate-400 hover:text-red-500 transition-all cursor-pointer"
                      onClick={e => { e.stopPropagation(); void props.onRemove(r.id) }}
                      title="刪除"
                    >
                      <span className="material-symbols-outlined text-lg">delete</span>
                    </button>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function IdlePanel(props: {
  selectedFiles: SelectedFile[]
  enhanceDenoise: boolean
  onEnhanceDenoise: (v: boolean) => void
  enhanceStrength: EnhanceStrength
  onEnhanceStrength: (v: EnhanceStrength) => void
  enhanceLoudnorm: boolean
  onEnhanceLoudnorm: (v: boolean) => void
  useLLMCorrection: boolean
  onUseLLMCorrection: (v: boolean) => void
  onPick: () => void
  onClear: () => void
  onRemoveFile: (idx: number) => void
  onDrop: (e: React.DragEvent) => void
  onStart: () => void
}) {
  const { selectedFiles } = props
  const hasFiles = selectedFiles.length > 0

  return (
    <div className="bg-white border border-slate-200 rounded-2xl p-8 shadow-sm">
      {/* Drop zone */}
      <div
        onDragOver={e => e.preventDefault()}
        onDrop={props.onDrop}
        className="border-2 border-dashed border-slate-200 rounded-xl p-10 text-center hover:border-primary/40 hover:bg-primary/[0.02] transition-colors cursor-pointer"
        onClick={props.onPick}
      >
        <span className="material-symbols-outlined text-5xl text-slate-300 block mb-2">
          {hasFiles ? 'library_music' : 'upload_file'}
        </span>
        <p className="font-semibold text-slate-700">
          {hasFiles ? '點擊或拖曳以加入更多檔案' : '拖曳檔案到此，或點擊選擇'}
        </p>
        <p className="text-xs text-slate-500 mt-1">
          支援 mp3、m4a、wav、flac、mp4、mov、mkv 等格式　·　可多選
        </p>
      </div>

      {/* Selected files list */}
      {hasFiles && (
        <div className="mt-4">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-semibold text-slate-700">
              已選擇 {selectedFiles.length} 個檔案
            </span>
            <button
              className="text-xs text-slate-500 hover:text-slate-700 underline cursor-pointer"
              onClick={props.onClear}
            >
              全部清除
            </button>
          </div>
          <ul className="space-y-1.5 max-h-48 overflow-y-auto">
            {selectedFiles.map((f, i) => (
              <li
                key={`${f.path}-${i}`}
                className="flex items-center gap-3 bg-slate-50 border border-slate-100 rounded-lg px-3 py-2"
              >
                <span className="material-symbols-outlined text-lg text-primary shrink-0">audio_file</span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-slate-800 truncate">{f.fileName}</p>
                  <p className="text-xs text-slate-400">{formatBytes(f.sizeBytes)}</p>
                </div>
                <button
                  className="p-1 text-slate-400 hover:text-red-500 transition-colors cursor-pointer shrink-0"
                  onClick={() => props.onRemoveFile(i)}
                  title="移除"
                >
                  <span className="material-symbols-outlined text-base">close</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Options */}
      <div className="mt-6 space-y-5">
        <div className="space-y-2">
          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={props.enhanceDenoise}
              onChange={e => props.onEnhanceDenoise(e.target.checked)}
              className="w-4 h-4"
            />
            <span className="text-sm font-medium text-slate-700">
              降噪 (DeepFilterNet)
              <span className="text-xs text-slate-500 ml-2">關閉則跳過 DeepFilter</span>
            </span>
          </label>

          <div className={`flex items-center gap-3 pl-7 ${!props.enhanceDenoise ? 'opacity-40' : ''}`}>
            <span className="text-xs text-slate-500 shrink-0">強度</span>
            <div className="inline-flex bg-slate-100 rounded-lg p-0.5">
              {(['subtle', 'weak', 'medium', 'strong'] as const).map(s => (
                <ToggleButton
                  key={s}
                  active={props.enhanceStrength === s}
                  disabled={!props.enhanceDenoise}
                  onClick={() => props.onEnhanceStrength(s)}
                >
                  {s === 'subtle' ? '10' : s === 'weak' ? '25' : s === 'medium' ? '60' : '100'}
                </ToggleButton>
              ))}
            </div>
            <span className="text-xs text-slate-500">
              {props.enhanceStrength === 'subtle' && '幾乎保留全部原音，只削最強雜音'}
              {props.enhanceStrength === 'weak' && '保留環境感（戶外、現場）'}
              {props.enhanceStrength === 'medium' && '日常室內折衷'}
              {props.enhanceStrength === 'strong' && 'DeepFilter 預設，乾淨人聲'}
            </span>
          </div>

          <label className="flex items-center gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={props.enhanceLoudnorm}
              onChange={e => props.onEnhanceLoudnorm(e.target.checked)}
              className="w-4 h-4"
            />
            <span className="text-sm font-medium text-slate-700">
              響度平衡
              <span className="text-xs text-slate-500 ml-2">拉平整段音量到 -16 LUFS，避免時大時小造成漏聽</span>
            </span>
          </label>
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

      </div>

      <button
        disabled={!hasFiles}
        onClick={props.onStart}
        className="mt-8 w-full py-3 bg-zinc-900 hover:bg-zinc-800 disabled:bg-slate-200 disabled:text-slate-400 text-white font-bold rounded-xl transition-all active:scale-[0.99] cursor-pointer disabled:cursor-not-allowed"
      >
        {hasFiles
          ? selectedFiles.length === 1
            ? '開始轉錄'
            : `開始轉錄 ${selectedFiles.length} 個檔案`
          : '開始轉錄'}
      </button>
    </div>
  )
}

function QueuePanel(props: {
  items: QueuedFileItem[]
  progress: FileTranscribeProgress | null
  onRemove: (queueId: string) => void
  onClear: () => void
  onOpenRecord: (record: FileTranscriptionRecord) => void
  records: FileTranscriptionRecord[]
}) {
  const { items, progress } = props
  const pendingCount = items.filter(q => q.status === 'pending').length
  const activeItem = items.find(q => q.status === 'active')

  const statusIcon = (status: QueuedFileItem['status']) => {
    switch (status) {
      case 'active': return 'sync'
      case 'done': return 'check_circle'
      case 'error': return 'error'
      case 'cancelled': return 'cancel'
      default: return 'hourglass_empty'
    }
  }

  const statusColor = (status: QueuedFileItem['status']) => {
    switch (status) {
      case 'active': return 'text-blue-500'
      case 'done': return 'text-emerald-500'
      case 'error': return 'text-red-500'
      case 'cancelled': return 'text-slate-400'
      default: return 'text-slate-400'
    }
  }

  const statusLabel = (status: QueuedFileItem['status']) => {
    switch (status) {
      case 'active': return '處理中'
      case 'done': return '完成'
      case 'error': return '失敗'
      case 'cancelled': return '已取消'
      default: return '等待中'
    }
  }

  return (
    <section className="mt-6 bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <span className="material-symbols-outlined text-lg text-primary">queue_music</span>
          <h3 className="text-lg font-bold text-slate-900">轉錄佇列</h3>
          {pendingCount > 0 && (
            <span className="text-xs text-slate-500 ml-1">
              {pendingCount} 等待中
            </span>
          )}
        </div>
        <button
          onClick={props.onClear}
          className="text-xs text-slate-500 hover:text-red-500 font-semibold transition-colors cursor-pointer"
        >
          清空佇列
        </button>
      </div>

      {/* Active item progress */}
      {activeItem && progress && (
        <div className="mb-4 p-4 bg-blue-50 border border-blue-100 rounded-xl">
          <div className="flex items-center gap-2 mb-2">
            <span className="material-symbols-outlined text-base text-blue-500 animate-spin">sync</span>
            <span className="text-sm font-semibold text-blue-700 truncate flex-1">{activeItem.fileName}</span>
            <span className="text-xs font-bold text-blue-600">{Math.round((progress.progress ?? 0) * 100)}%</span>
          </div>
          <div className="h-1.5 bg-blue-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-500 transition-all duration-200"
              style={{ width: `${Math.max(2, Math.round((progress.progress ?? 0) * 100))}%` }}
            />
          </div>
          {progress.message && (
            <p className="mt-1.5 text-xs text-blue-600">{progress.message}</p>
          )}
        </div>
      )}

      <ul className="space-y-1.5">
        {items.filter(item => item.status !== 'active').map(item => (
          <li
            key={item.queueId}
            className={`flex items-center gap-3 rounded-lg px-3 py-2 transition-colors bg-slate-50 ${
              item.status === 'done' ? 'cursor-pointer hover:bg-slate-100' : ''
            }`}
            onClick={() => {
              if (item.status === 'done' && item.jobId) {
                const record = props.records.find(r => r.id === item.jobId)
                if (record) props.onOpenRecord(record)
              }
            }}
          >
            <span className={`material-symbols-outlined text-lg shrink-0 ${statusColor(item.status)}`}>
              {statusIcon(item.status)}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-slate-800 truncate">{item.fileName}</p>
              <div className="flex items-center gap-2 text-xs text-slate-400">
                <span>{formatBytes(item.sizeBytes)}</span>
                <span>·</span>
                <span>{statusLabel(item.status)}</span>
                {item.error && <span className="text-red-500">— {item.error}</span>}
              </div>
            </div>
            {item.status === 'pending' && (
              <button
                className="p-1 text-slate-400 hover:text-red-500 transition-colors cursor-pointer shrink-0"
                onClick={e => { e.stopPropagation(); props.onRemove(item.queueId) }}
                title="移除"
              >
                <span className="material-symbols-outlined text-base">close</span>
              </button>
            )}
            {item.status === 'done' && (
              <span className="material-symbols-outlined text-base text-slate-300 shrink-0">chevron_right</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}

function ToggleButton(props: { active: boolean; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  const stateClass = props.disabled
    ? 'text-slate-300 cursor-not-allowed'
    : props.active
      ? 'bg-white text-slate-900 shadow-sm cursor-pointer'
      : 'text-slate-500 cursor-pointer'
  return (
    <button
      onClick={props.onClick}
      disabled={props.disabled}
      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors ${stateClass}`}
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
  onPlayAudio: (record: FileTranscriptionRecord, startMs?: number) => void
  playingId: string | null
  audioState: { currentMs: number; durationMs: number; paused: boolean }
  onSeek: (ms: number) => void
  onTogglePlayPause: () => void
}) {
  const { record } = props
  const { toast } = useToast()
  const isPlayingThis = props.playingId === record.id

  // Both views are always available since we always capture segments + paragraphs.
  // The initial outputFormat selection just determines the default mode.
  const effectiveMode = props.viewMode

  const exportAs = async (format: 'txt' | 'srt' | 'md') => {
    const result = await window.api.exportFileTranscription(record, format, effectiveMode)
    if (result) toast(`已匯出：${result.path}`, 'success')
  }

  const copyAll = async () => {
    await navigator.clipboard.writeText(renderTranscriptText(record, effectiveMode))
    toast('已複製全文', 'success')
  }

  const items = useMemo(() => {
    if (effectiveMode === 'segment') {
      return record.segments.map((s, i) => ({ key: i, startMs: s.startMs, text: s.text }))
    }
    return record.paragraphs.map((p, i) => ({ key: i, startMs: p.startMs, text: p.text }))
  }, [record.segments, record.paragraphs, effectiveMode])

  // Index of the item currently being played (only meaningful when this record is playing)
  const activeIdx = useMemo(() => {
    if (!isPlayingThis) return -1
    const cur = props.audioState.currentMs
    let idx = -1
    for (let i = 0; i < items.length; i++) {
      if (items[i].startMs <= cur) idx = i
      else break
    }
    return idx
  }, [items, isPlayingThis, props.audioState.currentMs])

  const handleTimestampClick = (startMs: number) => {
    if (isPlayingThis) props.onSeek(startMs)
    else props.onPlayAudio(record, startMs)
  }

  return (
    <div className="flex-1 max-w-5xl mx-auto w-full px-8 py-10">
      <div className="sticky top-0 z-30 -mx-8 px-8 pt-3 pb-3 bg-background-main border-b border-slate-200">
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
          {record.enhance?.denoise && (
            <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
              降噪 {strengthLabel(record.enhance.denoiseStrength)}
            </span>
          )}
          {record.enhance?.loudnorm && (
            <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full">
              響度平衡
            </span>
          )}

          {record.alignmentStatus === 'partial' && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
              <span className="material-symbols-outlined text-xs">warning</span>
              部分時間戳精準對齊失敗
            </span>
          )}
          {(record.alignmentStatus === 'fallback' || record.alignmentStatus === undefined) && (
            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
              <span className="material-symbols-outlined text-xs">warning</span>
              使用 Whisper 預估時間（未對齊）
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
        {record.audioFileName && !isPlayingThis && (
          <button
            onClick={() => props.onPlayAudio(record)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer text-slate-700 bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50"
            title="播放音訊"
          >
            <span className="material-symbols-outlined text-base">play_arrow</span>
            播放
          </button>
        )}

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

      {isPlayingThis && (
        <AudioPlayerBar
          currentMs={props.audioState.currentMs}
          durationMs={props.audioState.durationMs || record.durationSeconds * 1000}
          paused={props.audioState.paused}
          onTogglePlayPause={props.onTogglePlayPause}
          onSeek={props.onSeek}
          onStop={() => props.onPlayAudio(record)}
        />
      )}
      </div>

      <article className="space-y-1 bg-white border border-slate-200 rounded-2xl p-6">
        {effectiveMode === 'segment' ? (
          <div className="font-mono text-[14px] leading-7">
            {items.map((item, i) => {
              const active = i === activeIdx
              return (
                <div
                  key={item.key}
                  className={`flex gap-3 px-2 -mx-2 rounded transition-colors ${active ? 'bg-amber-50' : ''}`}
                >
                  <button
                    onClick={() => handleTimestampClick(item.startMs)}
                    className="text-slate-400 hover:text-primary shrink-0 select-none cursor-pointer font-mono"
                    title="點擊跳到此處播放"
                  >
                    [{formatClock(item.startMs)}]
                  </button>
                  <span className="text-slate-800">{item.text}</span>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="space-y-5">
            {items.map((item, i) => {
              const active = i === activeIdx
              return (
                <div
                  key={item.key}
                  className={`px-3 -mx-3 py-1 rounded transition-colors ${active ? 'bg-amber-50' : ''}`}
                >
                  {effectiveMode === 'timestamped' && (
                    <button
                      onClick={() => handleTimestampClick(item.startMs)}
                      className="text-xs font-mono font-bold text-slate-400 hover:text-primary mb-1 cursor-pointer"
                      title="點擊跳到此處播放"
                    >
                      [{formatClock(item.startMs)}]
                    </button>
                  )}
                  <p className="text-[15px] leading-relaxed text-slate-800 whitespace-pre-wrap">
                    {item.text}
                  </p>
                </div>
              )
            })}
          </div>
        )}
      </article>
    </div>
  )
}

function AudioPlayerBar(props: {
  currentMs: number
  durationMs: number
  paused: boolean
  onTogglePlayPause: () => void
  onSeek: (ms: number) => void
  onStop: () => void
}) {
  const { currentMs, durationMs, paused } = props
  const max = Math.max(1, durationMs)
  return (
    <div className="mb-3 bg-white border border-slate-200 rounded-2xl shadow-md px-4 py-3">
      <div className="flex items-center gap-3">
        <button
          onClick={props.onTogglePlayPause}
          className="w-9 h-9 inline-flex items-center justify-center rounded-full bg-zinc-900 hover:bg-zinc-800 text-white transition-colors cursor-pointer shrink-0"
          title={paused ? '播放' : '暫停'}
        >
          <span className="material-symbols-outlined text-lg">
            {paused ? 'play_arrow' : 'pause'}
          </span>
        </button>
        <span className="text-xs font-mono text-slate-600 tabular-nums shrink-0 w-[68px] text-right">
          {formatClock(currentMs)}
        </span>
        <input
          type="range"
          min={0}
          max={max}
          step={100}
          value={Math.min(currentMs, max)}
          onChange={e => props.onSeek(Number(e.target.value))}
          className="flex-1 accent-zinc-900 cursor-pointer"
          aria-label="音訊進度"
        />
        <span className="text-xs font-mono text-slate-500 tabular-nums shrink-0 w-[68px]">
          {formatClock(durationMs)}
        </span>
        <button
          onClick={props.onStop}
          className="p-1.5 text-slate-400 hover:text-red-500 transition-colors cursor-pointer shrink-0"
          title="停止播放"
        >
          <span className="material-symbols-outlined text-lg">stop</span>
        </button>
      </div>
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
          {timing.enhanceMs !== null && (
            <TimingRow label="音訊增強" value={formatMs(timing.enhanceMs)} />
          )}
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
    case 'enhancing': return '音訊增強'
    case 'transcribing': return '語音辨識'
    case 'correcting': return 'LLM 修正'
    case 'finalizing': return '儲存中'
    case 'done': return '完成'
    case 'error': return '錯誤'
    case 'cancelled': return '已取消'
    default: return '處理中'
  }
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

function strengthLabel(s: EnhanceStrength): string {
  return s === 'subtle' ? '10' : s === 'weak' ? '25' : s === 'medium' ? '60' : '100'
}

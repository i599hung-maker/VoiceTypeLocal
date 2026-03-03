import { useState, useRef } from 'react'
import { useHistory } from '../hooks/useIPC'
import type { TranscriptionRecord } from '../../shared/types'

export default function History() {
  const { records, remove, clearAll } = useHistory()
  const [search, setSearch] = useState('')
  const [playingId, setPlayingId] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  const playAudio = async (record: TranscriptionRecord) => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current = null
    }
    if (playingId === record.id) {
      setPlayingId(null)
      return
    }
    const buffer = await window.api.getAudioData(record.audioFileName!)
    const blob = new Blob([buffer], { type: 'audio/wav' })
    const url = URL.createObjectURL(blob)
    const audio = new Audio(url)
    audio.onended = () => { setPlayingId(null); URL.revokeObjectURL(url) }
    audio.play()
    audioRef.current = audio
    setPlayingId(record.id)
  }

  const filtered = search
    ? records.filter(r =>
      r.rawText.includes(search) || r.correctedText.includes(search)
    )
    : records

  return (
    <div className="flex-1 max-w-5xl mx-auto w-full px-8 py-10">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between mb-10 gap-4">
        <div>
          <h2 className="text-3xl font-extrabold text-slate-900 tracking-tight mb-2">歷史記錄</h2>
          <p className="text-slate-500 font-medium">管理您的語音轉文字記錄與 AI 校正優化結果</p>
        </div>
        <div className="flex items-center gap-2 px-3 py-1.5 bg-white border border-slate-200 rounded-full text-sm font-semibold text-slate-600 shadow-sm">
          <span className="material-symbols-outlined text-lg text-primary">history</span>
          <span>共 {records.length} 筆記錄</span>
        </div>
      </div>

      {/* Search & Actions Bar */}
      <div className="flex items-center gap-4 mb-8">
        <div className="relative flex-1 max-w-lg group">
          <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
            <span className="material-symbols-outlined text-slate-400 group-focus-within:text-primary transition-colors text-xl">search</span>
          </div>
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="搜尋語音內容、日期或關鍵字..."
            className="block w-full pl-11 pr-4 py-2.5 border border-slate-200 rounded-xl bg-slate-50 text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary focus:bg-white transition-all text-sm"
          />
        </div>
        {records.length > 0 && (
          <button
            onClick={clearAll}
            className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-500 hover:text-zinc-800 transition-colors cursor-pointer"
          >
            <span className="material-symbols-outlined text-lg">delete_sweep</span>
            <span>全部清除</span>
          </button>
        )}
      </div>

      {/* Records */}
      {filtered.length === 0 ? (
        <div className="text-center py-20">
          <span className="material-symbols-outlined text-6xl text-slate-200 mb-4 block">history</span>
          <p className="text-slate-400 text-sm font-medium">沒有記錄</p>
        </div>
      ) : (
        <div className="space-y-5">
          {filtered.map(record => (
            <div
              key={record.id}
              className="group relative bg-white border border-slate-200 rounded-2xl overflow-hidden hover:border-zinc-400 transition-all shadow-[0_2px_4px_rgba(0,0,0,0.02)] hover:shadow-[0_8px_20px_rgba(0,0,0,0.08)]"
            >
              <div className="p-6">
                {/* Meta row */}
                <div className="flex items-center justify-between mb-5">
                  <div className="flex items-center gap-4">
                    <span className="text-xs font-mono font-bold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-md">
                      {new Date(record.timestamp).toLocaleString('zh-TW', {
                        year: 'numeric', month: '2-digit', day: '2-digit',
                        hour: '2-digit', minute: '2-digit'
                      })}
                    </span>
                    <div className="flex items-center gap-1 text-xs font-bold text-zinc-700 bg-zinc-100 border border-zinc-200 px-3 py-1 rounded-full">
                      <span className="material-symbols-outlined text-sm">timer</span>
                      <span>{formatDuration(record.durationSeconds)}</span>
                    </div>
                    {record.timing && (
                      <div className="relative group/timing">
                        <div className="flex items-center gap-1 text-xs font-bold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full cursor-default">
                          <span className="material-symbols-outlined text-sm">speed</span>
                          <span>{formatMs(record.timing.totalMs)}</span>
                        </div>
                        <div className="absolute left-1/2 -translate-x-1/2 top-full mt-2 z-50 hidden group-hover/timing:block">
                          <div className="bg-slate-800 text-white text-xs rounded-lg px-4 py-3 shadow-lg whitespace-nowrap space-y-1.5">
                            <div className="flex items-center justify-between gap-6">
                              <span className="text-slate-300">語音辨識</span>
                              <span className="font-mono font-bold">{formatMs(record.timing.asrMs)}</span>
                            </div>
                            {record.timing.llmMs !== null && (
                              <div className="flex items-center justify-between gap-6">
                                <span className="text-slate-300">LLM 修正</span>
                                <span className="font-mono font-bold">{formatMs(record.timing.llmMs)}</span>
                              </div>
                            )}
                            <div className="border-t border-slate-600 pt-1.5 flex items-center justify-between gap-6">
                              <span className="text-slate-300">總處理時間</span>
                              <span className="font-mono font-bold">{formatMs(record.timing.totalMs)}</span>
                            </div>
                            <div className="absolute left-1/2 -translate-x-1/2 -top-1 w-2 h-2 bg-slate-800 rotate-45"></div>
                          </div>
                        </div>
                      </div>
                    )}
                    {record.whisperModel && (
                      <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full uppercase tracking-wide">
                        {record.whisperModel}
                      </span>
                    )}
                    {record.llmModel && (
                      <span className="text-[10px] font-bold text-violet-500 bg-violet-50 px-2 py-0.5 rounded-full tracking-wide">
                        {record.llmModel}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
                    {record.audioFileName && (
                      <button
                        onClick={() => playAudio(record)}
                        className={`p-2 rounded-lg transition-all cursor-pointer ${
                          playingId === record.id
                            ? 'text-zinc-900 bg-zinc-100'
                            : 'text-slate-400 hover:text-zinc-900 hover:bg-zinc-50'
                        }`}
                        title={playingId === record.id ? '停止播放' : '播放錄音'}
                      >
                        <span className="material-symbols-outlined text-xl">
                          {playingId === record.id ? 'stop' : 'play_arrow'}
                        </span>
                      </button>
                    )}
                    <button
                      onClick={() => remove(record.id)}
                      className="p-2 text-slate-400 hover:text-zinc-700 hover:bg-zinc-100 rounded-lg transition-all cursor-pointer"
                      title="刪除此記錄"
                    >
                      <span className="material-symbols-outlined text-xl">delete</span>
                    </button>
                  </div>
                </div>

                {/* Content grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  {/* Original */}
                  <div className="space-y-3">
                    <h4 className="text-[11px] font-black uppercase tracking-widest text-slate-400 flex items-center gap-2">
                      <span className="material-symbols-outlined text-base">record_voice_over</span>
                      原始文本
                    </h4>
                    <p className="text-slate-600 leading-relaxed text-[15px]">
                      {record.rawText}
                    </p>
                  </div>

                  {/* Refined */}
                  {record.correctedText ? (
                    <div className="space-y-3 bg-slate-50/80 p-5 rounded-xl border border-slate-100 relative">
                      <h4 className="text-[11px] font-black uppercase tracking-widest text-zinc-700 flex items-center gap-2">
                        <span className="material-symbols-outlined text-base">magic_button</span>
                        AI 優化文本
                      </h4>
                      <p className="text-slate-900 leading-relaxed text-[15px] font-semibold">
                        {record.correctedText}
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col justify-center items-center h-full min-h-[80px] bg-slate-50/50 rounded-xl border border-dashed border-slate-200">
                      <div className="flex flex-col items-center gap-3">
                        <div className="h-1.5 w-32 bg-slate-200 rounded-full overflow-hidden">
                          <div className="h-full bg-primary/40 processing-bar"></div>
                        </div>
                        <span className="text-[10px] text-slate-400 font-bold tracking-widest">PROCESSING</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Copy button */}
                {record.correctedText && (
                  <div className="mt-6 pt-5 border-t border-slate-100 flex justify-end">
                    <button
                      onClick={() => navigator.clipboard.writeText(record.correctedText)}
                      className="flex items-center gap-2 px-5 py-2.5 bg-zinc-900 hover:bg-zinc-800 text-white text-sm font-bold rounded-xl transition-all shadow-md shadow-zinc-900/20 active:scale-95 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-sm">content_copy</span>
                      <span>複製優化文本</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Load more */}
      {filtered.length > 0 && (
        <div className="mt-16 flex flex-col items-center gap-5">
          <button className="px-10 py-3 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-700 hover:bg-slate-50 hover:border-slate-300 hover:text-zinc-900 transition-all shadow-sm active:scale-95 cursor-pointer">
            載入更多記錄
          </button>
          <p className="text-xs text-slate-400 font-medium bg-white/50 px-4 py-1.5 rounded-full border border-slate-100">
            顯示最近 30 天的記錄
          </p>
        </div>
      )}
    </div>
  )
}

function formatDuration(seconds: number): string {
  const min = Math.floor(seconds / 60)
  const sec = Math.floor(seconds % 60)
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} 秒` : `${ms} ms`
}

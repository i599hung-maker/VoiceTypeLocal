import { useState } from 'react'
import { useRecordingStatus, useSettings } from '../hooks/useIPC'

export default function Dashboard() {
  const { status, lastResult, transcriptionError } = useRecordingStatus()
  const { settings } = useSettings()
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const handleToggle = async () => {
    if (status === 'recording') {
      const result = await window.api.stopRecording()
      if (result?.error) {
        setErrorMessage(String(result.error))
        return
      }
      setErrorMessage(null)
    } else {
      const result = await window.api.startRecording()
      if (result?.error) {
        setErrorMessage(String(result.error))
        return
      }
      setErrorMessage(null)
    }
  }

  const isPreparing = status === 'preparing'
  const isRecording = status === 'recording'
  const isProcessing = status === 'processing'
  const isBusy = isPreparing || isRecording || isProcessing

  return (
    <div className="flex-1 flex flex-col items-center justify-center p-8 max-w-5xl mx-auto w-full">
      {/* Mic Button Section */}
      <div className="flex flex-col items-center mb-16">
        <div className="relative group">
          {/* Glow background */}
          <div className={`absolute -inset-4 rounded-full blur-2xl transition-opacity ${isRecording || isPreparing
              ? 'bg-zinc-900/20 opacity-100'
              : 'bg-zinc-900/5 opacity-60 group-hover:opacity-100'
            }`}></div>
          <button
            onClick={handleToggle}
            disabled={isPreparing || isProcessing}
            className={`relative w-40 h-40 rounded-full flex flex-col items-center justify-center text-white transition-all active:scale-95 shadow-xl cursor-pointer ${isPreparing
                ? 'bg-zinc-600 cursor-not-allowed shadow-zinc-600/30 animate-pulse'
                : isRecording
                  ? 'bg-zinc-800 hover:bg-zinc-700 recording-pulse shadow-zinc-800/30'
                  : isProcessing
                    ? 'bg-zinc-500 cursor-not-allowed shadow-zinc-500/30'
                    : 'bg-primary hover:bg-zinc-800 recording-glow shadow-primary/30'
              }`}
          >
            <span className="material-symbols-outlined text-6xl mb-1">
              {isPreparing ? 'mic' : isRecording ? 'stop' : isProcessing ? 'hourglass_top' : 'mic'}
            </span>
            <span className="text-sm font-bold tracking-widest">
              {isPreparing ? 'WAIT' : isRecording ? 'STOP' : isProcessing ? 'WAIT' : 'START'}
            </span>
          </button>
        </div>
        <div className="mt-8 text-center">
          <h2 className="text-2xl font-bold text-slate-900 mb-2">
            {isPreparing ? '啟動麥克風中...' : isRecording ? '錄音中...' : isProcessing ? '處理中...' : '準備就緒'}
          </h2>
          <p className="text-text-muted font-medium max-w-md">
            {isPreparing
              ? '正在初始化錄音裝置，請稍候...'
              : isRecording
                ? '正在錄音，點擊中央按鈕停止'
                : isProcessing
                  ? 'LLM 正在優化您的文本...'
                  : '點擊中央按鈕開始錄音，完成後 LLM 將自動優化文本'}
          </p>
        </div>

        {(errorMessage || transcriptionError) && (
          <div className="mt-4 px-4 py-2 bg-zinc-100 border border-zinc-300 rounded-lg">
            <p className="text-sm text-zinc-700">{errorMessage ?? transcriptionError}</p>
          </div>
        )}
      </div>

      {/* Last Result */}
      {lastResult && (
        <div className="w-full">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
              <span className="material-symbols-outlined text-primary">auto_awesome</span>
              最近一次處理結果
            </h3>
            <span className="px-2.5 py-1 rounded text-[10px] font-bold uppercase bg-zinc-100 text-zinc-700 border border-zinc-200">
              LLM 優化已完成
            </span>
          </div>
          <div className="soft-card rounded-2xl p-6">
            <div className="flex flex-col md:flex-row gap-6">
              {/* Text content */}
              <div className="flex-1 space-y-6">
                {/* Original */}
                <div>
                  <h4 className="text-xs font-bold text-slate-500 uppercase tracking-widest mb-3 flex items-center gap-2">
                    <span className="material-symbols-outlined text-sm">record_voice_over</span>
                    原始文本 (Original)
                  </h4>
                  <p className="text-slate-600 bg-slate-50 p-4 rounded-xl border border-dashed border-slate-200 leading-relaxed italic">
                    「{lastResult.rawText}」
                  </p>
                </div>
                {/* Refined */}
                <div>
                  <h4 className="text-xs font-bold text-primary uppercase tracking-widest mb-3 flex items-center gap-2">
                    <span className="material-symbols-outlined text-sm">magic_button</span>
                    優化文本 (Refined)
                  </h4>
                  <div className="text-lg leading-relaxed text-slate-800 font-semibold bg-zinc-50/50 p-4 rounded-xl border border-zinc-100">
                    {lastResult.correctedText}
                  </div>
                </div>
              </div>

              {/* Stats & Actions sidebar */}
              <div className="w-full md:w-64 flex flex-col justify-between border-t md:border-t-0 md:border-l border-slate-100 pt-6 md:pt-0 md:pl-6">
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-text-muted font-medium">錄音時長</span>
                    <span className="font-mono font-bold text-slate-900">
                      {formatDuration(lastResult.durationSeconds)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-text-muted font-medium">字數統計</span>
                    <span className="font-mono font-bold text-slate-900">
                      {lastResult.correctedText.length} 字
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-text-muted font-medium">處理速度</span>
                    <span className="font-mono font-bold text-slate-900">1.2s</span>
                  </div>
                </div>
                <div className="mt-8 flex flex-col gap-2">
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(lastResult.correctedText)
                    }}
                    className="w-full h-11 bg-zinc-900 hover:bg-zinc-800 text-white rounded-lg font-bold flex items-center justify-center gap-2 transition-all shadow-md hover:shadow-lg cursor-pointer"
                  >
                    <span className="material-symbols-outlined">content_copy</span>
                    複製並貼上
                  </button>
                  <div className="grid grid-cols-2 gap-2">
                    <button className="h-10 border border-slate-200 hover:bg-slate-50 rounded-lg text-sm font-bold text-slate-700 flex items-center justify-center gap-1 transition-colors cursor-pointer">
                      <span className="material-symbols-outlined text-sm">refresh</span>
                      重試
                    </button>
                    <button className="h-10 border border-slate-200 hover:bg-slate-50 rounded-lg text-sm font-bold text-slate-700 flex items-center justify-center gap-1 transition-colors cursor-pointer">
                      <span className="material-symbols-outlined text-sm">share</span>
                      分享
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Keyboard shortcuts hint */}
      <div className="mt-auto pt-12 text-center text-slate-400 text-xs flex items-center gap-6">
        <span className="flex items-center gap-1">
          <kbd className="px-2 py-1 rounded bg-white border border-slate-200 text-slate-600 font-sans shadow-sm">{settings?.triggerHotkey ?? '...'}</kbd> 開始/停止錄音
        </span>
      </div>
    </div>
  )
}

function formatDuration(seconds: number): string {
  const min = Math.floor(seconds / 60)
  const sec = Math.floor(seconds % 60)
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

import { useState, useEffect, useRef } from 'react'

export default function StatusOverlay({ status }: { status: string }) {
  const [elapsed, setElapsed] = useState(0)
  const [levels, setLevels] = useState<number[]>([0, 0, 0, 0, 0, 0, 0])
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    if (status === 'recording') {
      setElapsed(0)
      timerRef.current = setInterval(() => setElapsed(s => s + 1), 1000)
    } else {
      if (timerRef.current) clearInterval(timerRef.current)
      timerRef.current = null
      if (status === 'idle') setElapsed(0)
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current) }
  }, [status])

  // Listen to audio levels from main process
  useEffect(() => {
    if (status !== 'recording') {
      setLevels([0, 0, 0, 0, 0, 0, 0])
      return
    }

    const off = window.api.onAudioLevel((level: number) => {
      setLevels(prev => {
        const next = [...prev.slice(1), level]
        return next
      })
    })

    return () => { off() }
  }, [status])

  if (status === 'idle') return null

  const isRecording = status === 'recording'
  const isPreparing = status === 'preparing'

  const handleStop = (): void => { window.api.stopRecording() }
  const handleCancel = (): void => { window.api.cancelRecording() }

  return (
    <div className="overlay-root">
      <div
        className="overlay-capsule"
        onMouseEnter={() => window.api.overlayMouseEnter()}
        onMouseLeave={() => window.api.overlayMouseLeave()}
      >
        {/* Cancel button */}
        <button className="cap-btn cap-btn-cancel" onClick={handleCancel} title="取消（Esc）">
          <span className="material-symbols-outlined cap-icon">close</span>
        </button>

        {/* Center indicator */}
        <div className="cap-center">
          {isPreparing ? (
            <div className="cap-spinner" />
          ) : isRecording ? (
            <div className="cap-dots">
              {(() => {
                // Mirror levels from center outward: center = newest, edges = oldest
                // levels[6] is newest, levels[0] is oldest
                const mirrored = [
                  levels[0], levels[2], levels[4], levels[6], levels[5], levels[3], levels[1]
                ]
                return mirrored.map((lv, i) => {
                  const h = 4 + lv * 16
                  return (
                    <span
                      key={i}
                      className="cap-dot-bar"
                      style={{ height: `${h}px`, opacity: 0.4 + lv * 0.6 }}
                    />
                  )
                })
              })()}
            </div>
          ) : (
            <div className="cap-spinner" />
          )}
        </div>

        {/* Confirm / Stop button */}
        <button
          className="cap-btn cap-btn-confirm"
          onClick={handleStop}
          disabled={isPreparing}
          title={isPreparing ? '準備中...' : '完成'}
          style={isPreparing ? { opacity: 0.4, cursor: 'default' } : undefined}
        >
          <span className="material-symbols-outlined cap-icon">check</span>
        </button>
      </div>
    </div>
  )
}

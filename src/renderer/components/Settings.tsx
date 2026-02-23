import { useState } from 'react'
import { useSettings } from '../hooks/useIPC'
import { useToast } from './Toast'
import type { WhisperModelName, AsrBackend } from '../../shared/types'

type Tab = 'general' | 'asr' | 'llm' | 'hotkey'

export default function Settings() {
  const { settings, updateSetting } = useSettings()
  const { toast } = useToast()
  const [tab, setTab] = useState<Tab>('llm')
  const [showApiKey, setShowApiKey] = useState(false)
  const [testingGemini, setTestingGemini] = useState(false)
  const [testingOpenai, setTestingOpenai] = useState(false)
  const [geminiStatus, setGeminiStatus] = useState<'idle' | 'ok' | 'error'>('idle')
  const [openaiStatus, setOpenaiStatus] = useState<'idle' | 'ok' | 'error'>('idle')

  const handleTestGemini = async () => {
    if (!settings.geminiApiKey) { toast('請先填入 Gemini API 金鑰', 'error'); return }
    setTestingGemini(true)
    try {
      const result = await window.api.testGemini(settings.geminiApiKey)
      if (result.ok) { setGeminiStatus('ok'); toast('Gemini API 連線成功', 'success') }
      else { setGeminiStatus('error'); toast(`Gemini API 連線失敗：${result.error}`, 'error') }
    } catch { setGeminiStatus('error'); toast('Gemini API 測試發生錯誤', 'error') }
    setTestingGemini(false)
  }

  const handleTestOpenai = async () => {
    if (!settings.openaiApiKey) { toast('請先填入 OpenAI API 金鑰', 'error'); return }
    setTestingOpenai(true)
    try {
      const result = await window.api.testOpenai(settings.openaiApiKey)
      if (result.ok) { setOpenaiStatus('ok'); toast('OpenAI API 連線成功', 'success') }
      else { setOpenaiStatus('error'); toast(`OpenAI API 連線失敗：${result.error}`, 'error') }
    } catch { setOpenaiStatus('error'); toast('OpenAI API 測試發生錯誤', 'error') }
    setTestingOpenai(false)
  }

  if (!settings) return (
    <div className="flex items-center justify-center h-full">
      <div className="flex items-center gap-3 text-slate-400">
        <span className="material-symbols-outlined animate-spin">progress_activity</span>
        <span className="font-medium">載入中...</span>
      </div>
    </div>
  )

  const tabs: { id: Tab; label: string; icon: string }[] = [
    { id: 'general', label: '一般', icon: 'settings' },
    { id: 'asr', label: '語音辨識', icon: 'mic' },
    { id: 'llm', label: 'LLM 修正', icon: 'psychology' },
    { id: 'hotkey', label: '快速鍵', icon: 'keyboard' }
  ]

  const whisperModels: { value: WhisperModelName; label: string; hint: string }[] = [
    { value: 'base', label: 'Base', hint: '較快、準確度一般' },
    { value: 'small', label: 'Small', hint: '中文推薦，準確度/速度平衡' },
    { value: 'medium', label: 'Medium', hint: '較慢但準確度更高' },
    { value: 'large-v3-turbo', label: 'Large V3 Turbo', hint: '最高準確度，速度接近 Medium' }
  ]

  return (
    <div className="flex-1 max-w-[1000px] mx-auto w-full px-6 py-10">
      {/* Header */}
      <div className="flex flex-col gap-2 mb-8">
        <h1 className="text-slate-900 text-4xl font-black leading-tight tracking-tight">VoiceTypePro 設定</h1>
        <p className="text-slate-500 text-lg">配置您的語音轉文字與 AI 優化參數，提升生產力。</p>
      </div>

      {/* Tab Bar */}
      <div className="mb-8 overflow-x-auto">
        <div className="flex border-b border-slate-200 gap-8 min-w-max">
          {tabs.map(t => (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex items-center gap-2 pb-4 font-bold text-sm transition-colors cursor-pointer ${tab === t.id
                  ? 'text-primary active-tab'
                  : 'text-slate-500 hover:text-primary'
                }`}
            >
              <span className="material-symbols-outlined">{t.icon}</span>
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Content */}
      {tab === 'general' && (
        <div className="space-y-4">
          <ToggleCard
            icon="visibility"
            label="顯示浮動狀態提示"
            description="在螢幕角落顯示錄音與處理狀態"
            checked={settings.showStatusOverlay}
            onChange={v => updateSetting('showStatusOverlay', v)}
          />
          <ToggleCard
            icon="rocket_launch"
            label="開機自動啟動"
            description="登入系統時自動啟動 VoiceTypePro"
            checked={settings.launchAtLogin}
            onChange={v => updateSetting('launchAtLogin', v)}
          />
        </div>
      )}

      {tab === 'asr' && (
        <div className="space-y-6">
          {/* Backend selector */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <label className="text-sm font-semibold text-slate-700 mb-3 block">語音辨識引擎</label>
            <div className="flex bg-slate-100 p-1 rounded-lg w-full max-w-md border border-slate-200">
              {(['local', 'openai'] as const).map(backend => (
                <button
                  key={backend}
                  onClick={() => updateSetting('asrBackend', backend as AsrBackend)}
                  className={`flex-1 py-2 text-sm font-bold rounded-md transition-all cursor-pointer ${
                    settings.asrBackend === backend
                      ? 'bg-white text-primary shadow-sm'
                      : 'text-slate-500 hover:text-slate-700'
                  }`}
                >
                  {{ local: '本地 Whisper', openai: 'OpenAI API' }[backend]}
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-400 mt-2">
              切換後下次錄音即生效，不需要重啟。
            </p>
          </div>

          {/* Local Whisper settings */}
          {settings.asrBackend === 'local' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex flex-col gap-2 mb-4">
                <label className="text-sm font-semibold text-slate-700">Whisper 模型</label>
                <select
                  value={settings.whisperModel}
                  onChange={e => updateSetting('whisperModel', e.target.value as WhisperModelName)}
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5 text-slate-900 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
                >
                  {whisperModels.map(model => (
                    <option key={model.value} value={model.value}>
                      {model.label} - {model.hint}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold text-slate-700">自訂模型資料夾</label>
                <input
                  type="text"
                  value={settings.customModelFolder}
                  onChange={e => updateSetting('customModelFolder', e.target.value)}
                  placeholder="留空使用預設路徑"
                  className="w-full bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5 text-slate-900 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
                />
              </div>
            </div>
          )}

          {/* OpenAI API settings */}
          {settings.asrBackend === 'openai' && (
            <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2">
                  <label className="text-sm font-semibold text-slate-700">OpenAI API 金鑰</label>
                  {openaiStatus === 'ok' && (
                    <span className="bg-emerald-50 text-emerald-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-emerald-200 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                      已連線
                    </span>
                  )}
                  {openaiStatus === 'error' && (
                    <span className="bg-red-50 text-red-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-red-200 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>
                      連線失敗
                    </span>
                  )}
                </div>
                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    type="password"
                    value={settings.openaiApiKey}
                    onChange={e => updateSetting('openaiApiKey', e.target.value)}
                    placeholder="sk-..."
                    className="flex-1 bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5 text-slate-900 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
                  />
                  <button
                    onClick={handleTestOpenai}
                    disabled={testingOpenai}
                    className="px-5 py-2.5 bg-slate-100 text-slate-700 font-bold rounded-lg hover:bg-slate-200 transition-colors text-sm border border-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    {testingOpenai ? '測試中...' : '測試連線'}
                  </button>
                </div>
              </div>
              <p className="text-xs text-slate-400">
                使用 OpenAI Whisper API (whisper-1) 進行雲端語音辨識，需要網路連線。
              </p>
            </div>
          )}
        </div>
      )}

      {tab === 'llm' && (
        <div className="space-y-6">
          {/* LLM Toggle */}
          <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex flex-col gap-1">
              <h3 className="text-slate-900 text-lg font-bold">啟用 LLM 修正</h3>
              <p className="text-slate-500">使用大型語言模型自動優化您的語音輸入內容，提升語句流暢度。</p>
            </div>
            <label className="toggle-switch">
              <input
                type="checkbox"
                checked={settings.isLLMCorrectionEnabled}
                onChange={e => updateSetting('isLLMCorrectionEnabled', e.target.checked)}
              />
              <div className="toggle-track"></div>
            </label>
          </div>

          <div className={settings.isLLMCorrectionEnabled ? '' : 'llm-disabled-overlay'}>
            {/* API Key */}
            <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4 mb-6">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h3 className="text-slate-900 text-lg font-bold">API 設定</h3>
                  {geminiStatus === 'ok' && (
                    <span className="bg-emerald-50 text-emerald-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-emerald-200 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                      已連線
                    </span>
                  )}
                  {geminiStatus === 'error' && (
                    <span className="bg-red-50 text-red-600 text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border border-red-200 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-red-500"></span>
                      連線失敗
                    </span>
                  )}
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <label className="text-sm font-semibold text-slate-700">Gemini API 金鑰</label>
                <div className="flex flex-col sm:flex-row gap-3">
                  <div className="relative flex-1">
                    <input
                      type={showApiKey ? 'text' : 'password'}
                      value={settings.geminiApiKey}
                      onChange={e => updateSetting('geminiApiKey', e.target.value)}
                      placeholder="AIza..."
                      className="w-full bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5 text-slate-900 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all pr-12"
                    />
                    <button
                      onClick={() => setShowApiKey(!showApiKey)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      <span className="material-symbols-outlined text-[20px]">
                        {showApiKey ? 'visibility_off' : 'visibility'}
                      </span>
                    </button>
                  </div>
                  <button
                    onClick={handleTestGemini}
                    disabled={testingGemini}
                    className="px-5 py-2.5 bg-slate-100 text-slate-700 font-bold rounded-lg hover:bg-slate-200 transition-colors text-sm border border-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    {testingGemini ? '測試中...' : '測試連線'}
                  </button>
                </div>
                <p className="text-xs text-slate-400 mt-1 italic">金鑰將進行端對端加密儲存。</p>
              </div>
            </div>

            {/* Feature Toggles Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
              <ToggleCard
                icon="format_quote"
                label="自動標點符號"
                description="根據語氣加入合適標點"
                checked={settings.autoPunctuation}
                onChange={v => updateSetting('autoPunctuation', v)}
              />
              <ToggleCard
                icon="backspace"
                label="移除贅字"
                description="過濾「那個、然後、嗯」等"
                checked={settings.removeFillerWords}
                onChange={v => updateSetting('removeFillerWords', v)}
              />
              <ToggleCard
                icon="magic_button"
                label="自動修正口誤"
                description="智慧判斷並修正說錯的詞彙"
                checked={settings.autoCorrectSelf}
                onChange={v => updateSetting('autoCorrectSelf', v)}
              />
              <ToggleCard
                icon="reorder"
                label="自動排版"
                description="智慧換行與分段"
                checked={settings.autoFormatting}
                onChange={v => updateSetting('autoFormatting', v)}
              />
            </div>

            {/* Writing Style */}
            <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex flex-col gap-4">
                <div className="flex flex-col gap-1">
                  <h3 className="text-slate-900 text-lg font-bold">寫作風格</h3>
                  <p className="text-slate-500">選擇模型優化文字時應採用的口氣與結構。</p>
                </div>
                <div className="flex bg-slate-100 p-1 rounded-lg w-full max-w-md border border-slate-200">
                  {(['casual', 'formal', 'professional'] as const).map(style => (
                    <button
                      key={style}
                      onClick={() => updateSetting('writingStyle', style)}
                      className={`flex-1 py-2 text-sm font-bold rounded-md transition-all cursor-pointer ${settings.writingStyle === style
                          ? 'bg-white text-primary shadow-sm'
                          : 'text-slate-500 hover:text-slate-700'
                        }`}
                    >
                      {{ casual: '自然', formal: '正式', professional: '專業' }[style]}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Upcoming Features */}
          <div className="mt-8 pt-8 border-t border-slate-200">
            <p className="text-xs font-bold text-slate-400 mb-4 uppercase tracking-widest">即將推出的功能</p>
            <div className="llm-disabled-overlay rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-slate-200 rounded-lg text-slate-400">
                  <span className="material-symbols-outlined">science</span>
                </div>
                <div>
                  <p className="font-bold text-slate-400">進階語意分析</p>
                  <p className="text-xs text-slate-400">此功能尚在規劃中，敬請期待</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'hotkey' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <h3 className="text-slate-900 text-lg font-bold">錄音快捷鍵</h3>
                <p className="text-slate-500 text-sm">
                  按下按鈕後，輸入新的快捷鍵組合（Fn/Globe 不支援；可用 Ctrl/Cmd/Alt/Shift）
                </p>
              </div>
              <HotkeyRecorder
                value={settings.triggerHotkey}
                onChange={v => updateSetting('triggerHotkey', v)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Save / Reset */}
      <div className="mt-12 flex flex-col sm:flex-row items-center justify-end gap-4">
        <button className="w-full sm:w-auto px-6 py-3 border border-slate-200 text-slate-600 font-bold rounded-lg hover:bg-white hover:border-slate-300 hover:shadow-sm transition-all cursor-pointer">
          恢復預設
        </button>
        <button
          onClick={() => toast('設定已儲存', 'success')}
          className="w-full sm:w-auto px-10 py-3 bg-primary text-white font-bold rounded-lg hover:brightness-110 shadow-lg shadow-primary/20 transition-all cursor-pointer"
        >
          儲存設定
        </button>
      </div>
    </div>
  )
}

function ToggleCard({ icon, label, description, checked, onChange }: {
  icon: string; label: string; description: string; checked: boolean; onChange: (v: boolean) => void
}) {
  return (
    <div className="p-5 rounded-xl border border-slate-200 bg-white flex items-center justify-between shadow-sm">
      <div className="flex items-center gap-3">
        <div className="p-2 bg-primary/10 rounded-lg text-primary">
          <span className="material-symbols-outlined">{icon}</span>
        </div>
        <div>
          <p className="font-bold text-slate-900">{label}</p>
          <p className="text-xs text-slate-500">{description}</p>
        </div>
      </div>
      <label className="toggle-switch">
        <input
          type="checkbox"
          checked={checked}
          onChange={e => onChange(e.target.checked)}
        />
        <div className="toggle-track"></div>
      </label>
    </div>
  )
}

function HotkeyRecorder({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [listening, setListening] = useState(false)

  const isFunctionKey = (key: string) => /^F([1-9]|1[0-9]|2[0-4])$/.test(key)

  const normalizeKey = (key: string): string | null => {
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return null
    if (key === ' ' || key === 'Spacebar' || key === 'Space') return 'Space'
    if (key.length === 1) return key.toUpperCase()
    return key
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!listening) return
    e.preventDefault()

    if (e.key === 'Escape') {
      setListening(false)
      return
    }

    const parts: string[] = []
    if (e.ctrlKey) parts.push('Ctrl')
    if (e.altKey) parts.push('Alt')
    if (e.shiftKey) parts.push('Shift')
    if (e.metaKey) parts.push('CmdOrCtrl')

    const key = normalizeKey(e.key)
    if (!key) return

    if (parts.length === 0 && !isFunctionKey(key)) return

    parts.push(key)
    const accelerator = parts.join('+')
    onChange(accelerator)
    setListening(false)
  }

  return (
    <button
      onClick={() => setListening(!listening)}
      onKeyDown={handleKeyDown}
      className={`px-6 py-3 border rounded-xl text-sm font-bold min-w-[180px] transition-all cursor-pointer ${listening
          ? 'bg-zinc-100 border-zinc-400 text-zinc-900 shadow-md'
          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-white hover:border-slate-300'
        }`}
    >
      {listening ? '⌨️ 按下快捷鍵...' : `🎯 ${value}`}
    </button>
  )
}

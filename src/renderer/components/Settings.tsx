import { useEffect, useMemo, useRef, useState } from 'react'
import { useSettings } from '../hooks/useIPC'
import { useToast } from './Toast'
import type {
  WhisperModelName,
  WhisperServerIdleTimeoutMinutes,
  WhisperModelStatus,
  WhisperModelStatusItem,
  CustomPromptPreset,
  ComputeDiagnostics
} from '../../shared/types'
import { WHISPER_MODELS } from '../../shared/whisper-models'
import LocalModelPanel from './LocalModelPanel'
import AlignmentModelPanel from './AlignmentModelPanel'

type Tab = 'general' | 'asr' | 'llm' | 'models' | 'hotkey'

const WHISPER_MODEL_NAME_SET = new Set<WhisperModelName>(WHISPER_MODELS.map(model => model.name))

function isWhisperModelName(value: unknown): value is WhisperModelName {
  return typeof value === 'string' && WHISPER_MODEL_NAME_SET.has(value as WhisperModelName)
}

function buildFallbackModelStatus(selectedModel: WhisperModelName): WhisperModelStatus {
  const models: WhisperModelStatusItem[] = WHISPER_MODELS.map(model => ({
    name: model.name,
    downloaded: false,
    fileName: model.fileName,
    bytes: null
  }))
  return {
    selectedModel,
    selectedModelDownloaded: false,
    modelDirectory: '',
    models
  }
}

function normalizeModelStatus(raw: unknown, selectedModel: WhisperModelName): WhisperModelStatus {
  const fallback = buildFallbackModelStatus(selectedModel)
  if (!raw || typeof raw !== 'object') return fallback
  const value = raw as Record<string, unknown>
  const normalizedSelectedModel = isWhisperModelName(value.selectedModel)
    ? value.selectedModel
    : selectedModel
  const map = new Map<WhisperModelName, WhisperModelStatusItem>(
    fallback.models.map(model => [model.name, model])
  )

  if (Array.isArray(value.models)) {
    for (const model of value.models) {
      if (!model || typeof model !== 'object') continue
      const item = model as Record<string, unknown>
      if (!isWhisperModelName(item.name)) continue
      const fallbackItem = map.get(item.name)
      if (!fallbackItem) continue
      map.set(item.name, {
        name: item.name,
        downloaded: typeof item.downloaded === 'boolean' ? item.downloaded : fallbackItem.downloaded,
        fileName: typeof item.fileName === 'string' ? item.fileName : fallbackItem.fileName,
        bytes: typeof item.bytes === 'number' && Number.isFinite(item.bytes) && item.bytes >= 0
          ? item.bytes
          : null
      })
    }
  }

  // Backward compatibility with old status payload shape.
  if (typeof value.downloaded === 'boolean') {
    const selectedItem = map.get(normalizedSelectedModel)
    if (selectedItem) {
      map.set(normalizedSelectedModel, { ...selectedItem, downloaded: value.downloaded })
    }
  }

  const models = WHISPER_MODELS.map(model => map.get(model.name) ?? {
    name: model.name,
    downloaded: false,
    fileName: model.fileName,
    bytes: null
  })

  return {
    selectedModel: normalizedSelectedModel,
    selectedModelDownloaded: Boolean(models.find(model => model.name === normalizedSelectedModel)?.downloaded),
    modelDirectory: typeof value.modelDirectory === 'string' ? value.modelDirectory : '',
    models
  }
}

/** Input/textarea that buffers locally during IME composition (e.g. 注音) */
function IMEInput({ as: Tag = 'input', value, onChange, ...rest }: {
  as?: 'input' | 'textarea'
  value: string
  onChange: (value: string) => void
  [key: string]: unknown
}) {
  const [local, setLocal] = useState(value)
  const composingRef = useRef(false)

  // Sync from parent when not composing
  useEffect(() => {
    if (!composingRef.current) setLocal(value)
  }, [value])

  return (
    <Tag
      {...rest as Record<string, unknown>}
      value={local}
      onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        setLocal(e.target.value)
        if (!composingRef.current) onChange(e.target.value)
      }}
      onCompositionStart={() => { composingRef.current = true }}
      onCompositionEnd={(e: React.CompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        composingRef.current = false
        setLocal(e.currentTarget.value)
        onChange(e.currentTarget.value)
      }}
    />
  )
}

export default function Settings() {
  const { settings, updateSetting, reload } = useSettings()
  const { toast } = useToast()
  const [tab, setTab] = useState<Tab>('llm')
  const [modelStatus, setModelStatus] = useState<WhisperModelStatus | null>(null)
  const [modelActionTarget, setModelActionTarget] = useState<WhisperModelName | null>(null)
  const [modelActionType, setModelActionType] = useState<'download' | 'delete' | null>(null)
  const [modelProgressByName, setModelProgressByName] = useState<Partial<Record<WhisperModelName, number>>>({})
  const [computeDiagnostics, setComputeDiagnostics] = useState<ComputeDiagnostics | null>(null)
  const [isComputeDiagnosticsLoading, setIsComputeDiagnosticsLoading] = useState(false)

  useEffect(() => {
    if (!settings) return
    let mounted = true
    window.api.getModelStatus()
      .then(status => {
        if (!mounted) return
        setModelStatus(normalizeModelStatus(status, settings.whisperModel))
      })
      .catch(error => {
        console.error(error)
        setModelStatus(buildFallbackModelStatus(settings.whisperModel))
      })

    return () => {
      mounted = false
    }
  }, [settings?.customModelFolder])

  useEffect(() => {
    const unsubscribe = window.api.onModelProgress((payload: unknown) => {
      if (!payload || typeof payload !== 'object') return
      const model = (payload as Record<string, unknown>).model
      const progress = (payload as Record<string, unknown>).progress
      if (!isWhisperModelName(model)) return
      if (typeof progress !== 'number' || !Number.isFinite(progress)) return
      setModelProgressByName(prev => ({ ...prev, [model]: progress }))
    })
    return () => {
      unsubscribe()
    }
  }, [])

  const refreshComputeDiagnostics = async (showToast = false): Promise<ComputeDiagnostics | null> => {
    if (window.api.platform !== 'win32') return null

    setIsComputeDiagnosticsLoading(true)
    try {
      const diagnostics = await window.api.getComputeDiagnostics()
      setComputeDiagnostics(diagnostics)
      if (showToast) {
        toast(diagnostics.summary, diagnostics.cudaLikelyActive ? 'success' : 'info')
      }
      return diagnostics
    } catch (error) {
      console.error(error)
      if (showToast) {
        toast(`CUDA 狀態檢查失敗：${String(error)}`, 'error')
      }
      return null
    } finally {
      setIsComputeDiagnosticsLoading(false)
    }
  }

  useEffect(() => {
    if (!settings || window.api.platform !== 'win32') return
    void refreshComputeDiagnostics()
  }, [settings?.whisperComputeType, settings?.useWhisperServer, settings?.isLLMCorrectionEnabled])

  const handleRefreshModels = async () => {
    try {
      setModelStatus(normalizeModelStatus(await window.api.getModelStatus(), settings?.whisperModel ?? 'small'))
    } catch (error) {
      toast(`讀取模型狀態失敗：${String(error)}`, 'error')
    }
  }

  const handleDownloadModel = async (model: WhisperModelName) => {
    setModelActionTarget(model)
    setModelActionType('download')
    setModelProgressByName(prev => ({ ...prev, [model]: 0 }))
    try {
      const nextStatus = await window.api.downloadModel(model)
      setModelStatus(normalizeModelStatus(nextStatus, settings?.whisperModel ?? model))
      await reload()
      toast(`${WHISPER_MODELS.find(item => item.name === model)?.label ?? model} 模型下載完成`, 'success')
    } catch (error) {
      toast(`模型下載失敗：${String(error)}`, 'error')
    } finally {
      setModelActionTarget(null)
      setModelActionType(null)
      setModelProgressByName(prev => ({ ...prev, [model]: undefined }))
    }
  }

  const handleDeleteModel = async (model: WhisperModelName) => {
    setModelActionTarget(model)
    setModelActionType('delete')
    try {
      const nextStatus = await window.api.deleteModel(model)
      setModelStatus(normalizeModelStatus(nextStatus, settings?.whisperModel ?? model))
      await reload()
      toast(`${WHISPER_MODELS.find(item => item.name === model)?.label ?? model} 已刪除`, 'success')
    } catch (error) {
      toast(`刪除模型失敗：${String(error)}`, 'error')
    } finally {
      setModelActionTarget(null)
      setModelActionType(null)
    }
  }

  const tabs: { id: Tab; label: string; icon: string }[] = [
    { id: 'general', label: '一般', icon: 'settings' },
    { id: 'asr', label: '語音辨識', icon: 'mic' },
    { id: 'llm', label: 'LLM 修正', icon: 'psychology' },
    { id: 'models', label: '模型管理', icon: 'download' },
    { id: 'hotkey', label: '快速鍵', icon: 'keyboard' }
  ]

  const modelStatusByName = useMemo(
    () => new Map((modelStatus?.models ?? []).map(model => [model.name, model])),
    [modelStatus]
  )
  const downloadedModels = useMemo(
    () => WHISPER_MODELS.filter(model => modelStatusByName.get(model.name)?.downloaded),
    [modelStatusByName]
  )
  const selectedDownloadedModel = settings ? downloadedModels.find(model => model.name === settings.whisperModel) : undefined
  const selectedModelValue = selectedDownloadedModel?.name ?? ''
  const isModelActionPending = modelActionTarget !== null

  useEffect(() => {
    if (downloadedModels.length === 0) return
    if (selectedDownloadedModel) return
    void updateSetting('whisperModel', downloadedModels[0].name).catch(error => {
      console.error(error)
    })
  }, [downloadedModels, selectedDownloadedModel, updateSetting])

  if (!settings) return (
    <div className="flex items-center justify-center h-full">
      <div className="flex items-center gap-3 text-slate-400">
        <span className="material-symbols-outlined animate-spin">progress_activity</span>
        <span className="font-medium">載入中...</span>
      </div>
    </div>
  )

  const whisperServerIdleOptions: { value: WhisperServerIdleTimeoutMinutes; label: string }[] = [
    { value: 15, label: '15 分鐘' },
    { value: 30, label: '30 分鐘' },
    { value: 60, label: '1 小時' },
    { value: 120, label: '2 小時' },
    { value: 180, label: '3 小時' }
  ]

  const formatModelSize = (bytes: number | null): string => {
    if (!bytes || bytes <= 0) return '-'
    const megabytes = bytes / (1024 * 1024)
    if (megabytes >= 1024) return `${(megabytes / 1024).toFixed(2)} GB`
    return `${megabytes.toFixed(1)} MB`
  }

  const handleComputeTypeToggle = async (enabled: boolean) => {
    const nextValue = enabled ? 'cuda' : 'cpu'
    await updateSetting('whisperComputeType', nextValue)
    await refreshComputeDiagnostics()

    if (window.api.platform === 'win32') {
      const confirmed = window.confirm(
        enabled
          ? '已切換為 GPU 模式。要現在重新啟動 VoiceTypeLocal 套用 CUDA 設定嗎？'
          : '已切換為 CPU 模式。要現在重新啟動 VoiceTypeLocal 套用設定嗎？'
      )

      if (confirmed) {
        await window.api.restartApp()
        return
      }

      toast('設定已儲存；如遇到載入中的模型或 binary 狀態不一致，重啟程式即可套用。', 'info')
      return
    }

    toast(
      enabled
        ? '已切換為 GPU 優先模式，Whisper Server 與本地 LLM 會重新載入。'
        : '已切換為 CPU 模式，Whisper Server 與本地 LLM 會重新載入。',
      'success'
    )
  }

  return (
    <div className="flex-1 max-w-[1000px] mx-auto w-full px-6 py-10">
      {/* Header */}
      <div className="flex flex-col gap-2 mb-8">
        <h1 className="text-slate-900 text-4xl font-black leading-tight tracking-tight">VoiceTypeLocal 設定</h1>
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
            description="登入系統時自動啟動 VoiceTypeLocal"
            checked={settings.launchAtLogin}
            onChange={v => updateSetting('launchAtLogin', v)}
          />
        </div>
      )}

      {tab === 'asr' && (
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-4">
            <div className="flex flex-col gap-1">
              <h3 className="text-slate-900 text-lg font-bold">本地 Whisper</h3>
              <p className="text-slate-500 text-sm">使用本機 Whisper 模型進行語音辨識，不送雲端。</p>
            </div>
            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold text-slate-700">Whisper 模型（僅已下載）</label>
              <select
                value={selectedModelValue}
                disabled={downloadedModels.length === 0}
                onChange={e => updateSetting('whisperModel', e.target.value as WhisperModelName)}
                className="w-full bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5 text-slate-900 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all disabled:opacity-60"
              >
                {downloadedModels.length === 0 && (
                  <option value="">尚未下載任何模型，請先到「模型管理」下載</option>
                )}
                {downloadedModels.map(model => (
                  <option key={model.name} value={model.name}>
                    {model.label} - {model.hint}
                  </option>
                ))}
              </select>
              {modelStatus && !modelStatus.selectedModelDownloaded && (
                <p className="text-xs text-amber-600">目前選擇模型不在已下載清單，請先下載或改選。</p>
              )}
            </div>
            <ToggleCard
              icon="dns"
              label="使用 Whisper Server"
              description="保持模型常駐記憶體，提升連續使用速度"
              checked={settings.useWhisperServer}
              onChange={v => updateSetting('useWhisperServer', v)}
            />
            <ToggleCard
              icon="bolt"
              label="本地 AI GPU 加速"
              description="Windows 上切換後可直接重啟程式套用；NVIDIA 用 CUDA，其他機器可切回 CPU。"
              checked={settings.whisperComputeType === 'cuda'}
              onChange={handleComputeTypeToggle}
            />
            <p className="text-[11px] text-slate-400 -mt-2 ml-1">
              僅限 Windows + NVIDIA GPU（GTX 1060 以上）+ CUDA Toolkit。不支援時會自動退回 CPU。
            </p>
            {window.api.platform === 'win32' && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-4 space-y-3">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-sm font-bold text-slate-900">CUDA 狀態診斷</p>
                    <p className="text-xs text-slate-500">
                      檢查目前設定下 Whisper 與本地 LLM 會不會真的使用 GPU。
                    </p>
                  </div>
                  <button
                    onClick={() => void refreshComputeDiagnostics(true)}
                    disabled={isComputeDiagnosticsLoading}
                    className="px-4 py-2 bg-slate-100 text-slate-700 font-bold rounded-lg hover:bg-slate-200 transition-colors text-sm border border-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    {isComputeDiagnosticsLoading ? '檢查中...' : '檢查 CUDA 狀態'}
                  </button>
                </div>

                {computeDiagnostics && (
                  <>
                    <div className={`rounded-lg px-3 py-2 text-sm font-semibold border ${
                      computeDiagnostics.cudaLikelyActive
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border-amber-200'
                    }`}>
                      {computeDiagnostics.summary}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      <div className="rounded-lg bg-white border border-slate-200 px-3 py-3 space-y-1">
                        <p className="font-bold text-slate-800">系統</p>
                        <p className="text-slate-600">
                          NVIDIA driver：{computeDiagnostics.nvidiaDriverPresent ? '已偵測到' : '未偵測到'}
                        </p>
                        <p className="text-slate-600">
                          目前設定：{computeDiagnostics.requestedComputeType.toUpperCase()}
                        </p>
                        <p className="text-slate-600">
                          套用狀態：{computeDiagnostics.needsReload ? '需要重啟或重載 AI 引擎' : '已套用'}
                        </p>
                      </div>

                      <div className="rounded-lg bg-white border border-slate-200 px-3 py-3 space-y-1">
                        <p className="font-bold text-slate-800">Whisper</p>
                        <p className="text-slate-600">
                          CLI：{computeDiagnostics.whisper.mainEffectiveComputeType.toUpperCase()} ({computeDiagnostics.whisper.mainBinaryVariant})
                        </p>
                        <p className="text-slate-600">
                          Server：{computeDiagnostics.whisper.serverEffectiveComputeType.toUpperCase()} ({computeDiagnostics.whisper.serverBinaryVariant})
                        </p>
                        <p className="text-slate-600">
                          執行中：{computeDiagnostics.whisper.runtime.active
                            ? computeDiagnostics.whisper.runtime.effectiveComputeType?.toUpperCase() ?? '未知'
                            : '尚未啟動 Whisper Server'}
                        </p>
                      </div>

                      <div className="rounded-lg bg-white border border-slate-200 px-3 py-3 space-y-1">
                        <p className="font-bold text-slate-800">本地 LLM</p>
                        <p className="text-slate-600">
                          模型：{computeDiagnostics.localLlm.modelDownloaded ? '已下載' : '未下載'}
                        </p>
                        <p className="text-slate-600">
                          目前 build：{computeDiagnostics.localLlm.lastBuildGpu?.toUpperCase() ?? '未知'}
                        </p>
                        <p className="text-slate-600">
                          build 是否符合：{computeDiagnostics.localLlm.buildMatchesRequested ? '是' : '否'}
                        </p>
                        <p className="text-slate-600">
                          執行中：{computeDiagnostics.localLlm.runtime.loaded
                            ? computeDiagnostics.localLlm.runtime.effectiveComputeType?.toUpperCase() ?? '未知'
                            : '尚未載入'}
                        </p>
                      </div>

                      <div className="rounded-lg bg-white border border-slate-200 px-3 py-3 space-y-1">
                        <p className="font-bold text-slate-800">實際路徑</p>
                        <p className="text-slate-600 break-all">
                          Whisper CLI：{computeDiagnostics.whisper.mainBinaryPath}
                        </p>
                        <p className="text-slate-600 break-all">
                          Whisper Server：{computeDiagnostics.whisper.serverBinaryPath}
                        </p>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
            <ToggleCard
              icon="bedtime"
              label="閒置自動待機"
              description="長時間未使用時，自動關閉 Server 降低系統負擔"
              checked={settings.whisperServerAutoStandby}
              onChange={v => updateSetting('whisperServerAutoStandby', v)}
            />
            <div className="flex flex-col gap-2">
              <label className="text-sm font-semibold text-slate-700">閒置待機時間</label>
              <select
                value={settings.whisperServerIdleTimeoutMinutes}
                disabled={!settings.whisperServerAutoStandby}
                onChange={e => updateSetting(
                  'whisperServerIdleTimeoutMinutes',
                  Number(e.target.value) as WhisperServerIdleTimeoutMinutes
                )}
                className="w-full bg-slate-50 border border-slate-200 rounded-lg px-4 py-2.5 text-slate-900 focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all disabled:opacity-60"
              >
                {whisperServerIdleOptions.map(option => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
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
            <div className="mb-6 flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="flex items-center gap-2 min-w-0">
                <span className="material-symbols-outlined text-base text-slate-500 shrink-0">model_training</span>
                <p className="text-sm text-slate-700">
                  本地 LLM 模型管理已移至「模型管理」分頁
                </p>
              </div>
              <button
                onClick={() => setTab('models')}
                className="shrink-0 px-3 py-1.5 text-xs font-bold rounded-lg border border-slate-300 text-slate-700 hover:bg-white cursor-pointer"
              >
                前往模型管理
              </button>
            </div>

            {/* Feature Toggles Grid */}
            <div className={`grid grid-cols-1 md:grid-cols-2 gap-4 mb-6 ${settings.isCustomPromptMode ? 'opacity-40 pointer-events-none' : ''}`}>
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
            <div className={`rounded-xl border border-slate-200 bg-white p-6 shadow-sm ${settings.isCustomPromptMode ? 'opacity-40 pointer-events-none' : ''}`}>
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

          {/* Custom Prompt Mode */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-3">
                <div className="p-2 bg-amber-100 rounded-lg text-amber-600">
                  <span className="material-symbols-outlined">edit_note</span>
                </div>
                <div>
                  <h3 className="text-slate-900 text-lg font-bold">自訂 Prompt 模式</h3>
                  <p className="text-slate-500 text-sm">啟用後將忽略上方所有校正設定，改用自訂 Prompt 直接與模型對話。</p>
                </div>
              </div>
              <label className="relative inline-flex items-center cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  className="sr-only peer"
                  checked={settings.isCustomPromptMode}
                  onChange={e => {
                    const enabling = e.target.checked
                    updateSetting('isCustomPromptMode', enabling)
                    if (enabling && settings.customPromptPresets.length === 0) {
                      const id = crypto.randomUUID()
                      const newPreset: CustomPromptPreset = {
                        id,
                        name: 'Prompt 1',
                        prompt: ''
                      }
                      updateSetting('customPromptPresets', [newPreset])
                      updateSetting('activeCustomPromptPresetId', id)
                    }
                  }}
                />
                <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-primary" />
              </label>
            </div>
            {settings.isCustomPromptMode && (
              <div className="mt-4 space-y-4">
                {/* Preset tab bar */}
                <div className="flex flex-wrap items-center gap-2">
                  {settings.customPromptPresets.map(preset => (
                    <button
                      key={preset.id}
                      onClick={() => updateSetting('activeCustomPromptPresetId', preset.id)}
                      className={`px-3 py-1.5 text-sm font-bold rounded-lg border transition-all cursor-pointer ${
                        preset.id === settings.activeCustomPromptPresetId
                          ? 'bg-primary text-white border-primary shadow-sm'
                          : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {preset.name}
                    </button>
                  ))}
                  <button
                    onClick={() => {
                      const id = crypto.randomUUID()
                      const newPreset: CustomPromptPreset = {
                        id,
                        name: `Prompt ${settings.customPromptPresets.length + 1}`,
                        prompt: ''
                      }
                      updateSetting('customPromptPresets', [...settings.customPromptPresets, newPreset])
                      updateSetting('activeCustomPromptPresetId', id)
                    }}
                    className="px-3 py-1.5 text-sm font-bold rounded-lg border border-dashed border-slate-300 text-slate-400 hover:text-slate-600 hover:border-slate-400 transition-all cursor-pointer"
                  >
                    + 新增
                  </button>
                </div>

                {/* Active preset editor */}
                {(() => {
                  const active = settings.customPromptPresets.find(
                    p => p.id === settings.activeCustomPromptPresetId
                  )
                  if (!active) return null

                  const updateActivePreset = (patch: Partial<CustomPromptPreset>) => {
                    updateSetting(
                      'customPromptPresets',
                      settings.customPromptPresets.map(p =>
                        p.id === active.id ? { ...p, ...patch } : p
                      )
                    )
                  }

                  return (
                    <>
                      <div className="flex items-center gap-3">
                        <label className="text-sm font-semibold text-slate-700 shrink-0">名稱</label>
                        <IMEInput
                          type="text"
                          className="flex-1 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
                          value={active.name}
                          onChange={(v: string) => updateActivePreset({ name: v })}
                        />
                        {settings.customPromptPresets.length > 1 && (
                          <button
                            onClick={() => {
                              const remaining = settings.customPromptPresets.filter(p => p.id !== active.id)
                              updateSetting('customPromptPresets', remaining)
                              updateSetting('activeCustomPromptPresetId', remaining[0].id)
                            }}
                            className="px-3 py-2 text-sm font-bold rounded-lg border border-red-200 text-red-500 hover:bg-red-50 transition-all cursor-pointer"
                          >
                            刪除
                          </button>
                        )}
                      </div>
                      <div>
                        <p className="text-xs text-slate-400 mb-2">語音辨識的原始文字會自動附加在 Prompt 最後，格式為：原始文字：「...」</p>
                        <IMEInput
                          as="textarea"
                          className="w-full h-48 p-3 rounded-lg border border-slate-200 bg-slate-50 text-sm text-slate-700 resize-y focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
                          placeholder="在此輸入您的自訂 Prompt..."
                          value={active.prompt}
                          onChange={(v: string) => updateActivePreset({ prompt: v })}
                        />
                      </div>
                    </>
                  )
                })()}
              </div>
            )}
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

      {tab === 'models' && (
        <div className="space-y-8">
          <section className="space-y-3">
            <div>
              <h3 className="text-base font-extrabold text-slate-900">語音辨識模型</h3>
              <p className="text-xs text-slate-500">用於即時錄音轉文字與檔案轉錄。</p>
            </div>
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between mb-4">
              <div>
                <p className="text-xs text-slate-500 break-all">
                  目錄：{modelStatus?.modelDirectory ?? '(讀取中...)'}
                </p>
              </div>
              <button
                onClick={handleRefreshModels}
                disabled={isModelActionPending}
                className="px-4 py-2 bg-slate-100 text-slate-700 font-bold rounded-lg hover:bg-slate-200 transition-colors text-sm border border-slate-200 cursor-pointer disabled:opacity-50"
              >
                重新整理
              </button>
            </div>

            <p className="text-xs text-slate-500 mb-3">
              只需保留適合自己的模型即可，不需要的模型可以刪除以節省磁碟空間。
            </p>

            <div className="space-y-3">
              {WHISPER_MODELS.map(model => {
                const status = modelStatusByName.get(model.name)
                const downloading = modelActionType === 'download' && modelActionTarget === model.name
                const deleting = modelActionType === 'delete' && modelActionTarget === model.name
                const downloaded = Boolean(status?.downloaded)
                const progress = modelProgressByName[model.name] ?? 0

                const estimatedSize = model.sizeMB >= 1024
                  ? `~${(model.sizeMB / 1024).toFixed(1)} GB`
                  : `~${model.sizeMB} MB`

                return (
                  <div key={model.name} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-4">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="font-bold text-slate-900">{model.label}</p>
                          <span className="text-[10px] px-2 py-0.5 rounded-full font-bold bg-slate-200 text-slate-600">
                            {downloaded ? formatModelSize(status?.bytes ?? null) : estimatedSize}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 mt-1">{model.hint}</p>
                        <p className="text-[11px] text-slate-400 mt-1">
                          <span className="material-symbols-outlined text-[13px] align-middle mr-0.5">person</span>
                          {model.recommendFor}
                        </p>
                        <p className="text-[10px] text-slate-400 mt-0.5">{model.fileName}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold tracking-wider border ${
                          downloaded
                            ? 'bg-emerald-50 text-emerald-600 border-emerald-200'
                            : 'bg-slate-100 text-slate-500 border-slate-200'
                        }`}>
                          {downloaded ? '已下載' : '未下載'}
                        </span>
                        {!downloaded && (
                          <button
                            onClick={() => handleDownloadModel(model.name)}
                            disabled={isModelActionPending}
                            className="px-4 py-2 bg-primary text-white font-bold rounded-lg hover:brightness-110 transition-all text-sm cursor-pointer disabled:opacity-50"
                          >
                            {downloading ? '下載中...' : '下載'}
                          </button>
                        )}
                        {downloaded && (
                          <button
                            onClick={() => handleDeleteModel(model.name)}
                            disabled={isModelActionPending}
                            className="px-4 py-2 bg-red-50 text-red-600 font-bold rounded-lg hover:bg-red-100 transition-colors text-sm border border-red-200 cursor-pointer disabled:opacity-50"
                          >
                            {deleting ? '刪除中...' : '刪除'}
                          </button>
                        )}
                      </div>
                    </div>
                    {downloading && (
                      <div className="mt-3">
                        <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-primary transition-all"
                            style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
                          ></div>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-1">{Math.round(progress)}%</p>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
          </section>

          <section className="space-y-3">
            <div>
              <h3 className="text-base font-extrabold text-slate-900">LLM 修正模型</h3>
              <p className="text-xs text-slate-500">用於文字修正、加標點、移除贅字（可在「LLM 修正」分頁啟用 / 停用）。</p>
            </div>
            <LocalModelPanel />
          </section>

          <section className="space-y-3">
            <div>
              <h3 className="text-base font-extrabold text-slate-900">檔案轉錄模型</h3>
              <p className="text-xs text-slate-500">為檔案轉錄提供精準時間戳對齊（沒下載則使用 Whisper 的預估時間）。</p>
            </div>
            <AlignmentModelPanel />
          </section>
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

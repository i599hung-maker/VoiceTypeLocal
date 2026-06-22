# Changelog

## [Unreleased] - 2026-04-27 02:00

### Added（新增）
- 新增 **Live Transcribe 即時轉錄**：連續麥克風串流 → 近即時文字，使用 Silero VAD 偵測語音邊界、disjoint-window StreamingScheduler 批次送往 whisper server
  - 語言提示選項：`auto` / `zh` / `en`（避免中文鎖定導致英文被幻覺為中文的問題）
  - 停止時可選跑 Gemma LLM 修正再存入歷史
  - 新增 Silero VAD 模型（ggml v5.1.2 + ONNX 雙後端）
- 新增 resampler（PCM → 16 kHz WAV for whisper）
- 新增測試：resampler、StreamingScheduler、Silero sanity check

### Changed（變更）
- `TranscriptionRecord` 新增 `kind` 欄位（`push-to-talk` | `live`）以區分來源
- Sidebar 新增 Live Transcribe 入口

## [Unreleased] - 2026-04-24 15:40

### Added（新增）
- 新增「檔案轉錄」功能（sidebar 新頁面）：上傳 mp3 / m4a / wav / flac / mp4 / mov 等音訊或影片檔，自動產生帶時間戳記的逐字稿
  - 三種檢視模式：**逐句時間**（每句一行含 `[HH:MM:SS]`）、**段落時間**（附段落起始時間）、**純段落**
  - 匯出格式：`.txt` / `.srt` / `.md`（SRT 可直接用於剪片/字幕工具）
  - 事後套用 LLM 修正：已轉好的逐字稿可一鍵跑本地 Gemma 4 E4B 修正，不用重跑音訊辨識
  - 獨立的「過往轉錄」記錄區（與麥克風即時辨識歷史分開），上限 50 筆
  - 處理時間統計：抽取音軌 / 語音辨識 / LLM 修正 / 總處理時間，hover badge 顯示細項
  - 切頁後可還原進行中的 job（hover 過往轉錄列表也會顯示 timing popup）
- 內建 `ffmpeg-static` binary 用於音訊/影片格式解碼（打包後 asarUnpack）

### Changed（變更）
- `build:whisper` 除了 server 也會編譯 `main` CLI（file transcription 用 `main -oj` 取得 segments 時間戳）
- 檔案轉錄 whisper 參數新增 `-ml 40 -sow`：每段字幕限制約 40 字並按詞邊界切分，直接產生剪片可用的 SRT

### Fixed（修正）
- 移除先前短暫啟用但無效的 whisper server `verbose_json` 路徑：bundled whisper.cpp server 只回純文字，改走 CLI 路徑才能拿到 segment-level 時間戳

## [Unreleased] - 2026-04-23 18:03

### Fixed（修正）
- 修正打包後 app 顯示「找不到 whisper.cpp server 執行檔」：
  - `pack:mac` 新增 `build:whisper` 前置步驟，自動 `make server` 編譯 whisper.cpp binary
  - `electron-builder.yml` 的 `asarUnpack` 加入 `node_modules/whisper-node/**`，讓 native binary 可從 asar 外部執行

## [Unreleased] - 2026-04-23 17:57

### Snapshot（現況）
- VoiceTypeLocal：本地語音輸入助手，appId `com.voicetypelocal.app`
- ASR：本地 Whisper (base / small / medium / large-v3-turbo)，支援 whisper-server 常駐模式與 idle 自動 standby
- LLM 校正：本地 node-llama-cpp 推論，使用 Gemma 4 E4B (Q8_0) 模型
- 自訂 Prompt presets：多組切換、新增、改名、刪除
- 本地模型管理面板（LocalModelPanel）：偵測 / 下載模型檔
- 打包：electron-builder，`asarUnpack` 已設定 node-llama-cpp native binding
- macOS 產物：`dist/VoiceTypeLocal-1.0.0-arm64.dmg`（約 180 MB，ad-hoc 簽章）

## [Unreleased] - 2026-04-10 17:50

### Changed（變更）
- 升級 Gemma 3 模型至 Gemma 4（gemma-4-31b-it、gemma-4-26b-a4b-it）
- 新增 Gemma 4 thinking mode 支援，自動跳過 thought parts 取得最終回應
- 重構 generationConfig 與 isGemma 判斷邏輯至共用範圍，減少重複程式碼
- 新增 store migration 自動將舊版 Gemma 3 model ID 轉換為 Gemma 4

## [Unreleased] - 2026-03-03 22:30

### Fixed（修正）
- 修正自訂 Prompt 模式下無法輸入中文的問題：注音輸入法組字期間 IME composition 被 IPC round-trip 打斷，新增 IMEInput 元件緩衝本地輸入

### Changed（變更）
- Gemini API 測試連線改用當前選定的 LLM 模型，而非寫死 gemini-2.5-flash
- History 記錄新增顯示 LLM 模型名稱 badge

## [Unreleased] - 2026-02-26 21:00

### Added（新增）
- 新增處理階段計時功能（StageTiming），History 顯示 ASR / LLM 各階段耗時與總處理時間
- History 卡片新增處理時間 badge，hover 顯示詳細耗時 tooltip

### Fixed（修正）
- 修正 LLM 優化 prompt injection 問題：語音內容像指令時，LLM 不再誤執行，改用 `<transcription>` 標籤隔離 ASR 原始輸出

## [Unreleased] - 2026-02-24

### Added（新增）
- macOS DMG 內建 SoX 錄音後端（arm64），使用者不需額外安裝 Homebrew SoX
- 新增 `vendor/sox-darwin-arm64/` 目錄，包含 SoX binary 及所有 dylib 依賴

### Changed（變更）
- 更新 electron-builder.yml 加入 macOS SoX extraResources 打包設定
- 更新 recorder.ts macOS 路徑偵測，優先使用 bundled SoX，fallback 到 Homebrew

## [Unreleased] - 2026-02-23 15:00

### Fixed（修正）
- 修正 Windows 找不到 SoX 錄音後端問題，自動偵測 bundled SoX
- 修正 Windows PATH 分隔符錯誤（`;` vs `:`）

### Changed（變更）
- 更新 electron-builder.yml 加入 Windows SoX extraResources 打包設定
- 新增 `vendor/sox-win32/` 目錄供放置 Windows 版 SoX 執行檔

## [Unreleased] - 2026-02-22 19:20

### Changed（變更）
- 優化 macOS 打包流程，改用 hdiutil 直接產生 DMG，跳過 electron-builder 簽章
- 新增 macOS icon.icns 與 tray template icon，修正 tray icon 顯示
- 將 electron 與 electron-builder 移至 devDependencies
- Dashboard 快捷鍵提示改為動態讀取設定中的 triggerHotkey
- 確保 macOS Dock icon 顯示

### Removed（移除）
- 移除 header 通知鈴與使用者頭像（簡化 UI）
- 移除 Sidebar 剩餘配額區塊（尚未實作功能）
- 移除已過時的 RUNTIME-ISSUE.md 文件

## [Unreleased] - 2026-02-22 00:28

### Added（新增）
- 完整 Electron 跨平台架構，從 Swift 原生遷移至 Electron + React + TypeScript
- Dashboard 主頁：大型麥克風按鈕、即時轉錄結果、統計數據顯示
- Settings 設定頁：4 分頁（一般、ASR、LLM 校正、快捷鍵）
- History 歷史紀錄頁：搜尋、分頁、原始/校正文字對照
- PersonalDictionary 個人詞典頁：新增/刪除詞彙，支援發音提示
- StatusOverlay 浮動狀態列：無邊框透明視窗 + 即時音波視覺化
- Sidebar 導航列：頁面切換與配額顯示
- AudioRecorder 錄音模組：跨平台錄音（sox/rec/arecord）+ 自動重取樣
- WhisperManager 轉錄模組：模型自動發現、載入與轉錄
- Gemini LLM 校正：模組化校正系統（標點、贅詞、自我修正、格式化、詞典注入）
- Paster 自動貼上：nut-js 鍵盤模擬 + macOS 輔助使用權限檢查
- IPC 通訊層：20+ 通道處理錄音、轉錄、設定、詞典、歷史等
- Electron 運行環境安全檢查（ELECTRON_RUN_AS_NODE 防護）
- Vitest 測試框架：48 個單元測試全通過
- electron-vite-safe.cjs 安全啟動腳本
- externals.d.ts 外部模組型別宣告

### Changed（變更）
- 遷移至 Tailwind CSS v4 + PostCSS（.js → .cjs 格式）
- electron.vite.config.ts 更新建置設定
- package.json 更新依賴與腳本

### Removed（移除）
- 移除 SilenceDetector 靜音偵測模組（簡化錄音流程）
- 移除舊版 postcss.config.js 與 tailwind.config.js

## [Legacy] - 2026-02-21 02:45

### Changed（變更）
- 升級 Gemini 模型至 2.5 Flash
- API Key 欄位改為 TextField，修正無法貼上的問題
- 改善自我修正 prompt，避免截斷改口後的內容
- 停用 App Sandbox 以確保全域快捷鍵正常運作
- 輔助使用權限提示改為自動偵測授權，無需重啟
- 快捷鍵錄製支援 global monitor，可在其他 App 中錄製
- 錄音完成後自動切回先前使用的 App 再貼上
- 快捷鍵支援 🌐 (Fn) 修飾鍵

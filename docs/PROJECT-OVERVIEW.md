# VoiceTypePro 專案總覽

跨平台 Electron 語音輸入應用，使用 Whisper 語音辨識 + Gemini AI 校正，支援 macOS/Windows。

## 架構

```
src/
├── main/                          # Electron 主程序
│   ├── index.ts                   # App 生命週期、視窗、Tray、快捷鍵
│   ├── ipc.ts                     # IPC 通道處理
│   ├── store.ts                   # 持久化資料管理
│   ├── shortcuts.ts               # 全域快捷鍵
│   ├── paster.ts                  # 剪貼簿 + 鍵盤模擬
│   ├── audio/recorder.ts          # 錄音
│   ├── transcription/whisper.ts   # Whisper 模型
│   ├── llm/gemini.ts              # Gemini API
│   └── llm/prompt.ts              # 校正提示詞建構
├── preload/index.ts               # IPC 橋接
├── renderer/                      # React UI
│   ├── App.tsx                    # 根佈局 + 路由
│   ├── components/                # Dashboard、Settings、History、PersonalDictionary、Sidebar、StatusOverlay
│   ├── hooks/useIPC.ts            # IPC React hooks
│   └── styles/globals.css         # Tailwind + 自訂動畫
├── shared/types.ts                # 共享型別 & IPC 常數
└── tests/                         # 48 個單元測試全通過
```

## 技術棧

| 層級 | 技術 |
|------|------|
| 框架 | Electron 40 + TypeScript ESM |
| 前端 | React 19 + Tailwind CSS 4 |
| 建置 | electron-vite 5 + Vite 7 |
| 測試 | Vitest 4（48/48 通過） |
| 語音 | whisper-node（whisper.cpp） |
| AI 校正 | Google Gemini 2.5 Flash |
| 鍵盤 | nut-js（剪貼簿 + 按鍵模擬） |

## 核心功能

### 1. 語音錄製 & 轉錄

- **檔案**: `src/main/audio/recorder.ts`, `src/main/transcription/whisper.ts`
- 透過系統錄音工具（sox/rec/arecord）錄音
- 以原生取樣率錄製（macOS 48kHz、Windows/Linux 16kHz）
- 自動重取樣至 16kHz 供 Whisper 使用
- 支援中文語音辨識（`-l zh` 參數）

### 2. AI 智慧校正

- **檔案**: `src/main/llm/gemini.ts`, `src/main/llm/prompt.ts`
- 使用 Google Gemini 2.5 Flash API 進行後處理
- 模組化校正系統，可獨立開關：
  - 自動標點（加入中文標點符號）
  - 去贅詞（移除「嗯」、「呃」、「那個」等）
  - 自我修正處理（智慧改述替換）
  - 自動格式化（列表轉結構化格式）
  - 個人詞典注入（優先使用自訂詞彙）
  - 寫作風格選擇（口語/正式/專業）

### 3. 全域快捷鍵 + 自動貼上

- **檔案**: `src/main/shortcuts.ts`, `src/main/paster.ts`
- 註冊全域快捷鍵（預設：Ctrl+/）
- Esc 鍵取消錄音
- 透過 nut-js 鍵盤模擬自動貼上校正文字
- macOS 自動請求輔助使用權限
- 500ms 後自動還原剪貼簿

### 4. 持久化資料管理

- **檔案**: `src/main/store.ts`
- 使用 electron-store（JSON 格式）儲存
- 三大資料類別：
  - **設定**: API 金鑰、模型選擇、快捷鍵綁定、浮動視窗開關
  - **詞典**: 自訂詞彙（含發音提示與備註，UUID 識別）
  - **歷史**: 錄音紀錄（原始/校正文字、時間戳、時長，最多 200 筆）

### 5. 浮動狀態列

- **檔案**: `src/renderer/components/StatusOverlay.tsx`
- 無邊框透明浮動視窗
- 顯示錄音狀態 + 即時音量視覺化（7 條音波）
- 位於螢幕底部中央
- 互動按鈕：取消（Esc）與確認（✓）
- 最上層顯示，非懸停時忽略滑鼠事件

### 6. 主要 UI 元件

| 元件 | 說明 |
|------|------|
| **Dashboard** | 大型麥克風按鈕（40×40 em，動態光暈）、即時轉錄結果（原始 vs. 校正）、統計數據 |
| **Settings** | 4 分頁：一般、ASR（Whisper）、LLM 校正、快捷鍵 |
| **History** | 可搜尋的歷史紀錄表格，原始/校正文字對照，支援分頁與刪除 |
| **PersonalDictionary** | 詞彙新增表單（含發音提示與備註），可搜尋、分頁、刪除 |
| **Sidebar** | 頁面導航 + 配額指示器 |
| **StatusOverlay** | 浮動玻璃態視窗 + 即時音波動畫 |

## IPC 通訊通道

| 通道 | 方向 | 用途 |
|------|------|------|
| `store:get-settings` | ← | 取得所有設定 |
| `store:set-setting` | → | 更新單一設定 |
| `dict:get-all` | ← | 取得所有詞典條目 |
| `dict:add` / `dict:update` / `dict:delete` | ↔ | 詞典 CRUD |
| `history:get-all` / `history:delete` / `history:clear-all` | ↔ | 歷史紀錄 CRUD |
| `recording:start` / `recording:stop` / `recording:cancel` | → | 錄音生命週期 |
| `recording:status` | ← | 廣播錄音狀態（idle/recording/processing） |
| `recording:audio-level` | ← | 即時音量數據供浮動視窗視覺化 |
| `transcription:started` / `transcription:result` / `transcription:error` | ← | 轉錄事件 |
| `model:status` / `model:download` / `model:progress` | ↔ | Whisper 模型管理 |
| `app:info` | ← | 取得 App 版本與平台資訊 |
| `overlay:mouse-enter` / `overlay:mouse-leave` | → | 浮動視窗滑鼠事件轉發 |

## 資料模型

### AppSettingsData

```typescript
{
  geminiApiKey: string
  isLLMCorrectionEnabled: boolean
  autoPunctuation: boolean
  removeFillerWords: boolean
  autoCorrectSelf: boolean
  autoFormatting: boolean
  writingStyle: 'casual' | 'formal' | 'professional'
  whisperModel: 'base' | 'small' | 'medium'
  customModelFolder: string
  triggerHotkey: string  // Electron accelerator 格式
  showStatusOverlay: boolean
  launchAtLogin: boolean
}
```

### DictionaryEntry

```typescript
{ id: UUID, term: string, pronunciation: string, note: string }
```

### TranscriptionRecord

```typescript
{ id: UUID, rawText: string, correctedText: string, timestamp: ISO8601, durationSeconds: number }
```

## 錄音工作流程（端對端）

1. **使用者按下快捷鍵**（Ctrl+/）→ ShortcutManager → toggleRecording
2. **錄音開始** → 檢查麥克風權限 → 建立 AudioRecorder → 廣播 `recording` 狀態 → 顯示浮動視窗
3. **使用者說話** → AudioRecorder 計算 RMS → 發送音量事件 → StatusOverlay 視覺化
4. **使用者按下快捷鍵/按鈕或 Esc** → 停止或取消錄音
5. **處理中** → 提取 Float32Array → 載入 Whisper 模型 → 轉錄 → 取得原始文字
6. **LLM 校正**（若啟用）→ 取得詞典 → 建構校正 prompt → 呼叫 Gemini API → 取得校正文字
7. **自動貼上 & 通知** → clipboard.writeText + 模擬 Cmd+V → 儲存歷史 → 廣播結果
8. **UI 更新** → 顯示結果 → 統計數據 → 隱藏浮動視窗

## 建置 & 部署

| 指令 | 說明 |
|------|------|
| `npm run dev` | 開發模式（electron-vite dev server + hot reload） |
| `npm run build` | 正式建置（CJS bundles → `/out`） |
| `npm run pack:mac` | macOS 打包（.dmg） |
| `npm run pack:win` | Windows 打包（NSIS installer） |

### 建置輸出結構

```
out/
├── main/       # 主程序 CJS 模組
├── preload/    # Preload CJS 模組
└── renderer/   # HTML + JS/CSS bundles
```

## 專案統計

- **原始碼檔案**: ~60+
- **程式碼行數**: ~3000+（TypeScript/TSX）
- **React 元件**: 6 個主要元件
- **IPC 通道**: 20+ 個處理方法
- **測試**: 3 個測試檔案，48 個測試
- **支援平台**: macOS（主要）、Windows（次要）

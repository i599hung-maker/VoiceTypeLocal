# VoiceTypePro

跨平台語音輸入助手 — 按下快捷鍵即時錄音，自動轉文字並透過 LLM 智慧優化後貼上。

![Electron](https://img.shields.io/badge/Electron-40-47848F?logo=electron&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-lightgrey)

## 功能特色

- **全域快捷鍵錄音** — 任何應用程式中按下快捷鍵即可開始錄音，完成後自動貼上文字
- **雙語音辨識引擎** — 本地 Whisper（離線）或 OpenAI Whisper API（雲端）
- **LLM 智慧修正** — 透過 Gemini API 自動優化語音轉文字結果
  - 自動標點符號
  - 移除贅字（那個、然後、嗯...）
  - 修正口誤
  - 智慧排版與分段
- **個人詞典** — 自訂專有名詞與發音對照，提升辨識準確度
- **歷史紀錄** — 完整保存每次錄音的原始文本、優化文本與音檔
- **浮動狀態指示** — 螢幕底部膠囊狀 overlay 顯示錄音 / 處理狀態
- **三種寫作風格** — 自然、正式、專業，依場景切換

## 快速開始

### 環境需求

- Node.js 18+
- macOS: 需安裝 [SoX](https://formulae.brew.sh/formula/sox)（`brew install sox`）
- Windows: SoX 已內建於 `vendor/sox-win32/`

### 安裝與開發

```bash
git clone https://github.com/i599hung-maker/VoiceTypePro.git
cd VoiceTypePro
npm install
npm run dev
```

### 打包

```bash
# macOS（產出 .dmg）
npm run pack:mac

# Windows（產出 .exe）
npm run pack:win
```

## 技術架構

```
src/
├── main/                  # Electron 主進程
│   ├── audio/recorder.ts  # SoX 錄音模組
│   ├── llm/               # Gemini LLM 修正
│   ├── transcription/     # Whisper 本地 + OpenAI API
│   ├── ipc.ts             # IPC 通訊與錄音流程控制
│   ├── store.ts           # 設定、詞典、歷史持久化
│   └── index.ts           # 主視窗、overlay、快捷鍵、tray
├── renderer/              # React UI
│   ├── components/        # Dashboard、Settings、History 等
│   ├── hooks/useIPC.ts    # 主進程通訊 hooks
│   └── styles/globals.css # Tailwind + 自訂樣式
├── preload/index.ts       # 安全橋接 API
└── shared/types.ts        # 共用型別與 IPC 頻道定義
```

## License

ISC

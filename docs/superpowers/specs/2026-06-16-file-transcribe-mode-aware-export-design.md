# 檔案逐字稿：依模式輸出（複製／.txt／.md 跟著檢視模式走）

日期：2026-06-16
狀態：設計已確認，待寫實作計畫

## 目標

檔案逐字稿頁面左上有三個檢視模式切換（逐句 / 段落 / 純文字）。目前「複製全文」與「匯出」按鈕都**無視**這個切換，使用者拿不到「段落＋時間段」的文字。

本功能讓**複製全文**、**.txt 匯出**、**.md 匯出**三者都**跟著當下選的檢視模式輸出**，原則是 WYSIWYG —— 輸出的內容就是畫面當下那個模式看到的東西。主要使用情境：把「段落＋時間段」的逐字稿餵給 AI，能快速定位該回去查影片的時間點。

`.srt` 維持現狀（字幕格式，依每句起訖時間，與檢視模式無關）。

## 現況（問題）

檢視模式型別（兩處值完全相同，可共用）：
- `ViewMode` — `src/renderer/components/FileTranscribe.tsx:13`
- `FileTranscribeOutputFormat = 'segment' | 'timestamped' | 'paragraph'` — `src/shared/types.ts:163`

對應：`segment` = 逐句、`timestamped` = 段落（帶時間戳）、`paragraph` = 純文字（無時間戳）。

| 來源 | 現在行為 | 問題 |
|---|---|---|
| 複製全文 `copyAll`（FileTranscribe.tsx:756） | segment → 句子 `\n` 接；其餘 → 段落 `\n\n` 接。**永遠不帶時間戳** | 段落／純文字複製出來一模一樣；拿不到時間段 |
| .txt 匯出 `renderPlainText`（ipc.ts:909） | **永遠**只輸出純段落、無時間 | 完全無視檢視模式 |
| .md 匯出 `renderMarkdown`（ipc.ts:913） | 檔頭 ＋ 每段 `**[時間]**` ＋ 整段 | 固定，無視檢視模式（其值等同「段落」模式） |
| .srt 匯出 `renderSrt`（ipc.ts:922） | 每句起訖 SRT 時碼 | 本功能不更動 |

`formatClock` 目前重複兩份：`FileTranscribe.tsx:1086`（renderer）與 `ipc.ts:929`（main）。

資料結構（`src/shared/types.ts`）：`TranscriptSegment` 與 `TranscriptParagraph` 皆有 `startMs / endMs / text`。`FileTranscriptionRecord` 同時持有 `segments[]` 與 `paragraphs[]`，兩者必定都存在（FileTranscribe.tsx:747–748 註解保證），故輸出時**不需 fallback**。

## 設計

### 純文字輸出（複製全文 ＝ .txt，內容相同）

| 模式 | 格式 |
|---|---|
| 逐句 `segment` | 每句一行 `[HH:MM:SS] 句子`，以 `\n` 連接（時間戳與句子同一行，貼合畫面） |
| 段落 `timestamped` | 每段 `[HH:MM:SS]` 獨立一行＋換行＋整段；段與段之間空一行（`\n\n`） |
| 純文字 `paragraph` | 每段整段、無時間戳，以 `\n\n` 連接（＝現有 .txt 行為） |

範例（段落模式）：
```
[00:00:07]
哈囉，各位同學，我是 Harry，很開心你加入蝦皮孵化器這門課程……（整段）

[00:01:30]
越買越多的賣場形態，從產品關聯性開始……（整段）
```

註：本資料模型中**每個 paragraph 各自有 `startMs`**，因此段落模式會逐段都帶一個 `[時間]`，比使用者原始範例更細緻，且與畫面段落模式一致。

### Markdown 輸出（.md）

永遠保留檔頭與中繼資料，body 跟著模式：

- 檔頭：`# {sourceFileName}`
- 中繼：`> {時長}　·　{建立時間 zh-TW}`

| 模式 | body |
|---|---|
| 逐句 `segment` | 每句 `**[HH:MM:SS]** 句子`，段段之間 `\n\n` |
| 段落 `timestamped` | 每段 `**[HH:MM:SS]**` ＋ 空行 ＋ 整段（**＝現有 .md 行為，不變**） |
| 純文字 `paragraph` | 只有整段、無時間戳（仍保留檔頭/中繼） |

亦即：在預設的段落模式下，`.md` 輸出與現在完全相同（向後相容）。

### 邊界與細節

- WYSIWYG：逐句模式直接用 `record.segments`、段落/純文字用 `record.paragraphs`，與畫面 `items` 的選法一致，不做空陣列 fallback。
- 純文字 body 由 render 函式回傳「已 trim、結尾不含換行」的字串；.txt 檔案匯出時再 `+ '\n'`；複製則直接寫入剪貼簿。
- CJK/Latin 已在分段階段（segment-paragrapher）處理好接合，本功能不重做。

## 架構（方案 A：共用 render 模組）

**單一事實來源**：把產生文字的邏輯集中到 `src/shared/`，讓 renderer（複製）與 main（匯出）共用，保證複製與 .txt 必然一致，並消除重複的 `formatClock`。

### 1. 新增 `src/shared/transcript-render.ts`

匯出：
- `formatClock(ms: number): string` — `HH:MM:SS`（從現有兩份合一）。
- `renderTranscriptText(record: FileTranscriptionRecord, mode: FileTranscribeOutputFormat): string` — 純文字 body（已 trim、無結尾換行），供複製與 .txt 使用。
- `renderTranscriptMarkdown(record: FileTranscriptionRecord, mode: FileTranscribeOutputFormat): string` — 含檔頭/中繼的 markdown 全文。

型別重用既有的 `FileTranscribeOutputFormat`，不新增型別。模組僅依賴 `src/shared/types.ts`，可同時被 main 與 renderer 安全 import。

### 2. `src/main/ipc.ts`

- 匯出 handler（`IPC.FILE_TRANSCRIBE_EXPORT`，ipc.ts:721）新增第三參數 `mode: FileTranscribeOutputFormat`。
- `renderExportContent(record, format, mode)`：
  - `txt` → `renderTranscriptText(record, mode).trim() + '\n'`
  - `md`  → `renderTranscriptMarkdown(record, mode)`
  - `srt` → 維持原 `renderSrt`（不吃 mode）
- 移除本地重複的 `formatClock`、`renderPlainText`、`renderMarkdown`（改用 shared）。`renderSrt` 與 `formatSrtTime` 為 .srt 專用，留在 ipc.ts。

### 3. `src/preload/index.ts:114`

`exportFileTranscription` 簽章新增 `mode`：
```ts
exportFileTranscription: (
  record: FileTranscriptionRecord,
  format: 'txt' | 'srt' | 'md',
  mode: FileTranscribeOutputFormat
): Promise<{ path: string } | null> =>
  ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_EXPORT, record, format, mode),
```
（若另有 `window.api` 型別宣告處，一併更新。）

### 4. `src/renderer/components/FileTranscribe.tsx`

- `copyAll`：改用 `renderTranscriptText(record, effectiveMode)` 寫入剪貼簿。
- `exportAs`：`window.api.exportFileTranscription(record, format, effectiveMode)`。
- 本地 `formatClock`（:1086）改 import shared 版本，移除重複定義（其餘呼叫點維持不變）。

## 不在範圍

- `.srt` 輸出邏輯。
- 逐字稿資料結構、段落分組（segment-paragrapher）。
- 檢視模式的狀態管理與持久化（仍由 `outputFormat` 經 `normalizeViewMode` 初始化、由切換鈕改變）。

## 測試重點

- `renderTranscriptText`：三種模式各自的格式（逐句行內時間戳、段落獨立行時間戳＋空行、純文字無時間戳）；段落模式輸出與使用者範例一致。
- `renderTranscriptMarkdown`：段落模式輸出與「現有 .md」逐字相同（向後相容）；純文字模式不含時間戳但保留檔頭/中繼。
- 複製與 .txt 對同一 record＋同一 mode 產生相同主體內容（.txt 僅多結尾換行）。
- `formatClock` 合一後，各既有呼叫點輸出不變。

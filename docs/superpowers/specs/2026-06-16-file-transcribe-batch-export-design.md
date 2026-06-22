# 過往轉錄：多選批次匯出

日期：2026-06-16
狀態：設計已確認，待寫實作計畫

## 目標

在「檔案轉錄」頁的「過往轉錄」清單，能一次多選多筆記錄，用**統一的模式＋格式**一次匯出成多個檔（每筆各一個檔），存到使用者選定的資料夾。主要情境：把多筆逐字稿一次以「段落 .txt」匯出歸檔。

沿用既有的單檔匯出渲染（共用 `src/shared/transcript-render.ts` 與主程序 `renderExportContent`），不重做格式邏輯。

## 已確認決定

- **輸出形式**：每筆各一個檔（非合併）。選一個資料夾，逐筆寫出 `{來源檔名}.{副檔名}`。
- **多選介面**：「選取」模式切換（不是常駐勾選框）。
- **統一格式**：整批共用一組「模式（逐句/段落/純文字）＋格式（.txt/.srt/.md）」，不逐筆設定。
- **預設**：模式 = 段落（`timestamped`）、格式 = `txt`。

## 現況

- 清單位置：[FileTranscribe.tsx:289-366](src/renderer/components/FileTranscribe.tsx#L289)，`<section>` 標題「過往轉錄」+ `<ul>`；`records` 來自 `useFileTranscriptions()`，每列點擊 `openRecord(r)`，右側有播放/刪除鈕。
- 同檔已有 `IdlePanel` / `QueuePanel` / `ResultView` 子元件慣例（多元件同檔）。
- 單檔匯出：`window.api.exportFileTranscription(record, format, mode)` → 主程序 `FILE_TRANSCRIBE_EXPORT` handler（[ipc.ts:721](src/main/ipc.ts#L721)）`showSaveDialog` + `renderExportContent(record, format, mode)` + `writeFile`。
- 既有 import：ipc.ts 已有 `writeFile`（fs/promises）、`basename, extname`（path）、`dialog.showOpenDialog` 用法、`getMainWindow()`。IPC 常數在 `src/shared/types.ts` 的 `export const IPC = { ... }`。

## 設計

### 選取模式 UX（RecordList 子元件）

把「過往轉錄」section 抽成同檔的 `RecordList` 子元件，內部持有 `selectMode: boolean` 與 `selectedIds: Set<string>`。

- **一般模式**（現狀）：列點擊開啟詳情；右側播放/刪除鈕；標題列右側多一顆 **選取** 鈕（`records.length > 0` 才顯示）。
- **選取模式**：
  - 標題列改為：`取消`　`全選 / 全不選`　`已選 N 筆`。
  - 每列左側出現 checkbox；**點整列 = 勾選/取消**（不開啟詳情）；播放/刪除鈕在選取模式隱藏。
  - 出現**批次動作列**（`sticky top-0 z-30` 固定於清單上緣，與詳情頁置頂偏好一致）：
    - 模式切換：`逐句 / 段落 / 純文字`
    - 格式切換：`.txt / .srt / .md`
    - `批次匯出 (N)` 主按鈕（N=0 時禁用）
    - 預設值：段落 + .txt
  - 退出選取模式（按「取消」或匯出完成）→ 清空選取、恢復一般模式。

### 匯出流程

1. 按 `批次匯出 (N)` → 呼叫 `window.api.exportFileTranscriptionsBatch(selectedRecords, format, mode)`。
2. 主程序跳**一次** `showOpenDialog`（`properties: ['openDirectory', 'createDirectory']`，title「選擇匯出資料夾」）。
3. 取消 → 回傳 `null`，renderer 不動作。
4. 選定資料夾 → 逐筆：
   - `content = renderExportContent(record, format, mode)`（重用既有函式）。
   - 檔名 = `buildExportFileName(record.sourceFileName, format)`，經**批內去重**（見下）。
   - `writeFile(join(dir, name), content, 'utf8')`；單筆失敗則計入 `failed`、繼續其餘（不整批中斷）。
5. 回傳 `{ dir, total, written, failed }`。
6. renderer toast：
   - 全成功：`已匯出 {written} 個檔到 {dir}`（success）。
   - 有失敗：`已匯出 {written} 個、{failed} 個失敗`（error/warning）。
   - 成功後退出選取模式。

### 檔名去重（純函式，可測）

`dedupeFileNames(names: string[]): string[]`：依序處理，維護已用名稱集合，**以小寫比對**（macOS 檔案系統大小寫不敏感，避免 `A.txt`/`a.txt` 互蓋）。若某檔名已用過，改為 `{stem} (2).{ext}`、`{stem} (3).{ext}`…直到不衝突。保留輸入順序。
- 例：`['a.txt','a.txt','b.txt','a.txt']` → `['a.txt','a (2).txt','b.txt','a (3).txt']`。
- `.srt` 不吃模式（永遠每句起訖時間），與單檔一致。

## 架構（方案 A：新增批次 IPC）

主程序負責資料夾選擇與寫檔、重用既有渲染；renderer 負責選取狀態與動作列。與現有單檔匯出最一致、新增面最小。

**改動檔案**
1. **`src/shared/types.ts`** — `IPC` 物件新增 `FILE_TRANSCRIBE_EXPORT_BATCH: 'file-transcribe:export-batch'`。
2. **`src/main/ipc.ts`**
   - `path` import 補 `join`。
   - 新增純函式 `dedupeFileNames(names: string[]): string[]`（export 供測試）。
   - 新增 handler `FILE_TRANSCRIBE_EXPORT_BATCH`：`(records, format, mode)` → `showOpenDialog` 選資料夾 → 用 `buildExportFileName` + `dedupeFileNames` 算檔名 → 迴圈 `renderExportContent` + `writeFile`，累計 `written/failed` → 回傳 `{ dir, total, written, failed } | null`。
3. **`src/preload/index.ts`** — 加 `exportFileTranscriptionsBatch(records: FileTranscriptionRecord[], format: 'txt'|'srt'|'md', mode: FileTranscribeOutputFormat): Promise<{ dir: string; total: number; written: number; failed: number } | null>`。
4. **`src/renderer/components/FileTranscribe.tsx`** — 抽出 `RecordList` 子元件（取代目前 289-366 的 inline section）：選取狀態、選取模式 UI、批次動作列、呼叫批次 IPC。`FileTranscribe` 主元件改為 `<RecordList records={records} onOpen={openRecord} onPlay={playAudio} onRemove={remove} playingId={playingId} />`。
5. **新增測試** `tests/main/batch-export-filename.test.ts` — `dedupeFileNames` 的去重與順序保留。

**不改**：單檔匯出、資料結構、共用 render 模組、段落分組。

## 邊界與錯誤處理

- 0 筆選取：`批次匯出` 禁用。
- 資料夾對話框取消：回傳 `null`，無副作用。
- 同名來源檔：批內去重加序號。
- 單筆寫檔失敗（權限/IO）：計入 `failed`、繼續，最後一次回報。
- 記錄數上限 200（既有 store 限制），全選最多 200 筆，可接受。
- `.srt` 忽略模式選擇。

## 測試重點

- `dedupeFileNames`：無衝突原樣返回；多重同名遞增加序號；不同副檔名不互相衝突；保留順序。
- （手動 dev）選取模式進出、全選/全不選、批次匯出三種格式到資料夾、檔名去重、取消對話框、toast 訊息。

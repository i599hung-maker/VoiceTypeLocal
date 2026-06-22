# Past-Transcriptions Batch Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the「過往轉錄」list, add a「選取」mode to multi-select records and batch-export them — one chosen mode+format for all — as one file per record into a chosen folder.

**Architecture:** New batch IPC `exportFileTranscriptionsBatch(records, format, mode)`: main process shows one folder dialog, then loops `renderExportContent` (reused from single export) + `writeFile`, with in-batch filename dedup. Renderer extracts the past-transcriptions section into a `RecordList` sub-component (same-file convention as IdlePanel/QueuePanel/ResultView) that owns select state and the batch action bar.

**Tech Stack:** TypeScript, Electron (electron-vite), React renderer, Vitest.

Spec: `docs/superpowers/specs/2026-06-16-file-transcribe-batch-export-design.md`

## Global Constraints

- Reuse `renderExportContent(record, format, mode)` (ipc.ts) and the shared `src/shared/transcript-render.ts` — do NOT duplicate format logic.
- Pure filename logic lives in its own electron-free module so vitest can import it (importing `ipc.ts` pulls in electron and breaks tests).
- Defaults for the batch bar: mode = `timestamped` (段落), format = `txt`.
- `.srt` ignores mode (per-segment timecodes), same as single export.
- Append this trailer to every commit message (blank line before it):
  `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`
- Typecheck: `npx tsc --noEmit -p tsconfig.node.json` (4 pre-existing errors in store.ts / whisper-server.ts / whisper.ts are unrelated — do not introduce new ones) and `npx tsc --noEmit -p tsconfig.web.json` (must be clean). Tests: `npm run test`.

---

## Task 1: `dedupeFileNames` pure module (TDD)

**Files:**
- Create: `src/main/export-filenames.ts`
- Test: `tests/main/batch-export-filename.test.ts`

**Interfaces:**
- Produces: `dedupeFileNames(names: string[]): string[]` — returns same-length, same-order array with case-insensitive duplicate filenames disambiguated by ` (2)`, ` (3)`, … inserted before the extension.

- [ ] **Step 1: Write the failing test**

Create `tests/main/batch-export-filename.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { dedupeFileNames } from '../../src/main/export-filenames'

describe('dedupeFileNames', () => {
  it('returns unique names unchanged, preserving order', () => {
    expect(dedupeFileNames(['a.txt', 'b.txt', 'c.txt'])).toEqual(['a.txt', 'b.txt', 'c.txt'])
  })
  it('disambiguates duplicates before the extension', () => {
    expect(dedupeFileNames(['a.txt', 'a.txt'])).toEqual(['a.txt', 'a (2).txt'])
  })
  it('increments across three or more collisions in order', () => {
    expect(dedupeFileNames(['a.txt', 'a.txt', 'b.txt', 'a.txt'])).toEqual([
      'a.txt', 'a (2).txt', 'b.txt', 'a (3).txt'
    ])
  })
  it('does not collide across different extensions', () => {
    expect(dedupeFileNames(['a.txt', 'a.srt', 'a.md'])).toEqual(['a.txt', 'a.srt', 'a.md'])
  })
  it('treats case-insensitively (macOS filesystem)', () => {
    expect(dedupeFileNames(['A.txt', 'a.txt'])).toEqual(['A.txt', 'a (2).txt'])
  })
  it('handles names without an extension', () => {
    expect(dedupeFileNames(['a', 'a'])).toEqual(['a', 'a (2)'])
  })
  it('returns empty for empty input', () => {
    expect(dedupeFileNames([])).toEqual([])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/main/batch-export-filename.test.ts`
Expected: FAIL — cannot resolve `../../src/main/export-filenames`.

- [ ] **Step 3: Write the implementation**

Create `src/main/export-filenames.ts`:

```ts
/**
 * Disambiguate duplicate filenames within a single batch by inserting
 * ` (2)`, ` (3)`, … before the extension. Case-insensitive (macOS FS is
 * case-insensitive, so `A.txt` and `a.txt` would otherwise overwrite).
 * Order is preserved; the returned array has the same length as the input.
 */
export function dedupeFileNames(names: string[]): string[] {
  const used = new Set<string>()
  return names.map(name => {
    if (!used.has(name.toLowerCase())) {
      used.add(name.toLowerCase())
      return name
    }
    const dot = name.lastIndexOf('.')
    const stem = dot === -1 ? name : name.slice(0, dot)
    const ext = dot === -1 ? '' : name.slice(dot)
    let n = 2
    let candidate = `${stem} (${n})${ext}`
    while (used.has(candidate.toLowerCase())) {
      n++
      candidate = `${stem} (${n})${ext}`
    }
    used.add(candidate.toLowerCase())
    return candidate
  })
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/main/batch-export-filename.test.ts`
Expected: PASS (7 assertions).

- [ ] **Step 5: Commit**

```bash
git add src/main/export-filenames.ts tests/main/batch-export-filename.test.ts
git commit -m "feat: filename dedup helper for batch export"
```

---

## Task 2: Batch export IPC (types + main handler + preload)

**Files:**
- Modify: `src/shared/types.ts` (the `IPC` object, after line 452)
- Modify: `src/main/ipc.ts` (path import line 4; add import; add handler after the single-export handler ~740)
- Modify: `src/preload/index.ts` (after `exportFileTranscription`, ~line 118)

**Interfaces:**
- Consumes: `dedupeFileNames` (Task 1); existing `renderExportContent`, `buildExportFileName`, `getMainWindow`, `dialog`, `writeFile`, `FileTranscribeOutputFormat` (all already in ipc.ts).
- Produces: IPC channel `IPC.FILE_TRANSCRIBE_EXPORT_BATCH`; `window.api.exportFileTranscriptionsBatch(records: FileTranscriptionRecord[], format: 'txt'|'srt'|'md', mode: FileTranscribeOutputFormat): Promise<{ dir: string; total: number; written: number; failed: number } | null>`.

- [ ] **Step 1: Add the IPC constant**

In `src/shared/types.ts`, add a line to the `IPC` object immediately after `FILE_TRANSCRIBE_EXPORT: 'file-transcribe:export',` (line 452):

```ts
  FILE_TRANSCRIBE_EXPORT_BATCH: 'file-transcribe:export-batch',
```

- [ ] **Step 2: Add imports in ipc.ts**

In `src/main/ipc.ts`, change the path import (line 4) from:

```ts
import { basename, extname } from 'path'
```
to:
```ts
import { basename, extname, join } from 'path'
```

And add this import next to the other local imports (e.g. just below the `transcript-render` import at line 26):

```ts
import { dedupeFileNames } from './export-filenames'
```

- [ ] **Step 3: Add the batch handler**

In `src/main/ipc.ts`, immediately after the closing `)` of the existing `IPC.FILE_TRANSCRIBE_EXPORT` handler (the block that ends around line 740), add:

```ts
  ipcMain.handle(
    IPC.FILE_TRANSCRIBE_EXPORT_BATCH,
    async (
      _event,
      records: FileTranscriptionRecord[],
      format: 'txt' | 'srt' | 'md',
      mode: FileTranscribeOutputFormat
    ): Promise<{ dir: string; total: number; written: number; failed: number } | null> => {
      if (records.length === 0) return null
      const win = getMainWindow()
      const result = await dialog.showOpenDialog(win ?? undefined as unknown as BrowserWindow, {
        title: '選擇匯出資料夾',
        properties: ['openDirectory', 'createDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) return null
      const dir = result.filePaths[0]
      const names = dedupeFileNames(records.map(r => buildExportFileName(r.sourceFileName, format)))
      let written = 0
      let failed = 0
      for (let i = 0; i < records.length; i++) {
        try {
          const content = renderExportContent(records[i], format, mode)
          await writeFile(join(dir, names[i]), content, 'utf8')
          written++
        } catch {
          failed++
        }
      }
      return { dir, total: records.length, written, failed }
    }
  )
```

- [ ] **Step 4: Add the preload method**

In `src/preload/index.ts`, immediately after the `exportFileTranscription` method (ends ~line 118), add:

```ts
  exportFileTranscriptionsBatch: (
    records: FileTranscriptionRecord[],
    format: 'txt' | 'srt' | 'md',
    mode: FileTranscribeOutputFormat
  ): Promise<{ dir: string; total: number; written: number; failed: number } | null> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_EXPORT_BATCH, records, format, mode),
```

(`FileTranscribeOutputFormat` and `FileTranscriptionRecord` are already imported in preload; `window.api` type flows automatically via `ElectronAPI = typeof api`.)

- [ ] **Step 5: Typecheck**

Run: `npx tsc --noEmit -p tsconfig.node.json`
Expected: only the 4 pre-existing errors (store.ts, whisper-server.ts ×2, whisper.ts). No new errors in ipc.ts / preload / types.ts.

- [ ] **Step 6: Commit**

```bash
git add src/shared/types.ts src/main/ipc.ts src/preload/index.ts
git commit -m "feat: batch export IPC for file transcriptions"
```

---

## Task 3: `RecordList` component — select mode + batch bar (renderer)

Extract the past-transcriptions `<section>` (FileTranscribe.tsx lines 289–366) into a same-file `RecordList` component that owns select state and the batch action bar.

**Files:**
- Modify: `src/renderer/components/FileTranscribe.tsx` (replace the inline `<section className="mt-12">…</section>` at ~289–366 with `<RecordList .../>`; add the `RecordList` function)

**Interfaces:**
- Consumes: `window.api.exportFileTranscriptionsBatch` (Task 2); existing in-file helpers `ToggleButton`, `TimingBadge`, `formatClock`, `strengthLabel`, `useToast`; the in-file `ViewMode` type (`'segment' | 'timestamped' | 'paragraph'`, line 13).

- [ ] **Step 1: Replace the inline section with the component**

In `src/renderer/components/FileTranscribe.tsx`, replace the whole block from `      <section className="mt-12">` through its closing `      </section>` (currently lines ~289–366) with:

```tsx
      <RecordList
        records={records}
        onOpen={openRecord}
        onPlay={playAudio}
        onRemove={remove}
        playingId={playingId}
      />
```

- [ ] **Step 2: Add the `RecordList` component**

In `src/renderer/components/FileTranscribe.tsx`, add this function immediately before `function IdlePanel(props: {` (~line 371):

```tsx
function RecordList(props: {
  records: FileTranscriptionRecord[]
  onOpen: (r: FileTranscriptionRecord) => void
  onPlay: (r: FileTranscriptionRecord) => void
  onRemove: (id: string) => void
  playingId: string | null
}) {
  const { records } = props
  const { toast } = useToast()
  const [selectMode, setSelectMode] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [batchMode, setBatchMode] = useState<ViewMode>('timestamped')
  const [batchFormat, setBatchFormat] = useState<'txt' | 'srt' | 'md'>('txt')
  const [exporting, setExporting] = useState(false)

  const exitSelect = () => {
    setSelectMode(false)
    setSelectedIds(new Set())
  }

  const toggleId = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allSelected = records.length > 0 && selectedIds.size === records.length
  const toggleAll = () => {
    setSelectedIds(allSelected ? new Set() : new Set(records.map(r => r.id)))
  }

  const runBatchExport = async () => {
    const selected = records.filter(r => selectedIds.has(r.id))
    if (selected.length === 0) return
    setExporting(true)
    try {
      const result = await window.api.exportFileTranscriptionsBatch(selected, batchFormat, batchMode)
      if (!result) return
      if (result.failed > 0) {
        toast(`已匯出 ${result.written} 個、${result.failed} 個失敗`, 'error')
      } else {
        toast(`已匯出 ${result.written} 個檔到 ${result.dir}`, 'success')
        exitSelect()
      }
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setExporting(false)
    }
  }

  return (
    <section className="mt-12">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-bold text-slate-900">過往轉錄</h3>
        {selectMode ? (
          <div className="flex items-center gap-3 text-xs">
            <button onClick={toggleAll} className="font-semibold text-slate-600 hover:text-slate-900 cursor-pointer">
              {allSelected ? '全不選' : '全選'}
            </button>
            <span className="text-slate-500">已選 {selectedIds.size} 筆</span>
            <button onClick={exitSelect} className="font-semibold text-slate-600 hover:text-slate-900 cursor-pointer">
              取消
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-500">共 {records.length} 筆</span>
            {records.length > 0 && (
              <button
                onClick={() => setSelectMode(true)}
                className="text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                選取
              </button>
            )}
          </div>
        )}
      </div>

      {selectMode && (
        <div className="sticky top-0 z-30 -mx-8 px-8 py-3 mb-4 bg-background-main border-b border-slate-200 flex flex-wrap items-center gap-2">
          <div className="inline-flex bg-slate-100 rounded-lg p-0.5">
            <ToggleButton active={batchMode === 'segment'} onClick={() => setBatchMode('segment')}>逐句</ToggleButton>
            <ToggleButton active={batchMode === 'timestamped'} onClick={() => setBatchMode('timestamped')}>段落</ToggleButton>
            <ToggleButton active={batchMode === 'paragraph'} onClick={() => setBatchMode('paragraph')}>純文字</ToggleButton>
          </div>
          <div className="inline-flex bg-slate-100 rounded-lg p-0.5">
            <ToggleButton active={batchFormat === 'txt'} onClick={() => setBatchFormat('txt')}>.txt</ToggleButton>
            <ToggleButton active={batchFormat === 'srt'} onClick={() => setBatchFormat('srt')}>.srt</ToggleButton>
            <ToggleButton active={batchFormat === 'md'} onClick={() => setBatchFormat('md')}>.md</ToggleButton>
          </div>
          <div className="flex-1" />
          <button
            onClick={() => void runBatchExport()}
            disabled={selectedIds.size === 0 || exporting}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-zinc-900 rounded-lg hover:bg-zinc-800 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <span className="material-symbols-outlined text-base">download</span>
            批次匯出 ({selectedIds.size})
          </button>
        </div>
      )}

      {records.length === 0 ? (
        <p className="text-sm text-slate-400 py-6 text-center">尚未有紀錄</p>
      ) : (
        <ul className="space-y-2">
          {records.map(r => {
            const checked = selectedIds.has(r.id)
            return (
              <li
                key={r.id}
                className={`group flex items-center gap-4 bg-white border rounded-xl px-4 py-3 transition-colors cursor-pointer ${
                  selectMode && checked ? 'border-zinc-400 bg-zinc-50' : 'border-slate-200 hover:border-slate-300'
                }`}
                onClick={() => (selectMode ? toggleId(r.id) : props.onOpen(r))}
              >
                {selectMode && (
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleId(r.id)}
                    onClick={e => e.stopPropagation()}
                    className="w-4 h-4 accent-zinc-900 cursor-pointer shrink-0"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-slate-800 truncate">{r.sourceFileName}</p>
                  <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-xs text-slate-500 mt-0.5">
                    <span className="inline-flex items-center gap-0.5">
                      <span className="material-symbols-outlined text-xs">timer</span>
                      {formatClock(r.durationSeconds * 1000)}
                    </span>
                    <span>·</span>
                    <span onClick={e => e.stopPropagation()}>
                      <TimingBadge timing={r.timing} />
                    </span>
                    {r.enhance?.denoise && (
                      <>
                        <span>·</span>
                        <span className="font-semibold">降噪 {strengthLabel(r.enhance.denoiseStrength)}</span>
                      </>
                    )}
                    {r.enhance?.loudnorm && (
                      <>
                        <span>·</span>
                        <span className="font-semibold">響度平衡</span>
                      </>
                    )}
                    {r.llmCorrected && (
                      <>
                        <span>·</span>
                        <span className="text-violet-500 font-semibold">LLM</span>
                      </>
                    )}
                    <span>·</span>
                    <span>{new Date(r.createdAt).toLocaleString('zh-TW')}</span>
                  </div>
                </div>
                {!selectMode && (
                  <div className="flex items-center gap-1">
                    {r.audioFileName && (
                      <button
                        onClick={e => { e.stopPropagation(); void props.onPlay(r) }}
                        className={`p-2 rounded-lg transition-all cursor-pointer ${
                          props.playingId === r.id
                            ? 'text-zinc-900 bg-zinc-100'
                            : 'text-slate-400 hover:text-zinc-900 hover:bg-zinc-50'
                        }`}
                        title={props.playingId === r.id ? '停止播放' : '播放音訊'}
                      >
                        <span className="material-symbols-outlined text-lg">
                          {props.playingId === r.id ? 'stop' : 'play_arrow'}
                        </span>
                      </button>
                    )}
                    <button
                      className="opacity-0 group-hover:opacity-100 p-2 text-slate-400 hover:text-red-500 transition-all cursor-pointer"
                      onClick={e => { e.stopPropagation(); void props.onRemove(r.id) }}
                      title="刪除"
                    >
                      <span className="material-symbols-outlined text-lg">delete</span>
                    </button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
```

- [ ] **Step 3: Typecheck**

Run: `npx tsc --noEmit -p tsconfig.web.json`
Expected: clean (no errors).

- [ ] **Step 4: Run the full suite**

Run: `npm run test`
Expected: PASS, including `tests/main/batch-export-filename.test.ts`. No regressions.

- [ ] **Step 5: Commit**

```bash
git add src/renderer/components/FileTranscribe.tsx
git commit -m "feat: multi-select batch export in 過往轉錄 list"
```

---

## Verification (after all tasks)

1. `npm run test` — green (incl. batch-export-filename).
2. `npx tsc --noEmit -p tsconfig.node.json` (only pre-existing 4) and `npx tsc --noEmit -p tsconfig.web.json` (clean).
3. Manual (dev): 檔案轉錄 page → 過往轉錄 →
   - Click 選取 → checkboxes appear, play/delete hidden, batch bar shows (sticky on scroll).
   - 全選/全不選 works; 已選 N updates.
   - Click rows toggles selection (does not open detail).
   - Pick 段落 + .txt, click 批次匯出 (N) → folder dialog → files written, toast `已匯出 N 個檔到 <dir>`, select mode exits.
   - Two records with same source name → second file gets ` (2)`.
   - Cancel folder dialog → no-op.
   - 取消 exits select mode, restores normal click-to-open + play/delete.

## Self-Review

- **Spec coverage:** separate-file output + folder picker (Task 2 handler) ✓; select-mode toggle UI (Task 3) ✓; unified mode+format with 段落/.txt defaults (Task 3 state) ✓; sticky batch bar (Task 3) ✓; filename dedup (Task 1, used in Task 2) ✓; partial-failure reporting (Task 2 written/failed → Task 3 toast) ✓; `.srt` ignores mode (renderExportContent unchanged) ✓; RecordList extraction (Task 3) ✓; dedup test (Task 1) ✓.
- **Placeholders:** none — full code in every step.
- **Type consistency:** `dedupeFileNames(string[]): string[]`, `exportFileTranscriptionsBatch(records, format, mode) → {dir,total,written,failed}|null`, and `ViewMode`/`'txt'|'srt'|'md'` are identical across Tasks 1–3, the handler, preload, and the component.
- **Note vs spec:** spec said `dedupeFileNames` in ipc.ts; moved to `src/main/export-filenames.ts` so vitest can import it without loading electron. No behavior change.

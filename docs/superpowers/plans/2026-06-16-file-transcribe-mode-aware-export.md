# Mode-Aware Transcript Copy/Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make 複製全文 / .txt / .md output follow the file-transcribe view mode (逐句 / 段落 / 純文字), so users can get "段落＋時間段" text. `.srt` is unchanged.

**Architecture:** Add one shared render module (`src/shared/transcript-render.ts`) used by both the renderer (copy) and main (export), guaranteeing copy and .txt produce identical content and deduping the two `formatClock` copies. The export IPC gains a `mode` argument.

**Tech Stack:** TypeScript, Electron (electron-vite), React renderer, Vitest.

Spec: `docs/superpowers/specs/2026-06-16-file-transcribe-mode-aware-export-design.md`

**WYSIWYG principle:** segment mode reads `record.segments`; timestamped/paragraph read `record.paragraphs` — same selection as the on-screen `items`. No fallback (both arrays are always populated, per FileTranscribe.tsx:747–748).

**Mode → values:** `segment` = 逐句, `timestamped` = 段落（帶時間戳）, `paragraph` = 純文字（無時間戳）. Type = existing `FileTranscribeOutputFormat` (`src/shared/types.ts:163`).

---

## File Structure

- **Create** `src/shared/transcript-render.ts` — pure render functions + single `formatClock`. Depends only on `src/shared/types.ts`. Safe to import from both main and renderer.
- **Create** `tests/shared/transcript-render.test.ts` — unit tests for the pure functions.
- **Modify** `src/main/ipc.ts` — export handler takes `mode`; `renderExportContent` delegates to shared; remove local `formatClock` / `renderPlainText` / `renderMarkdown` (keep `renderSrt` + `formatSrtTime`).
- **Modify** `src/preload/index.ts` — `exportFileTranscription` signature gains `mode`.
- **Modify** `src/renderer/components/FileTranscribe.tsx` — `copyAll` + `exportAs` use shared render / pass mode; local `formatClock` replaced by the shared import.

---

## Task 1: Shared render module (TDD)

**Files:**
- Create: `src/shared/transcript-render.ts`
- Test: `tests/shared/transcript-render.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/shared/transcript-render.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import {
  formatClock,
  renderTranscriptText,
  renderTranscriptMarkdown
} from '../../src/shared/transcript-render'
import type { FileTranscriptionRecord } from '../../src/shared/types'

function makeRecord(overrides: Partial<FileTranscriptionRecord> = {}): FileTranscriptionRecord {
  return {
    id: 'r1',
    sourceFileName: 'lesson.mp4',
    sourceFileSizeBytes: 1000,
    durationSeconds: 95,
    rawText: '',
    segments: [
      { startMs: 7000, endMs: 12000, text: '哈囉，各位同學。' },
      { startMs: 15000, endMs: 20000, text: '我是 Harry。' }
    ],
    paragraphs: [
      { startMs: 7000, endMs: 80000, text: '哈囉，各位同學，我是 Harry。' },
      { startMs: 90000, endMs: 95000, text: '越買越多的賣場形態。' }
    ],
    outputFormat: 'timestamped',
    whisperModel: 'large-v3',
    llmCorrected: false,
    llmModel: null,
    audioFileName: null,
    createdAt: '2026-06-16T00:00:00.000Z',
    timing: { decodeMs: 0, enhanceMs: null, asrMs: 0, llmMs: null, totalMs: 0 },
    ...overrides
  }
}

describe('formatClock', () => {
  it('formats ms as HH:MM:SS', () => {
    expect(formatClock(7000)).toBe('00:00:07')
    expect(formatClock(90000)).toBe('00:01:30')
    expect(formatClock(3661000)).toBe('01:01:01')
  })
  it('clamps negatives to zero', () => {
    expect(formatClock(-500)).toBe('00:00:00')
  })
})

describe('renderTranscriptText', () => {
  it('segment: timestamp inline, one line per segment', () => {
    expect(renderTranscriptText(makeRecord(), 'segment')).toBe(
      '[00:00:07] 哈囉，各位同學。\n[00:00:15] 我是 Harry。'
    )
  })
  it('timestamped: timestamp on its own line + paragraph, blank line between', () => {
    expect(renderTranscriptText(makeRecord(), 'timestamped')).toBe(
      '[00:00:07]\n哈囉，各位同學，我是 Harry。\n\n[00:01:30]\n越買越多的賣場形態。'
    )
  })
  it('paragraph: plain paragraphs, no timestamps', () => {
    expect(renderTranscriptText(makeRecord(), 'paragraph')).toBe(
      '哈囉，各位同學，我是 Harry。\n\n越買越多的賣場形態。'
    )
  })
  it('empty record renders empty string', () => {
    const empty = makeRecord({ segments: [], paragraphs: [] })
    expect(renderTranscriptText(empty, 'segment')).toBe('')
    expect(renderTranscriptText(empty, 'timestamped')).toBe('')
    expect(renderTranscriptText(empty, 'paragraph')).toBe('')
  })
})

describe('renderTranscriptMarkdown', () => {
  it('always starts with the file header', () => {
    expect(renderTranscriptMarkdown(makeRecord(), 'timestamped')).toMatch(/^# lesson\.mp4\n\n/)
  })
  it('timestamped: bold timestamp + paragraph (current .md behavior)', () => {
    const md = renderTranscriptMarkdown(makeRecord(), 'timestamped')
    expect(md).toContain('**[00:00:07]**\n\n哈囉，各位同學，我是 Harry。')
    expect(md).toContain('**[00:01:30]**\n\n越買越多的賣場形態。')
  })
  it('segment: bold timestamp inline per segment', () => {
    const md = renderTranscriptMarkdown(makeRecord(), 'segment')
    expect(md).toContain('**[00:00:07]** 哈囉，各位同學。')
    expect(md).toContain('**[00:00:15]** 我是 Harry。')
  })
  it('paragraph: no timestamps in body but header still present', () => {
    const md = renderTranscriptMarkdown(makeRecord(), 'paragraph')
    expect(md).toMatch(/^# lesson\.mp4\n\n/)
    expect(md).not.toContain('[00:00:07]')
    expect(md).toContain('哈囉，各位同學，我是 Harry。')
  })
  it('ends with a trailing newline', () => {
    expect(renderTranscriptMarkdown(makeRecord(), 'paragraph').endsWith('\n')).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/shared/transcript-render.test.ts`
Expected: FAIL — cannot resolve `../../src/shared/transcript-render` (module not yet created).

- [ ] **Step 3: Write the implementation**

Create `src/shared/transcript-render.ts`:

```ts
import type { FileTranscriptionRecord, FileTranscribeOutputFormat } from './types'

/** Format milliseconds as HH:MM:SS. Single source of truth (main + renderer). */
export function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/**
 * Plain-text transcript body, WYSIWYG to the on-screen view mode.
 * Returns trimmed text with no trailing newline (callers append one for file export).
 * Used by both 複製全文 (renderer) and .txt export (main).
 */
export function renderTranscriptText(
  record: FileTranscriptionRecord,
  mode: FileTranscribeOutputFormat
): string {
  if (mode === 'segment') {
    return record.segments.map(s => `[${formatClock(s.startMs)}] ${s.text}`).join('\n').trim()
  }
  if (mode === 'timestamped') {
    return record.paragraphs.map(p => `[${formatClock(p.startMs)}]\n${p.text}`).join('\n\n').trim()
  }
  // paragraph (純文字)
  return record.paragraphs.map(p => p.text).join('\n\n').trim()
}

/**
 * Markdown export: file header + meta always present; body follows the view mode.
 * In 'timestamped' mode this matches the previous .md output (backward compatible).
 */
export function renderTranscriptMarkdown(
  record: FileTranscriptionRecord,
  mode: FileTranscribeOutputFormat
): string {
  const header = `# ${record.sourceFileName}\n\n`
  const meta = `> ${formatClock(record.durationSeconds * 1000)}　·　${new Date(record.createdAt).toLocaleString('zh-TW')}\n\n`
  let body: string
  if (mode === 'segment') {
    body = record.segments.map(s => `**[${formatClock(s.startMs)}]** ${s.text}`).join('\n\n')
  } else if (mode === 'timestamped') {
    body = record.paragraphs.map(p => `**[${formatClock(p.startMs)}]**\n\n${p.text}`).join('\n\n')
  } else {
    body = record.paragraphs.map(p => p.text).join('\n\n')
  }
  return header + meta + body + '\n'
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run tests/shared/transcript-render.test.ts`
Expected: PASS (all 12 assertions green).

- [ ] **Step 5: Commit**

```bash
git add src/shared/transcript-render.ts tests/shared/transcript-render.test.ts
git commit -m "feat: shared mode-aware transcript render module"
```

---

## Task 2: Wire copy + export through the shared module

This task threads `mode` through the export IPC and switches copy/export to the shared renderers in one consistent change (the IPC contract must stay aligned across main, preload, and renderer).

**Files:**
- Modify: `src/main/ipc.ts` (import shared render fns + `FileTranscribeOutputFormat`; export handler ~721–740; `renderExportContent` ~903–907; remove local `formatClock`/`renderPlainText`/`renderMarkdown` ~909–935)
- Modify: `src/preload/index.ts:114-118`
- Modify: `src/renderer/components/FileTranscribe.tsx` (imports ~1–8; `exportAs` ~751–754; `copyAll` ~756–762; local `formatClock` ~1086)

- [ ] **Step 1: Update the main-process export handler**

In `src/main/ipc.ts`:

(a) Add `FileTranscribeOutputFormat` to the existing `../shared/types` type import block (the one ending at line 24, which already imports `FileTranscriptionRecord`), and add a new import for the shared render functions near the other imports:

```ts
import { formatClock, renderTranscriptText, renderTranscriptMarkdown } from '../shared/transcript-render'
```

(b) Change the export handler to accept `mode` and pass it through. Replace the handler signature/body (lines ~721–740) so the callback and `renderExportContent` call read:

```ts
  ipcMain.handle(
    IPC.FILE_TRANSCRIBE_EXPORT,
    async (
      _event,
      record: FileTranscriptionRecord,
      format: 'txt' | 'srt' | 'md',
      mode: FileTranscribeOutputFormat
    ): Promise<{ path: string } | null> => {
      const win = getMainWindow()
      const defaultName = buildExportFileName(record.sourceFileName, format)
      const result = await dialog.showSaveDialog(win ?? undefined as unknown as BrowserWindow, {
        title: '匯出逐字稿',
        defaultPath: defaultName,
        filters: [{ name: format.toUpperCase(), extensions: [format] }]
      })
      if (result.canceled || !result.filePath) return null
      const content = renderExportContent(record, format, mode)
      await writeFile(result.filePath, content, 'utf8')
      return { path: result.filePath }
    }
  )
```

(c) Replace `renderExportContent` and delete the now-unused `renderPlainText`, `renderMarkdown`, and the local `formatClock` (keep `renderSrt` and `formatSrtTime`):

```ts
function renderExportContent(
  record: FileTranscriptionRecord,
  format: 'txt' | 'srt' | 'md',
  mode: FileTranscribeOutputFormat
): string {
  if (format === 'srt') return renderSrt(record)
  if (format === 'md') return renderTranscriptMarkdown(record, mode)
  return renderTranscriptText(record, mode) + '\n'
}
```

Note: `renderSrt` (lines ~922–927) and `formatSrtTime` stay. After deletion, confirm `formatClock` is no longer referenced anywhere else in `ipc.ts` (it was only used by the removed `renderMarkdown`).

- [ ] **Step 2: Update the preload signature**

In `src/preload/index.ts`: add `FileTranscribeOutputFormat` to the `import type { ... } from '../shared/types'` block, then update `exportFileTranscription` (lines 114–118):

```ts
  exportFileTranscription: (
    record: FileTranscriptionRecord,
    format: 'txt' | 'srt' | 'md',
    mode: FileTranscribeOutputFormat
  ): Promise<{ path: string } | null> =>
    ipcRenderer.invoke(IPC.FILE_TRANSCRIBE_EXPORT, record, format, mode),
```

(`window.api` is typed as `ElectronAPI = typeof api` via `src/renderer/env.d.ts` → no separate type decl to touch.)

- [ ] **Step 3: Update the renderer (copy + export + dedupe formatClock)**

In `src/renderer/components/FileTranscribe.tsx`:

(a) Add an import for the shared module (after the existing imports, ~line 10):

```ts
import { renderTranscriptText, formatClock } from '../../shared/transcript-render'
```

(b) Replace `exportAs` (lines 751–754) to pass the current mode:

```ts
  const exportAs = async (format: 'txt' | 'srt' | 'md') => {
    const result = await window.api.exportFileTranscription(record, format, effectiveMode)
    if (result) toast(`已匯出：${result.path}`, 'success')
  }
```

(c) Replace `copyAll` (lines 756–762) to use the shared renderer:

```ts
  const copyAll = async () => {
    await navigator.clipboard.writeText(renderTranscriptText(record, effectiveMode))
    toast('已複製全文', 'success')
  }
```

(d) Delete the local `function formatClock(ms: number): string { ... }` (starts ~line 1086). All existing call sites (durationSeconds, audio bar, timestamps) now resolve to the imported `formatClock`, which is byte-for-byte identical.

(`effectiveMode` is `props.viewMode: ViewMode`; `ViewMode` has the same members as `FileTranscribeOutputFormat`, so it is assignable to the `mode` parameter — no type change needed.)

- [ ] **Step 4: Typecheck**

Run: `npx tsc --noEmit -p tsconfig.node.json && npx tsc --noEmit -p tsconfig.web.json`
Expected: no errors. (Catches any missed signature/import mismatch across main, preload, renderer.)

- [ ] **Step 5: Run the full test suite**

Run: `npm run test`
Expected: PASS, including `tests/shared/transcript-render.test.ts`. No previously-passing test regresses.

- [ ] **Step 6: Commit**

```bash
git add src/main/ipc.ts src/preload/index.ts src/renderer/components/FileTranscribe.tsx
git commit -m "feat: copy/.txt/.md follow file-transcribe view mode"
```

---

## Verification (after both tasks)

1. `npm run test` — green.
2. `npx tsc --noEmit -p tsconfig.node.json && npx tsc --noEmit -p tsconfig.web.json` — clean.
3. Manual (dev): open a file transcript, toggle 逐句 / 段落 / 純文字, then:
   - **複製全文** → paste; content matches the selected mode (段落 mode = `[time]` line + paragraph + blank line).
   - **.txt** → same content as copy (+ trailing newline).
   - **.md** → header + meta; body matches mode; 段落 mode identical to before.
   - **.srt** → unchanged.
   - Old/existing records export correctly with no re-transcription (reads stored segments/paragraphs).

## Self-Review

- **Spec coverage:** plain-text 3 modes (Task 1 + Task 2 step 3) ✓; markdown 3 modes incl. backward-compat timestamped (Task 1) ✓; .srt untouched (Task 2 step 1c) ✓; shared module + dedup formatClock (Task 1, Task 2 steps 1c & 3d) ✓; IPC mode param (Task 2 steps 1–3) ✓; copy == .txt (both call `renderTranscriptText`) ✓.
- **Placeholders:** none — all code provided.
- **Type consistency:** `renderTranscriptText` / `renderTranscriptMarkdown` / `formatClock` signatures match across module, tests, and call sites; `mode: FileTranscribeOutputFormat` consistent in ipc.ts, preload, and the renderer call.

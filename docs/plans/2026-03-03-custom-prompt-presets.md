# Custom Prompt Presets Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Allow users to save multiple named custom prompts and switch between them in the Settings LLM tab.

**Architecture:** Add a `CustomPromptPreset` type with id/name/prompt fields. Store an array of presets and an active preset ID in AppSettingsData. The UI renders a tab bar for switching, with add/rename/delete controls. The backend reads the active preset's prompt at correction time. Migration auto-converts the old single `customPrompt` string into the first preset.

**Tech Stack:** TypeScript, React, Electron IPC, electron-store

---

### Task 1: Add types and defaults

**Files:**
- Modify: `src/shared/types.ts`

**Step 1: Add CustomPromptPreset interface and update AppSettingsData**

Add the new interface after `GeminiApiProfile` (line 22):

```typescript
export interface CustomPromptPreset {
  id: string
  name: string
  prompt: string
}
```

In `AppSettingsData`, replace `customPrompt: string` (line 37) with:

```typescript
customPrompt: string // kept for migration, no longer used by UI
customPromptPresets: CustomPromptPreset[]
activeCustomPromptPresetId: string
```

In `DEFAULT_SETTINGS`, after `customPrompt: ''` (line 69), add:

```typescript
customPromptPresets: [],
activeCustomPromptPresetId: '',
```

**Step 2: Verify TypeScript compiles**

Run: `npx tsc --noEmit`
Expected: No errors (or only pre-existing ones)

**Step 3: Commit**

```bash
git add src/shared/types.ts
git commit -m "feat: add CustomPromptPreset type and settings fields"
```

---

### Task 2: Add migration logic in store

**Files:**
- Modify: `src/main/store.ts`

**Step 1: Add migration in getSettings()**

After the existing merge logic (line 59-61), add migration code:

```typescript
getSettings(): AppSettingsData {
  const current = this.store.get('settings')
  const merged: AppSettingsData = { ...DEFAULT_SETTINGS, ...current }

  // Migrate old single customPrompt to presets array
  if (merged.customPrompt && merged.customPromptPresets.length === 0) {
    const { randomUUID } = require('crypto') // already imported at top
    const preset = {
      id: randomUUID(),
      name: '自訂 Prompt 1',
      prompt: merged.customPrompt,
    }
    merged.customPromptPresets = [preset]
    merged.activeCustomPromptPresetId = preset.id
    merged.customPrompt = ''
  }

  this.store.set('settings', merged)
  return merged
}
```

Note: `randomUUID` is already imported at the top of the file.

**Step 2: Verify TypeScript compiles**

Run: `npx tsc --noEmit`

**Step 3: Commit**

```bash
git add src/main/store.ts
git commit -m "feat: add migration from single customPrompt to presets"
```

---

### Task 3: Update gemini.ts to use active preset

**Files:**
- Modify: `src/main/llm/gemini.ts`

**Step 1: Replace the custom prompt lookup**

Change line 21 from:

```typescript
if (settings.isCustomPromptMode && settings.customPrompt) {
    // Custom prompt mode: no systemInstruction, just user prompt + raw text
    const userMessage = `${settings.customPrompt}\n原始文字：「${rawText}」`
```

To:

```typescript
const activePreset = settings.isCustomPromptMode
  ? settings.customPromptPresets.find(p => p.id === settings.activeCustomPromptPresetId)
    ?? settings.customPromptPresets[0]
  : null

if (activePreset?.prompt) {
    const userMessage = `${activePreset.prompt}\n原始文字：「${rawText}」`
```

The rest of the if/else block stays the same.

**Step 2: Verify TypeScript compiles**

Run: `npx tsc --noEmit`

**Step 3: Commit**

```bash
git add src/main/llm/gemini.ts
git commit -m "feat: read active preset prompt in correctTranscription"
```

---

### Task 4: Build preset UI in Settings.tsx

**Files:**
- Modify: `src/renderer/components/Settings.tsx`

**Step 1: Add CustomPromptPreset to imports**

At the top of Settings.tsx, add `CustomPromptPreset` to the import from `../../shared/types`:

```typescript
import type {
  WhisperModelName,
  AsrBackend,
  WhisperServerIdleTimeoutMinutes,
  WhisperComputeType,
  WhisperModelStatus,
  WhisperModelStatusItem,
  GeminiApiProfile,
  CustomPromptPreset
} from '../../shared/types'
```

**Step 2: Replace the Custom Prompt Mode section**

Replace the entire `{/* Custom Prompt Mode */}` section (the div starting at line 796 through line 829) with the new preset UI:

```tsx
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
        onChange={e => updateSetting('isCustomPromptMode', e.target.checked)}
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
              <input
                type="text"
                className="flex-1 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
                value={active.name}
                onChange={e => updateActivePreset({ name: e.target.value })}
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
              <textarea
                className="w-full h-48 p-3 rounded-lg border border-slate-200 bg-slate-50 text-sm text-slate-700 resize-y focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary"
                placeholder="在此輸入您的自訂 Prompt..."
                value={active.prompt}
                onChange={e => updateActivePreset({ prompt: e.target.value })}
              />
            </div>
          </>
        )
      })()}
    </div>
  )}
</div>
```

**Step 3: Verify the app compiles and renders**

Run: `npm run dev` (should already be running)
- Open Settings > LLM tab
- Toggle "自訂 Prompt 模式" on
- Verify: "+ 新增" button appears, can add presets, switch between them, edit name/prompt, delete non-last preset

**Step 4: Commit**

```bash
git add src/renderer/components/Settings.tsx
git commit -m "feat: add prompt preset tab bar with add/switch/rename/delete"
```

---

### Task 5: Handle empty presets edge case

**Files:**
- Modify: `src/renderer/components/Settings.tsx`

**Step 1: Auto-create first preset when enabling custom prompt mode with no presets**

In the `isCustomPromptMode` toggle's onChange handler, wrap the update to also seed a preset if none exist:

```typescript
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
```

**Step 2: Test the flow**

- Fresh state (no presets): toggle on → auto-creates "Prompt 1"
- Existing presets: toggle on → shows existing presets
- Add second preset, switch, delete, verify content persists

**Step 3: Commit**

```bash
git add src/renderer/components/Settings.tsx
git commit -m "feat: auto-create first preset when enabling custom prompt mode"
```

---

### Task 6: Final verification

**Step 1: Full flow test**

1. Open app → Settings → LLM tab
2. Enable "自訂 Prompt 模式" → first preset auto-created
3. Type a prompt in the textarea
4. Click "+ 新增" → second preset appears, switch to it
5. Type a different prompt
6. Switch back to first → verify content preserved
7. Rename second preset
8. Delete second preset → switches to first
9. Record audio → verify the active preset's prompt is used for LLM correction
10. Restart app → verify presets persist

**Step 2: Commit all remaining changes**

```bash
git add -A
git commit -m "feat: custom prompt presets — save and switch multiple prompts"
```

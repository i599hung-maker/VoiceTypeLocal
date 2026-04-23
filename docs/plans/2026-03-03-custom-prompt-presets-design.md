# Custom Prompt Presets Design

## Summary

Extend the existing single custom prompt into a multi-preset system. Users can create, name, and switch between multiple custom prompt presets within the Settings LLM tab.

## Data Model

New type:

```typescript
interface CustomPromptPreset {
  id: string      // uuid
  name: string    // user-defined label
  prompt: string  // prompt content
}
```

AppSettingsData changes:
- Remove: `customPrompt: string`
- Add: `customPromptPresets: CustomPromptPreset[]`
- Add: `activeCustomPromptPresetId: string`
- Keep: `isCustomPromptMode: boolean` (unchanged)

## Migration

On settings load, if `customPrompt` has content and `customPromptPresets` is empty, auto-create one preset from the old value. This ensures no data loss on upgrade.

## UI (Settings LLM Tab)

When `isCustomPromptMode` is enabled:

1. **Preset tab bar** — horizontal list of preset name buttons + "新增" button
2. **Name field** — editable name for current preset, with delete button
3. **Textarea** — shows current preset's prompt content

Behavior:
- Click tab to switch preset (saves current, loads selected)
- Edit textarea/name auto-saves to current preset
- "+ 新增" creates blank preset and switches to it
- Delete blocked if only one preset remains

## Backend Changes

In `gemini.ts` correctTranscription:
- Find preset matching `activeCustomPromptPresetId`
- Use that preset's `prompt` field (fallback to first preset if ID not found)

## Files Changed

| File | Change |
|------|--------|
| `src/shared/types.ts` | Add `CustomPromptPreset`, update `AppSettingsData` |
| `src/main/store.ts` | Add defaults, migration logic |
| `src/renderer/components/Settings.tsx` | Preset tab bar, switch/add/delete/rename UI |
| `src/main/llm/gemini.ts` | Read active preset's prompt |

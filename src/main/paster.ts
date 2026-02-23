import { clipboard, shell, systemPreferences } from 'electron'
import { keyboard, Key } from '@nut-tree-fork/nut-js'

function ensureAccessibilityPermission(): void {
  if (process.platform !== 'darwin') return

  const isTrusted = systemPreferences.isTrustedAccessibilityClient(false)
  if (isTrusted) return

  // Prompt macOS to show permission flow and open the settings pane.
  systemPreferences.isTrustedAccessibilityClient(true)
  void shell.openExternal(
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
  )
  throw new Error(
    '尚未授權輔助使用，已為你開啟設定頁。請啟用 VoiceTypePro/Electron 後再試。'
  )
}

export async function pasteText(text: string): Promise<void> {
  ensureAccessibilityPermission()

  // Save current clipboard
  const saved = clipboard.readText()

  // Set new text
  clipboard.writeText(text)

  // Simulate Cmd+V (Mac) or Ctrl+V (Windows)
  const modifier = process.platform === 'darwin' ? Key.LeftSuper : Key.LeftControl

  await keyboard.pressKey(modifier, Key.V)
  await keyboard.releaseKey(modifier, Key.V)

  // Restore clipboard after delay
  setTimeout(() => {
    clipboard.writeText(saved)
  }, 500)
}

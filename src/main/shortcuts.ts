import { globalShortcut } from 'electron'

export class ShortcutManager {
  private currentAccelerator: string | null = null
  private onTrigger: (() => void) | null = null

  register(accelerator: string, onTrigger: () => void): boolean {
    this.unregister()
    this.onTrigger = onTrigger

    try {
      const success = globalShortcut.register(accelerator, () => {
        this.onTrigger?.()
      })
      if (success) {
        this.currentAccelerator = accelerator
        console.log(`VoiceTypePro: Registered shortcut ${accelerator}`)
      } else {
        console.log(`VoiceTypePro: Failed to register shortcut ${accelerator}`)
      }
      return success
    } catch (error) {
      console.log(`VoiceTypePro: Error registering shortcut:`, error)
      return false
    }
  }

  unregister(): void {
    if (this.currentAccelerator) {
      globalShortcut.unregister(this.currentAccelerator)
      this.currentAccelerator = null
    }
  }

  unregisterAll(): void {
    globalShortcut.unregisterAll()
    this.currentAccelerator = null
  }
}

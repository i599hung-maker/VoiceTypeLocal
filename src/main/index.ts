import * as electron from 'electron'
import type { BrowserWindow as BrowserWindowType, Tray as TrayType } from 'electron'
import { join } from 'path'
import { StoreManager } from './store'
import { ShortcutManager } from './shortcuts'
import { WhisperManager } from './transcription/whisper'
import { WhisperServerManager } from './transcription/whisper-server'
import { registerIpcHandlers } from './ipc'
import { IPC } from '../shared/types'
import { onLocalLlmConfigChanged } from './llm/local-llm'

const electronModule = electron as unknown
if (
  typeof electronModule !== 'object' ||
  electronModule === null ||
  !('app' in electronModule)
) {
  console.error(
    'VoiceTypePro: invalid Electron runtime detected. ' +
    'Check that ELECTRON_RUN_AS_NODE is not set.'
  )
  process.exit(1)
}

const { app, BrowserWindow, Tray, Menu, nativeImage, screen, ipcMain } = electronModule as typeof import('electron')

let mainWindow: BrowserWindowType | null = null
let overlayWindow: BrowserWindowType | null = null
let tray: TrayType | null = null
const store = new StoreManager()
const shortcutManager = new ShortcutManager()
const cancelShortcutManager = new ShortcutManager()
const whisperManager = new WhisperManager()
const whisperServerManager = new WhisperServerManager()
let currentRecordingStatus: 'idle' | 'preparing' | 'recording' | 'processing' = 'idle'
let isOverlayEnabled = store.getSettings().showStatusOverlay
const OVERLAY_BOTTOM_MARGIN = 32

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  app.quit()
  process.exit(0)
}

function prependPathEntries(entries: string[]): void {
  const current = (process.env.PATH ?? '')
    .split(':')
    .filter(Boolean)
  const merged = [...entries.filter(entry => !current.includes(entry)), ...current]
  process.env.PATH = merged.join(':')
}

if (process.platform === 'darwin') {
  // Finder-launched apps usually miss Homebrew paths.
  prependPathEntries(['/opt/homebrew/bin', '/usr/local/bin'])
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore()
    }
    mainWindow.show()
    mainWindow.focus()
  }
})

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 900,
    height: 670,
    minWidth: 700,
    minHeight: 500,
    show: false,
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow?.show()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function createTray(): void {
  const icon = nativeImage.createFromPath(
    join(__dirname, '../../resources/iconTemplate.png')
  )
  icon.setTemplateImage(true)

  tray = new Tray(icon)
  tray.setToolTip('VoiceTypePro')

  const contextMenu = Menu.buildFromTemplate([
    {
      label: '顯示主視窗', click: () => {
        if (mainWindow) {
          mainWindow.show()
          mainWindow.focus()
        } else {
          createMainWindow()
        }
      }
    },
    { type: 'separator' },
    { label: '結束', click: () => app.quit() }
  ])

  tray.setContextMenu(contextMenu)
  tray.on('click', () => {
    if (mainWindow) {
      mainWindow.show()
      mainWindow.focus()
    } else {
      createMainWindow()
    }
  })
}

function createOverlayWindow(): void {
  overlayWindow = new BrowserWindow({
    width: 180,
    height: 44,
    frame: false,
    transparent: true,
    hasShadow: false,
    alwaysOnTop: false,
    skipTaskbar: true,
    resizable: false,
    focusable: false,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.cjs'),
      sandbox: false
    }
  })

  overlayWindow.setAlwaysOnTop(true, 'screen-saver')
  overlayWindow.setHasShadow(false)
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  overlayWindow.setIgnoreMouseEvents(true, { forward: true })
  overlayWindow.setFullScreenable(false)
  overlayWindow.setFocusable(false)

  overlayWindow.on('closed', () => {
    overlayWindow = null
  })

  overlayWindow.webContents.on('did-finish-load', () => {
    overlayWindow?.webContents.send(IPC.RECORDING_STATUS, currentRecordingStatus)
    syncOverlayWindow()
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    overlayWindow.loadURL(`${process.env.ELECTRON_RENDERER_URL}#overlay`)
  } else {
    overlayWindow.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'overlay' })
  }
}

function positionOverlayWindow(): void {
  if (!overlayWindow) return
  const display = screen.getPrimaryDisplay()
  const { width, height, x, y } = display.workArea
  const { width: windowWidth, height: windowHeight } = overlayWindow.getBounds()
  const posX = Math.round(x + (width - windowWidth) / 2)
  const posY = Math.round(y + height - windowHeight - OVERLAY_BOTTOM_MARGIN)
  overlayWindow.setPosition(posX, posY, false)
}

function ensureOverlayWindow(): void {
  if (!overlayWindow) {
    createOverlayWindow()
  }
}

function syncOverlayWindow(): void {
  if (!isOverlayEnabled || currentRecordingStatus === 'idle') {
    overlayWindow?.hide()
    return
  }

  ensureOverlayWindow()
  if (!overlayWindow) return

  positionOverlayWindow()
  overlayWindow.webContents.send(IPC.RECORDING_STATUS, currentRecordingStatus)
  overlayWindow.showInactive()
  overlayWindow.moveTop()
}

function registerGlobalShortcut(accelerator: string, toggleRecording: () => Promise<void>): void {
  const success = shortcutManager.register(accelerator, () => {
    void toggleRecording().catch(error => {
      console.error('VoiceTypePro: shortcut toggle failed:', error)
    })
  })
  if (!success) {
    console.error(`VoiceTypePro: failed to register shortcut ${accelerator}`)
  }
}

app.whenReady().then(() => {
  // TEMP: alignment-worker smoke (Risk #1 + #3). Removed in plan Task 4.
  if (process.env.ALIGNMENT_WORKER_SMOKE === '1') {
    const { utilityProcess } = electronModule as typeof import('electron')
    const path = require('path') as typeof import('path')
    const modelPath = path.join(
      app.getPath('userData'),
      'models',
      'alignment',
      'wav2vec2-zh-cn-int8.onnx',
    )
    console.log('[smoke] forking worker, model=', modelPath)
    const child = utilityProcess.fork(
      path.join(__dirname, 'alignment-worker.cjs'),
      [modelPath],
      { stdio: 'inherit' },
    )
    child.on('message', (msg) => {
      console.log('[smoke] worker →', msg)
      if ((msg as { ready?: boolean })?.ready) {
        const arr = new Float32Array(1024)
        for (let i = 0; i < arr.length; i++) arr[i] = i / 1024
        child.postMessage(arr)
      }
    })
    child.on('exit', (code) => {
      console.log('[smoke] worker exit code=', code)
    })
  }

  Menu.setApplicationMenu(null)
  // Ensure Dock icon is visible on macOS
  if (process.platform === 'darwin' && app.dock) {
    app.dock.show()
  }

  createMainWindow()
  createTray()
  if (isOverlayEnabled) {
    ensureOverlayWindow()
  }

  // Overlay mouse-event forwarding for interactive buttons
  ipcMain.on(IPC.OVERLAY_MOUSE_ENTER, () => {
    overlayWindow?.setIgnoreMouseEvents(false)
  })
  ipcMain.on(IPC.OVERLAY_MOUSE_LEAVE, () => {
    overlayWindow?.setIgnoreMouseEvents(true, { forward: true })
  })

  screen.on('display-metrics-changed', () => {
    if (overlayWindow?.isVisible()) {
      positionOverlayWindow()
    }
  })

  let toggleRecording = async () => { }
  let cancelRecording: () => Promise<{ ok?: true; error?: string }> = async () => ({ error: 'Not recording' })
  const ipcController = registerIpcHandlers(
    store,
    whisperManager,
    whisperServerManager,
    () => mainWindow,
    {
      onTriggerHotkeyChanged: (hotkey: string) => {
        registerGlobalShortcut(hotkey, toggleRecording)
      },
      onShowStatusOverlayChanged: (enabled: boolean) => {
        isOverlayEnabled = enabled
        syncOverlayWindow()
      },
      onRecordingStatusChanged: (status: string) => {
        if (status === 'recording' || status === 'processing' || status === 'idle' || status === 'preparing') {
          currentRecordingStatus = status
          syncOverlayWindow()
          if (status === 'recording') {
            const success = cancelShortcutManager.register('Esc', () => {
              void cancelRecording()
            })
            if (!success) {
              console.error('VoiceTypePro: failed to register shortcut Esc')
            }
          } else {
            cancelShortcutManager.unregister()
          }
        }
      },
      onSettingChanged: (key, _value, settings) => {
        if (
          key === 'useWhisperServer' ||
          key === 'whisperModel' ||
          key === 'whisperComputeType' ||
          key === 'customModelFolder' ||
          key === 'whisperServerAutoStandby' ||
          key === 'whisperServerIdleTimeoutMinutes'
        ) {
          whisperServerManager.onSettingsChanged(settings, key)
        }
        if (key === 'whisperComputeType') {
          onLocalLlmConfigChanged()
        }
      }
    }
  )
  toggleRecording = ipcController.toggleRecording
  cancelRecording = ipcController.cancelRecording
  registerGlobalShortcut(store.getSettings().triggerHotkey, toggleRecording)
})

app.on('window-all-closed', () => {
  // Keep running in tray on all platforms
  // Do not quit
})

app.on('activate', () => {
  if (mainWindow === null) {
    createMainWindow()
  }
})

app.on('will-quit', () => {
  shortcutManager.unregisterAll()
  cancelShortcutManager.unregisterAll()
  void whisperServerManager.dispose()
  // 不要在 quit 時 dispose 本地 LLM：node-llama-cpp 的 native dispose
  // 會與 Electron 拆除 main process 互相競爭，ggml/Metal context 拆到一半
  // 拋出未捕獲的 C++ 例外 → SIGABRT。OS 會回收 process 記憶體/GPU。
  // disposeLocalLLM() 仍保留給切換模型、重新下載等 app 仍在執行時的場景。
})

---
name: build-windows
description: Use when user says "打包Windows", "build win", "build exe", or wants to create a Windows distributable
---

# Build Windows .exe

Build VoiceTypePro for Windows distribution.

## Steps

1. Ensure all dependencies are installed:
   ```bash
   npm install
   ```

2. Build the Electron app:
   ```bash
   npm run build
   ```

3. Package as .exe (NSIS installer):
   ```bash
   npx electron-builder --win --config electron-builder.yml
   ```

4. Output will be in `dist/` directory

## Notes
- Can cross-compile from macOS using Wine (install via `brew install --cask wine-stable`)
- For native Windows builds, run on a Windows machine or CI
- Code signing: set `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD` for production

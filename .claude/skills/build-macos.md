---
name: build-macos
description: Use when user says "打包Mac", "build mac", "build dmg", or wants to create a macOS distributable
---

# Build macOS .dmg

Build VoiceTypePro for macOS distribution.

## Steps

1. Ensure all dependencies are installed:
   ```bash
   npm install
   ```

2. Build the Electron app:
   ```bash
   npm run build
   ```

3. Package as .dmg:
   ```bash
   npx electron-builder --mac --config electron-builder.yml
   ```

4. Output will be in `dist/` directory

## Notes
- Requires macOS to build .dmg
- Code signing: set `CSC_LINK` and `CSC_KEY_PASSWORD` env vars for production
- For unsigned dev builds, add `"mac": { "identity": null }` to electron-builder.yml

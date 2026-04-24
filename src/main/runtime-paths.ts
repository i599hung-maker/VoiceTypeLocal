import { join } from 'path'

export type BinaryPathContext = {
  appPath: string
  baseDir: string
  cwd: string
  isPackaged: boolean
  resourcesPath?: string
}

export function getBinaryPathCandidates(
  relativePath: string,
  context: BinaryPathContext
): string[] {
  const candidates: string[] = []

  if (context.isPackaged) {
    if (context.resourcesPath) {
      candidates.push(join(context.resourcesPath, 'app.asar.unpacked', relativePath))
      candidates.push(join(context.resourcesPath, relativePath))
    }

    if (context.appPath.includes('app.asar')) {
      candidates.push(join(context.appPath.replace('app.asar', 'app.asar.unpacked'), relativePath))
    }

    candidates.push(join(context.appPath, relativePath))
  }

  candidates.push(join(context.cwd, relativePath))
  candidates.push(join(context.baseDir, '..', '..', relativePath))

  return [...new Set(candidates)]
}

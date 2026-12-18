import { promises as fs } from 'node:fs'
import { isAbsolute, join, posix, win32 } from 'node:path'
import { readJsonWithBackup, writeFileAtomic, SerialQueue } from './atomicFile'

/**
 * Where audio that was left in place lives (issue #13): the path rules shared
 * by the import, the library and the media protocol, and the list of folders
 * this installation may read audio from.
 *
 * The functions take the platform as an argument so that the Windows rules are
 * tested on Linux and the other way round.
 */

type Platform = NodeJS.Platform

const pathOf = (platform: Platform): typeof win32 => (platform === 'win32' ? win32 : posix)

/** File names compare without regard to case on Windows and (by default) on macOS. */
export const foldPath = (path: string, platform: Platform = process.platform): string =>
  platform === 'win32' || platform === 'darwin' ? path.toLowerCase() : path

/** True when `child` is `root` or lies below it. Both must be absolute. */
export function isWithin(root: string, child: string, platform: Platform = process.platform): boolean {
  const p = pathOf(platform)
  const rel = p.relative(foldPath(root, platform), foldPath(child, platform))
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel))
}

/**
 * Paths that are never audio to serve, whatever a library.json says: anything
 * that is not absolute, Windows device and namespace paths (`\\.\`, `\\?\`),
 * and a name with an alternate data stream (`file.mp3:hidden`).
 */
export function isForbiddenAudioPath(path: string, platform: Platform = process.platform): boolean {
  if (typeof path !== 'string' || path === '' || path.length > 4096 || path.includes('\0')) return true
  if (!pathOf(platform).isAbsolute(path)) return true
  if (platform !== 'win32') return false
  const normal = path.replace(/\//g, '\\')
  if (normal.startsWith('\\\\?\\') || normal.startsWith('\\\\.\\')) return true
  // The only colon a Windows path may hold is the one after the drive letter.
  return normal.indexOf(':', /^[A-Za-z]:/.test(normal) ? 2 : 0) !== -1
}

/** A file on another machine (`\\server\share\…`). Such files are copied even when files are left in place. */
export function isNetworkPath(path: string, platform: Platform = process.platform): boolean {
  if (platform !== 'win32') return false
  const normal = path.replace(/\//g, '\\')
  return normal.startsWith('\\\\') && !normal.startsWith('\\\\?\\') && !normal.startsWith('\\\\.\\')
}

const POSIX_MOUNTS = [/^\/Volumes\/[^/]+/, /^\/run\/media\/[^/]+\/[^/]+/, /^\/media\/[^/]+\/[^/]+/, /^\/mnt\/[^/]+/]

/**
 * The folder whose absence means "the drive is not connected" rather than
 * "the file is gone": the drive letter on Windows, the mount point of a
 * removable volume on macOS and Linux, else the root.
 */
export function volumeRootOf(path: string, platform: Platform = process.platform): string {
  if (platform === 'win32') return win32.parse(path).root || path
  for (const mount of POSIX_MOUNTS) {
    const match = mount.exec(path)
    if (match) return match[0]
  }
  return '/'
}

/** What to call a volume in a sentence: "E:", "DJSTICK". Empty for the system volume of macOS and Linux. */
export function volumeNameOf(path: string, platform: Platform = process.platform): string {
  const root = volumeRootOf(path, platform)
  if (platform === 'win32') return root.replace(/[\\/]+$/, '')
  return root === '/' ? '' : posix.basename(root)
}

const TRUST_FILE = 'trusted-folders.json'
const MAX_TRUSTED = 2000

/**
 * Folders this installation may read audio from. A library.json can come from
 * anywhere (another computer, a backup, a hand edit) and name any path; a file
 * is only served when it lies inside the library folder or inside a folder the
 * DJ has pointed at on this computer, with an import or a native folder dialog.
 *
 * Kept in the app's own data folder, not in the library and not in the
 * settings: nothing the window sends can write it except by importing.
 * Folders are stored as their real paths, so a link cannot lead out of one.
 */
export class TrustedFolders {
  private folders: string[] = []
  private readonly queue = new SerialQueue()
  private readonly filePath: string | null

  /** @param dir folder holding trusted-folders.json; without one the list lives in memory (tests). */
  constructor(dir?: string) {
    this.filePath = dir ? join(dir, TRUST_FILE) : null
  }

  async load(): Promise<void> {
    if (!this.filePath) return
    const read = await readJsonWithBackup(this.filePath, (raw): string[] => {
      const folders = typeof raw === 'object' && raw !== null ? (raw as { folders?: unknown }).folders : undefined
      if (!Array.isArray(folders)) throw new Error('trusted-folders.json has no folder list')
      return folders.filter((item): item is string => typeof item === 'string' && isAbsolute(item) && !isForbiddenAudioPath(item)).slice(0, MAX_TRUSTED)
    })
    this.folders = read.value ?? []
  }

  list(): string[] {
    return [...this.folders]
  }

  /** Whether a real path lies inside a trusted folder. */
  covers(realPath: string): boolean {
    return this.folders.some((folder) => isWithin(folder, realPath))
  }

  /** Trusts these folders (and everything below them). Folders that do not exist are passed over. */
  async add(folders: readonly string[]): Promise<void> {
    const real: string[] = []
    for (const folder of folders) {
      if (isForbiddenAudioPath(folder)) continue
      const resolved = await fs.realpath(folder).catch(() => null)
      if (resolved) real.push(resolved)
    }
    if (real.every((folder) => this.covers(folder))) return
    await this.queue.run(async () => {
      let next = [...this.folders]
      for (const folder of real) {
        if (next.some((known) => isWithin(known, folder))) continue
        // A parent makes its children redundant.
        next = next.filter((known) => !isWithin(folder, known))
        next.push(folder)
      }
      next = next.slice(-MAX_TRUSTED)
      if (this.filePath) await writeFileAtomic(this.filePath, JSON.stringify({ folders: next }, null, 2), { keepBackup: true })
      this.folders = next
    })
  }

  flush(): Promise<void> {
    return this.queue.idle()
  }
}

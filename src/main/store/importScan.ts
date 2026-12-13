import { promises as fs } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import type { ImportSkip } from '@shared/types'
import { isAudioFileName } from './audioFiles'

/** Deep enough for Genre/Label/Year/Release trees; a bound against pathological nesting. */
const MAX_DEPTH = 12
/** Far above any real track (a 2-hour 24/96 WAV is 4 GB and does not decode in one piece anyway). */
export const MAX_AUDIO_FILE_BYTES = 2 * 1024 * 1024 * 1024

/** Folders that hold no music a human put there. Compared case-insensitively. */
const SKIPPED_FOLDERS = new Set(['$recycle.bin', 'system volume information', '__macosx', 'node_modules'])
/** Files every OS scatters through music folders; passed over without a word, like dot-files. */
const SILENT_FILES = new Set(['thumbs.db', 'desktop.ini', 'ehthumbs.db'])
/**
 * Non-audio files listed by name; the rest are only counted. Someone who drops their whole Documents folder would
 * otherwise have every file in it named in a result that is held in memory and sent to the window.
 */
export const MAX_NAMED_NOT_AUDIO = 500

export interface ScannedFile {
  path: string
  sizeBytes: number
  /**
   * Name of the top-level folder (as given by the human) this file was found
   * under; absent for a file that was itself dropped or picked.
   */
  topFolder?: string
}

export interface ScanResult {
  files: ScannedFile[]
  skipped: ImportSkip[]
}

export interface ScanOptions {
  signal?: AbortSignal
  /** Called as audio files are found, with the running count, so the UI can show the scan is alive. */
  onFound?(count: number): void
  /** Folders never to walk into (the library's own), as absolute paths. */
  exclude?: readonly string[]
  /** Stop collecting after this many audio files; the excess is reported once as `too-many`. */
  maxFiles: number
}

const fold = (path: string): string => (process.platform === 'win32' ? path.toLowerCase() : path)

/**
 * Turns what the human dropped or picked (files, folders, or a mix) into the
 * list of audio files to import. Folders are walked to any depth; nothing is
 * followed out of them (symbolic links and junctions are passed over), and a
 * folder that cannot be read costs only itself. Never throws for anything it
 * finds on disk: what was not taken is in `skipped`, with the reason.
 */
/** Playlist files from other players (M3U, M3U8, PLS, Serato and rekordbox exports are folders or databases, not files). */
const PLAYLIST_FILE = /\.(m3u8?|pls)$/i

export async function scanSources(paths: readonly string[], options: ScanOptions): Promise<ScanResult> {
  const files: ScannedFile[] = []
  const skipped: ImportSkip[] = []
  const seenFiles = new Set<string>()
  const seenDirs = new Set<string>()
  const excluded = (options.exclude ?? []).map((dir) => fold(resolve(dir)))
  let overflow = 0
  let namedNotAudio = 0
  let unnamedNotAudio = 0
  const notAudio = (name: string): void => {
    // A playlist file is the one non-audio file a DJ meant to bring: say what became of it rather than "not audio".
    if (PLAYLIST_FILE.test(name)) {
      skipped.push({ name, reason: 'not-audio', detail: 'A playlist file: playlists are not imported yet. Import the folder its tracks are in; each folder becomes a playlist.' })
      return
    }
    if (namedNotAudio < MAX_NAMED_NOT_AUDIO) {
      namedNotAudio++
      skipped.push({ name, reason: 'not-audio' })
    } else unnamedNotAudio++
  }

  const isExcluded = (dir: string): boolean =>
    excluded.some((root) => {
      const rel = relative(root, fold(dir))
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    })

  const takeFile = (path: string, sizeBytes: number, topFolder: string | undefined): void => {
    const name = basename(path)
    if (!isAudioFileName(name)) {
      notAudio(name)
      return
    }
    if (sizeBytes === 0) {
      skipped.push({ name, reason: 'empty', detail: 'The file is empty (0 bytes); the download probably never finished.' })
      return
    }
    if (sizeBytes > MAX_AUDIO_FILE_BYTES) {
      skipped.push({ name, reason: 'too-large', detail: 'Larger than 2 GB.' })
      return
    }
    const key = fold(path)
    if (seenFiles.has(key)) return
    seenFiles.add(key)
    if (files.length >= options.maxFiles) {
      overflow++
      return
    }
    files.push({ path, sizeBytes, ...(topFolder !== undefined ? { topFolder } : {}) })
    options.onFound?.(files.length)
  }

  const walk = async (root: string, topFolder: string): Promise<void> => {
    // Iterative, so the depth of the tree never becomes the depth of the stack.
    const pending: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }]
    while (pending.length > 0) {
      if (options.signal?.aborted) return
      const { dir, depth } = pending.pop() as { dir: string; depth: number }
      if (isExcluded(dir)) continue
      // The real path guards against a junction that leads back up the tree.
      const real = await fs.realpath(dir).catch(() => dir)
      if (seenDirs.has(fold(real))) continue
      seenDirs.add(fold(real))
      let entries: import('node:fs').Dirent[]
      try {
        entries = await fs.readdir(dir, { withFileTypes: true })
      } catch {
        skipped.push({ name: basename(dir), reason: 'unreadable', detail: 'The folder could not be opened.' })
        continue
      }
      // Name order, so a folder's tracks land in the playlist the way the file manager lists them.
      entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
      const subfolders: string[] = []
      for (const entry of entries) {
        if (options.signal?.aborted) return
        const name = entry.name
        if (name.startsWith('.') || SILENT_FILES.has(name.toLowerCase())) continue
        const full = join(dir, name)
        if (entry.isSymbolicLink()) continue
        if (entry.isDirectory()) {
          if (SKIPPED_FOLDERS.has(name.toLowerCase())) continue
          if (depth + 1 > MAX_DEPTH) {
            skipped.push({ name, reason: 'unreadable', detail: `Folders nested more than ${MAX_DEPTH} deep are not searched.` })
            continue
          }
          subfolders.push(full)
        } else if (entry.isFile()) {
          if (!isAudioFileName(name)) {
            notAudio(name)
            continue
          }
          const stat = await fs.stat(full).catch(() => null)
          if (!stat) skipped.push({ name, reason: 'unreadable', detail: 'The file could not be read.' })
          else takeFile(full, stat.size, topFolder)
        }
      }
      // Pushed in reverse so the stack pops them in name order.
      for (let i = subfolders.length - 1; i >= 0; i--) pending.push({ dir: subfolders[i], depth: depth + 1 })
    }
  }

  for (const given of paths) {
    if (options.signal?.aborted) break
    const path = resolve(given)
    const stat = await fs.lstat(path).catch(() => null)
    if (!stat) {
      skipped.push({ name: basename(path), reason: 'unreadable', detail: 'It is no longer there.' })
    } else if (stat.isSymbolicLink()) {
      // What the human named explicitly is followed once; links found inside folders are not.
      const target = await fs.stat(path).catch(() => null)
      if (target?.isDirectory()) await walk(path, basename(path))
      else if (target?.isFile()) takeFile(path, target.size, undefined)
      else skipped.push({ name: basename(path), reason: 'unreadable', detail: 'The link points nowhere.' })
    } else if (stat.isDirectory()) {
      await walk(path, basename(path) || path)
    } else if (stat.isFile()) {
      takeFile(path, stat.size, undefined)
    } else {
      skipped.push({ name: basename(path), reason: 'unreadable', detail: 'It is not a file or a folder.' })
    }
  }

  if (unnamedNotAudio > 0) {
    skipped.push({ name: `${unnamedNotAudio} more file${unnamedNotAudio === 1 ? '' : 's'}`, reason: 'not-audio', count: unnamedNotAudio })
  }
  if (overflow > 0) {
    skipped.push({
      name: `${overflow} more file${overflow === 1 ? '' : 's'}`,
      reason: 'too-many',
      detail: `One import takes at most ${options.maxFiles} files. Import the rest in a second go.`,
      // So the summary counts the files left out, not this one line.
      count: overflow,
    })
  }
  return { files, skipped }
}

import { promises as fs } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import type { KeptDownloadInfo, RecordId } from '@shared/types'
import { pathExists, writeFileAtomic } from './atomicFile'

/**
 * Purchases that were downloaded but could not be attached to their record
 * are kept in `<library>/downloads` (README 7c). Next to each kept file sits a
 * small sidecar, `<file name>.kept.json`, saying which record the file was
 * meant for, so the offer to attach it survives a restart and travels with
 * the library when it is moved (LibraryStore.moveTo copies this folder). The sidecar holds no path: the file it
 * describes is the one beside it.
 */

const DOWNLOADS_DIR = 'downloads'
const SIDECAR_SUFFIX = '.kept.json'
const MAX_MESSAGE = 2000

export const downloadsDirOf = (libraryDir: string): string => join(libraryDir, DOWNLOADS_DIR)

export const sidecarPathOf = (keptFilePath: string): string => `${keptFilePath}${SIDECAR_SUFFIX}`

export const isSidecarName = (fileName: string): boolean => fileName.endsWith(SIDECAR_SUFFIX)

interface Sidecar {
  recordId: RecordId
  keptAt: string
  message?: string
}

function parseSidecar(text: string): Sidecar | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const { recordId, keptAt, message } = value as Record<string, unknown>
  if (typeof recordId !== 'string' || recordId === '' || recordId.length > 200) return null
  if (typeof keptAt !== 'string' || Number.isNaN(Date.parse(keptAt))) return null
  return { recordId, keptAt, ...(typeof message === 'string' ? { message: message.slice(0, MAX_MESSAGE) } : {}) }
}

/** Notes which record a kept file was meant for. `keptFilePath` is the file already in the downloads folder. */
export async function rememberKeptDownload(keptFilePath: string, recordId: RecordId, message?: string, now = new Date()): Promise<void> {
  const sidecar: Sidecar = { recordId, keptAt: now.toISOString(), ...(message ? { message: message.slice(0, MAX_MESSAGE) } : {}) }
  await writeFileAtomic(sidecarPathOf(keptFilePath), JSON.stringify(sidecar, null, 2))
}

/**
 * Every kept file that still has its note, oldest first. A note whose file is
 * gone (attached, moved or deleted by hand) is removed; one that cannot be
 * read is left alone and skipped, like any other stray file in the folder.
 */
export async function listKeptDownloads(libraryDir: string): Promise<KeptDownloadInfo[]> {
  const dir = downloadsDirOf(libraryDir)
  let names: string[]
  try {
    names = await fs.readdir(dir)
  } catch {
    return []
  }
  const kept: KeptDownloadInfo[] = []
  for (const name of names.filter(isSidecarName).sort()) {
    const sidecarPath = join(dir, name)
    const filePath = sidecarPath.slice(0, -SIDECAR_SUFFIX.length)
    if (!(await pathExists(filePath))) {
      await fs.rm(sidecarPath, { force: true }).catch(() => undefined)
      continue
    }
    const sidecar = parseSidecar(await fs.readFile(sidecarPath, 'utf8').catch(() => ''))
    if (!sidecar) continue
    kept.push({ recordId: sidecar.recordId, filePath, keptAt: sidecar.keptAt, ...(sidecar.message ? { message: sidecar.message } : {}) })
  }
  return kept.sort((a, b) => a.keptAt.localeCompare(b.keptAt))
}

/**
 * Whether `filePath` is a kept download of this library: a file directly in
 * its downloads folder that has a note beside it. Nothing else may be removed
 * through `forgetKeptDownload`, whatever path a caller hands in.
 */
export async function isKeptDownload(libraryDir: string, filePath: string): Promise<boolean> {
  const full = resolve(filePath)
  if (dirname(full) !== resolve(downloadsDirOf(libraryDir)) || isSidecarName(basename(full))) return false
  return pathExists(sidecarPathOf(full))
}

/**
 * Stops offering a kept download. With `removeFile` the file goes too (it has
 * been attached, so the library holds its own copy); without, only the note
 * is removed and the file stays where the human can find it.
 */
export async function forgetKeptDownload(libraryDir: string, filePath: string, removeFile: boolean): Promise<boolean> {
  if (!(await isKeptDownload(libraryDir, filePath))) return false
  const full = resolve(filePath)
  // The note goes last: if removing the file fails, the download is still on offer rather than silently orphaned.
  if (removeFile) await fs.rm(full, { force: true, maxRetries: 5, retryDelay: 60 })
  await fs.rm(sidecarPathOf(full), { force: true })
  return true
}

/** Stops offering every kept download meant for `recordId`; the files stay. Returns how many notes were removed. */
export async function dismissKeptDownloadsOf(libraryDir: string, recordId: RecordId): Promise<number> {
  let dismissed = 0
  for (const kept of await listKeptDownloads(libraryDir)) {
    if (kept.recordId === recordId && (await forgetKeptDownload(libraryDir, kept.filePath, false))) dismissed++
  }
  return dismissed
}

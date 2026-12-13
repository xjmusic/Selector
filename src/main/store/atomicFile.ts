import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'

export const backupPathOf = (filePath: string): string => `${filePath}.bak`

let tempCounter = 0

const isErrno = (error: unknown, ...codes: string[]): boolean =>
  typeof error === 'object' && error !== null && codes.includes((error as NodeJS.ErrnoException).code ?? '')

export async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.access(path)
    return true
  } catch {
    return false
  }
}

/**
 * Windows refuses to replace a file that another process (antivirus, search
 * indexer, a backup tool) has open for a moment; those failures are transient.
 */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to)
      return
    } catch (error) {
      if (attempt >= 8 || !isErrno(error, 'EPERM', 'EACCES', 'EBUSY')) throw error
      await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)))
    }
  }
}

export interface AtomicWriteOptions {
  /** Keep the file being replaced as `<file>.bak`. */
  keepBackup?: boolean
  /** POSIX permission bits for the new file. */
  mode?: number
}

/**
 * Replaces `filePath` so that a crash at any instant leaves either the old or
 * the new content readable: the data is written and flushed to a temp file in
 * the same directory, the previous version is renamed to `.bak`, then the temp
 * file is renamed into place. Between the two renames only the `.bak` exists,
 * which `readJsonWithBackup` treats as the current version.
 */
export async function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  await fs.mkdir(dirname(filePath), { recursive: true })
  const tempPath = `${filePath}.tmp-${process.pid}-${++tempCounter}`
  try {
    const handle = await fs.open(tempPath, 'w', options.mode ?? 0o644)
    try {
      await handle.writeFile(data)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (options.keepBackup && (await pathExists(filePath))) {
      await renameWithRetry(filePath, backupPathOf(filePath))
    }
    await renameWithRetry(tempPath, filePath)
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export type JsonSource = 'primary' | 'backup' | 'none'

export interface JsonReadResult<T> {
  value: T | null
  source: JsonSource
  /** The primary file existed but could not be used. */
  primaryCorrupt: boolean
  /** A file existed but neither it nor its backup could be used. */
  unrecoverable: boolean
}

async function readParsed<T>(
  path: string,
  parse: (raw: unknown) => T,
  isFatal?: (error: unknown) => boolean,
): Promise<{ found: boolean; value: T | null }> {
  let text: string
  try {
    text = await fs.readFile(path, 'utf8')
  } catch (error) {
    if (isErrno(error, 'ENOENT')) return { found: false, value: null }
    throw error
  }
  try {
    return { found: true, value: parse(JSON.parse(text)) }
  } catch (error) {
    if (isFatal?.(error)) throw error
    return { found: true, value: null }
  }
}

/**
 * Reads a JSON file written by `writeFileAtomic`, falling back to its `.bak`
 * when the primary is missing or does not pass `parse` (which must throw on
 * malformed content). Errors for which `isFatal` returns true are rethrown
 * instead of being treated as corruption (e.g. "written by a newer version").
 */
export async function readJsonWithBackup<T>(
  filePath: string,
  parse: (raw: unknown) => T,
  isFatal?: (error: unknown) => boolean,
): Promise<JsonReadResult<T>> {
  const primary = await readParsed(filePath, parse, isFatal)
  if (primary.value !== null) return { value: primary.value, source: 'primary', primaryCorrupt: false, unrecoverable: false }
  const backup = await readParsed(backupPathOf(filePath), parse, isFatal)
  if (backup.value !== null) {
    return { value: backup.value, source: 'backup', primaryCorrupt: primary.found, unrecoverable: false }
  }
  return {
    value: null,
    source: 'none',
    primaryCorrupt: primary.found,
    unrecoverable: primary.found || backup.found,
  }
}

/** Runs async jobs strictly one after another; a failed job does not block the next. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job, job)
    this.tail = result.catch(() => undefined)
    return result
  }

  /** Resolves once everything queued so far has settled. */
  idle(): Promise<void> {
    return this.tail.then(() => undefined)
  }
}

/** Moves a file, falling back to copy + delete across volumes. */
export async function moveFile(from: string, to: string): Promise<void> {
  try {
    await renameWithRetry(from, to)
  } catch (error) {
    if (!isErrno(error, 'EXDEV', 'EPERM', 'EACCES', 'EBUSY')) throw error
    await fs.copyFile(from, to)
    await fs.rm(from, { force: true }).catch(() => undefined)
  }
}

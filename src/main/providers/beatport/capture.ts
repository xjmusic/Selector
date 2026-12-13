import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { extname, join } from 'node:path'
import type { AcquireStatus, RecordId } from '@shared/types'
import { moveFile, pathExists } from '../../store/atomicFile'
import { isAudioFileName, sanitiseFileName } from '../../store/audioFiles'
import { isSidecarName, rememberKeptDownload } from '../../store/keptDownloads'
import { messageOf } from '../http'
import { downloadNameMatches } from './rules'

/**
 * The slice of Electron's DownloadItem the capture uses, so the state machine
 * below runs under vitest with a hand-driven fake.
 */
export interface DownloadLike {
  getFilename(): string
  getTotalBytes(): number
  getReceivedBytes(): number
  setSavePath(path: string): void
  cancel(): void
  on(event: 'updated', listener: (event: unknown, state: 'progressing' | 'interrupted') => void): unknown
  once(event: 'done', listener: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void): unknown
}

export interface CaptureDeps {
  /** Where in-flight downloads are written (under userData, never inside the library). */
  tempDir: string
  /** Where files that cannot be attached automatically are kept for the user; read per use because the library can move. */
  downloadsDir(): string
  /** In the app: `library.attachDownloadedAudio`. Consumes the temp file on success. */
  attach(recordId: RecordId, tempPath: string, info: { origin: 'beatport'; beatportUrl?: string; fileName: string }): Promise<unknown>
  emit(status: AcquireStatus): void
  /** Whether the user can still retry inside the Beatport window. */
  windowOpen(): boolean
  /** Title and artists of a record, to judge whether a download can be its audio; undefined if the record is gone. */
  describe(recordId: RecordId): { title: string; artists: readonly string[] } | undefined
  /**
   * Last resort for a finished download that could be placed neither in the
   * library nor in its downloads folder (the library drive is full or gone).
   * Unlike `tempDir`, nothing ever empties this folder automatically.
   */
  rescueDir: string
}

type Stage = 'searching' | 'awaiting-purchase' | 'downloading' | 'importing'

interface Armed {
  recordId: RecordId
  stage: Stage
  item?: DownloadLike
}

/**
 * README 7c: while a record is "armed", the next file the Beatport window
 * downloads is taken to be that record's audio, provided its name does not
 * plainly belong to another track (see `downloadNameMatches`); a file that
 * looks like something else is kept in downloads/ for the human to decide.
 *
 *   arm ─► searching ─► awaiting-purchase ─► downloading ─► importing ─► imported
 *                │              │                 │              └────► error (kept in downloads/)
 *                └──────────────┴─► cancelled     └─► awaiting-purchase (interrupted; retry in the window)
 *
 * Only one record is armed at a time. The capture never drives the page: the
 * human finds the track, confirms the purchase and starts the download.
 */
export class DownloadCapture {
  private armed: Armed | null = null
  /** Tail of the asynchronous file work, so callers (and tests) can wait for it. */
  private work: Promise<void> = Promise.resolve()

  constructor(private readonly deps: CaptureDeps) {}

  get armedRecordId(): RecordId | null {
    return this.armed?.recordId ?? null
  }

  /** Resolves once every import or clean-up started so far has finished. */
  settled(): Promise<void> {
    return this.work
  }

  private enqueue(job: () => Promise<void>): void {
    this.work = this.work.then(job).catch(() => undefined)
  }

  /** Arms capture for `recordId`, cancelling whichever other record was armed. */
  arm(recordId: RecordId): void {
    const current = this.armed
    if (current?.recordId === recordId) {
      // Searching again for the same record must not throw away a download that is already running.
      if (current.stage === 'searching' || current.stage === 'awaiting-purchase') {
        current.stage = 'searching'
        this.deps.emit({ recordId, stage: 'searching' })
      }
      return
    }
    if (current) this.release(current, 'Another record is now being searched for on Beatport.')
    this.armed = { recordId, stage: 'searching' }
    this.deps.emit({ recordId, stage: 'searching' })
  }

  /** The search page has loaded: from here on the app is waiting for the human. */
  pageReady(): void {
    const current = this.armed
    if (current?.stage !== 'searching') return
    current.stage = 'awaiting-purchase'
    this.deps.emit({
      recordId: current.recordId,
      stage: 'awaiting-purchase',
      message: 'Buy and download the track in the Beatport window. XJ Selector imports the file as soon as it arrives.',
    })
  }

  /** True while a file is arriving or being imported: the window must not be navigated away under it. */
  get busy(): boolean {
    return this.armed?.stage === 'downloading' || this.armed?.stage === 'importing'
  }

  /** The search page could not be shown at all (offline, Beatport down): nothing to wait for. */
  searchFailed(message: string): void {
    const current = this.armed
    if (current?.stage !== 'searching') return
    this.armed = null
    this.deps.emit({ recordId: current.recordId, stage: 'error', message })
  }

  /** `acquire.cancel`. A file that is already being imported is past the point of no return and is left to finish. */
  cancel(recordId: RecordId): void {
    const current = this.armed
    if (!current || current.recordId !== recordId || current.stage === 'importing') return
    this.release(current)
  }

  /**
   * The Beatport window was closed. Waiting states are cancelled; a download
   * already under way belongs to the session, not the window, and is allowed
   * to finish so a purchase is never thrown away.
   */
  windowClosed(): void {
    const current = this.armed
    if (!current || current.stage === 'downloading' || current.stage === 'importing') return
    this.release(current, 'The Beatport window was closed.')
  }

  private release(current: Armed, message?: string): void {
    if (this.armed === current) this.armed = null
    // The item's own `done` handler removes the partial file.
    current.item?.cancel()
    this.deps.emit({ recordId: current.recordId, stage: 'cancelled', ...(message ? { message } : {}) })
  }

  /**
   * Offer a download that just started in the Beatport session. Returns false
   * (and leaves the item untouched, so Electron shows its normal save dialog)
   * when nothing is armed or the armed record already has its download.
   */
  handleDownload(item: DownloadLike, pageUrl?: string): boolean {
    const current = this.armed
    if (!current || current.stage === 'downloading' || current.stage === 'importing') return false

    const fileName = sanitiseFileName(item.getFilename()) || 'download'
    // The random prefix keeps two downloads of one name apart; the real name is passed on separately.
    const tempPath = join(this.deps.tempDir, `${randomUUID()}-${fileName}`)
    item.setSavePath(tempPath)
    current.stage = 'downloading'
    current.item = item
    const { recordId } = current
    this.deps.emit({ recordId, stage: 'downloading', progress: 0, message: fileName })

    let lastPercent = 0
    item.on('updated', (_event, state) => {
      if (this.armed !== current || state !== 'progressing') return
      const total = item.getTotalBytes()
      if (total <= 0) return
      const percent = Math.min(99, Math.floor((item.getReceivedBytes() / total) * 100))
      // One event per whole percent: Electron reports far more often than a progress bar can show.
      if (percent <= lastPercent) return
      lastPercent = percent
      this.deps.emit({ recordId, stage: 'downloading', progress: percent / 100, message: fileName })
    })

    item.once('done', (_event, state) => {
      delete current.item
      if (this.armed !== current) {
        // Cancelled or superseded while downloading: nobody wants this file any more.
        this.enqueue(() => fs.rm(tempPath, { force: true }))
        return
      }
      if (state === 'completed') {
        current.stage = 'importing'
        this.enqueue(() => this.finish(current, tempPath, fileName, pageUrl))
        return
      }
      this.enqueue(() => fs.rm(tempPath, { force: true }))
      if (this.deps.windowOpen()) {
        current.stage = 'awaiting-purchase'
        this.deps.emit({
          recordId,
          stage: 'awaiting-purchase',
          message: 'The download did not finish. Start it again in the Beatport window.',
        })
      } else {
        this.armed = null
        this.deps.emit({ recordId, stage: 'error', message: 'The download did not finish. Search for the record on Beatport again to retry.' })
      }
    })
    return true
  }

  private async finish(current: Armed, tempPath: string, fileName: string, pageUrl?: string): Promise<void> {
    const { recordId } = current
    try {
      if (!isAudioFileName(fileName)) {
        const kept = await this.keep(tempPath, fileName)
        const kind = extname(fileName).toLowerCase() === '.zip' ? 'a zip archive' : 'not an audio file XJ Selector can play'
        const message = `Beatport delivered "${fileName}", which is ${kind}. It was saved to ${kept}. Extract or convert it, then attach the audio file to the record manually.`
        await this.remember(kept, recordId, message)
        this.deps.emit({ recordId, stage: 'error', message, filePath: kept })
        return
      }
      const wanted = this.deps.describe(recordId)
      if (wanted && !downloadNameMatches(fileName, wanted)) {
        // Probably another purchase from the same cart or downloads page. Attaching would replace the record's
        // audio and reset its preparation on a guess, so the human confirms with one click instead.
        const kept = await this.keep(tempPath, fileName)
        const message = `Beatport delivered "${fileName}", whose name does not look like "${wanted.title}", so it was not attached. It was saved to ${kept}. Attach it if it is the right file after all, or use Find on Beatport again and download the right one.`
        await this.remember(kept, recordId, message)
        this.deps.emit({ recordId, stage: 'error', message, filePath: kept })
        return
      }
      try {
        await this.deps.attach(recordId, tempPath, { origin: 'beatport', fileName, ...(pageUrl ? { beatportUrl: pageUrl } : {}) })
        this.deps.emit({ recordId, stage: 'imported', progress: 1, message: fileName })
      } catch (error) {
        // The purchase is made; whatever went wrong, the file must survive for a manual attach.
        const kept = (await pathExists(tempPath)) ? await this.keep(tempPath, fileName) : undefined
        const message = `The download could not be attached to the record: ${messageOf(error)}${kept ? ` The file was saved to ${kept}; attach it manually.` : ''}`
        if (kept) await this.remember(kept, recordId, message)
        this.deps.emit({
          recordId,
          stage: 'error',
          message,
          // Lets the library screen offer the attach as one click instead of a path to copy.
          ...(kept ? { filePath: kept } : {}),
        })
      }
    } catch (error) {
      // Not even the downloads folder took it. The temp folder is emptied at the next start, so the file must leave it.
      const where = await this.rescue(tempPath, fileName)
      this.deps.emit({ recordId, stage: 'error', message: `The download could not be saved to the library: ${messageOf(error)} ${where}` })
    } finally {
      if (this.armed === current) this.armed = null
    }
  }

  /** Moves a finished download into the library's downloads folder under a name not yet taken; returns the new path. */
  private async keep(tempPath: string, downloadedName: string): Promise<string> {
    // A download that happens to be named like one of the notes written beside kept files must not be mistaken for one.
    const fileName = isSidecarName(downloadedName) ? `${downloadedName}.download` : downloadedName
    const dir = this.deps.downloadsDir()
    await fs.mkdir(dir, { recursive: true })
    const extension = extname(fileName)
    const stem = extension ? fileName.slice(0, -extension.length) : fileName
    let target = join(dir, fileName)
    for (let n = 2; await pathExists(target); n++) target = join(dir, `${stem} (${n})${extension}`)
    await moveFile(tempPath, target)
    return target
  }

  /** Moves a download that could not be kept in the library to `rescueDir` and says, for the user, where it ended up. */
  private async rescue(tempPath: string, fileName: string): Promise<string> {
    if (!(await pathExists(tempPath))) return 'The downloaded file is gone; download it again from your Beatport library.'
    try {
      await fs.mkdir(this.deps.rescueDir, { recursive: true })
      const extension = extname(fileName)
      const stem = extension ? fileName.slice(0, -extension.length) : fileName
      let target = join(this.deps.rescueDir, fileName)
      for (let n = 2; await pathExists(target); n++) target = join(this.deps.rescueDir, `${stem} (${n})${extension}`)
      await moveFile(tempPath, target)
      return `The file was put in ${target}; attach it to the record manually.`
    } catch (error) {
      return `It could not be moved to ${this.deps.rescueDir} either (${messageOf(error)}). It is at ${tempPath} until XJ Selector is next started; copy it from there now, or download it again from your Beatport library.`
    }
  }

  /**
   * Notes beside the kept file which record it was for, so the offer to attach
   * it is still there after a restart. The file itself is what matters: if the
   * note cannot be written, the download is still kept and still announced.
   */
  private async remember(keptPath: string, recordId: RecordId, message: string): Promise<void> {
    await rememberKeptDownload(keptPath, recordId, message).catch(() => undefined)
  }
}

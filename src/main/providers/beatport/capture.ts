import { randomUUID } from 'node:crypto'
import { createWriteStream, mkdirSync, promises as fs } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import yauzl from 'yauzl'
import type { AcquireStatus, RecordId } from '@shared/types'
import { moveFile, pathExists } from '../../store/atomicFile'
import { isAudioFileName, sanitiseFileName } from '../../store/audioFiles'
import { isSidecarName, rememberKeptDownload } from '../../store/keptDownloads'
import { messageOf } from '../http'
import { downloadNameMatches, matchDownload } from './rules'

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
  /** Every record that has no audio yet: what a download nobody pointed at may be matched to by name. */
  wanted(): readonly { id: RecordId; title: string; artists: readonly string[] }[]
  /** Something the user must be told that belongs to no single record (files of a zip that matched nothing). */
  notice(message: string): void
}

type Stage = 'searching' | 'awaiting-purchase' | 'downloading' | 'importing'

interface Armed {
  recordId: RecordId
  stage: Stage
  item?: DownloadLike
}

/** A download matched to its record by name, running beside whatever is armed. */
interface Job {
  item?: DownloadLike
  importing: boolean
  cancelled: boolean
}

const isZipName = (fileName: string): boolean => extname(fileName).toLowerCase() === '.zip'

const AWAITING_MESSAGE =
  'Buy the track, then download it in the Beatport window (My Beatport: Downloads). XJ Selector attaches the file as soon as it arrives. Anything else you download there goes to the record its name matches.'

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
 *
 * Beside that, any download whose name plainly is a record without audio
 * (`matchDownload`) goes to that record whether or not it is the armed one,
 * several at a time, so a whole cart can be bought and then downloaded in one
 * go. A zip is unpacked and each track in it placed the same way.
 */
export class DownloadCapture {
  private armed: Armed | null = null
  private readonly jobs = new Map<RecordId, Job>()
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
      message: AWAITING_MESSAGE,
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
    const job = this.jobs.get(recordId)
    if (job && !job.importing) {
      job.cancelled = true
      job.item?.cancel()
    }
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
    const fileName = sanitiseFileName(item.getFilename()) || 'download'
    const waiting = this.armed && (this.armed.stage === 'searching' || this.armed.stage === 'awaiting-purchase') ? this.armed : null
    const wanted = this.wanted()
    if (wanted.length > 0 || waiting) {
      try {
        mkdirSync(this.deps.tempDir, { recursive: true })
      } catch {
        return false
      }
    }
    if (!waiting && isZipName(fileName) && wanted.length > 0) return this.captureZip(item, fileName, pageUrl)
    const match = isZipName(fileName) ? undefined : matchDownload(fileName, wanted)
    if (match && match.id !== waiting?.recordId) return this.captureMatched(match.id, item, fileName, pageUrl)

    const current = this.armed
    if (!current || current.stage === 'downloading' || current.stage === 'importing') return false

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

  /** Records without audio that no download is already on its way to. */
  private wanted(alsoArmed = false): { id: RecordId; title: string; artists: readonly string[] }[] {
    const armed = this.armed
    const armedBusy = !alsoArmed && armed && (armed.stage === 'downloading' || armed.stage === 'importing') ? armed.recordId : null
    return this.deps.wanted().filter((record) => !this.jobs.has(record.id) && record.id !== armedBusy)
  }

  /** A download whose name is plainly `recordId`'s: fetched and attached beside whatever is armed. */
  private captureMatched(recordId: RecordId, item: DownloadLike, fileName: string, pageUrl?: string): boolean {
    const job: Job = { item, importing: false, cancelled: false }
    this.jobs.set(recordId, job)
    const tempPath = join(this.deps.tempDir, `${randomUUID()}-${fileName}`)
    item.setSavePath(tempPath)
    this.deps.emit({ recordId, stage: 'downloading', progress: 0, message: fileName })

    let lastPercent = 0
    item.on('updated', (_event, state) => {
      if (this.jobs.get(recordId) !== job || state !== 'progressing') return
      const total = item.getTotalBytes()
      if (total <= 0) return
      const percent = Math.min(99, Math.floor((item.getReceivedBytes() / total) * 100))
      if (percent <= lastPercent) return
      lastPercent = percent
      this.deps.emit({ recordId, stage: 'downloading', progress: percent / 100, message: fileName })
    })

    item.once('done', (_event, state) => {
      delete job.item
      if (state === 'completed' && !job.cancelled) {
        job.importing = true
        this.enqueue(async () => {
          try {
            await this.place(recordId, tempPath, fileName, pageUrl)
          } finally {
            this.jobs.delete(recordId)
          }
        })
        return
      }
      this.jobs.delete(recordId)
      this.enqueue(() => fs.rm(tempPath, { force: true }))
      if (job.cancelled) this.deps.emit({ recordId, stage: 'cancelled' })
      else this.deps.emit({ recordId, stage: 'error', message: `The download of "${fileName}" did not finish. Download it again in the Beatport window.` })
    })
    return true
  }

  /** A zip nobody is waiting on: fetched without a progress bar (it belongs to no one record), then unpacked. */
  private captureZip(item: DownloadLike, fileName: string, pageUrl?: string): boolean {
    const tempPath = join(this.deps.tempDir, `${randomUUID()}-${fileName}`)
    item.setSavePath(tempPath)
    item.once('done', (_event, state) => {
      if (state !== 'completed') {
        this.enqueue(() => fs.rm(tempPath, { force: true }))
        return
      }
      this.enqueue(async () => {
        const unpacked = await this.unpack(tempPath, fileName, pageUrl)
        if (unpacked.readable && unpacked.attached.length + unpacked.kept > 0) {
          await fs.rm(tempPath, { force: true })
          return
        }
        try {
          const kept = await this.keep(tempPath, fileName)
          this.deps.notice(`Beatport delivered "${fileName}", which holds no track XJ Selector could unpack. It was saved to ${kept}. Extract it, then attach the audio files to their records.`)
        } catch (error) {
          this.deps.notice(`Beatport delivered "${fileName}", which could not be saved to the library: ${messageOf(error)} ${await this.rescue(tempPath, fileName)}`)
        }
      })
    })
    return true
  }

  /**
   * Takes the audio files out of a zip, one at a time, and places each: on
   * the record its name matches, or in the library's downloads folder when it
   * matches none. `readable` is false when the archive could not be read to
   * its end; the caller then keeps the zip itself, so nothing bought is lost.
   */
  private async unpack(zipPath: string, zipName: string, pageUrl?: string, forArmed = false): Promise<{ readable: boolean; attached: RecordId[]; kept: number }> {
    const attached: RecordId[] = []
    let kept = 0
    let readable = true
    try {
      const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
        yauzl.open(zipPath, { lazyEntries: true }, (error, opened) => (error || !opened ? reject(error ?? new Error('not a zip')) : resolve(opened))),
      )
      const takeOut = async (entry: yauzl.Entry): Promise<void> => {
        const fileName = sanitiseFileName(basename(entry.fileName.replace(/\\/g, '/')))
        if (entry.fileName.endsWith('/') || !fileName || !isAudioFileName(fileName)) return
        const tempPath = join(this.deps.tempDir, `${randomUUID()}-${fileName}`)
        const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) =>
          zip.openReadStream(entry, (error, opened) => (error || !opened ? reject(error ?? new Error('unreadable entry')) : resolve(opened))),
        )
        await pipeline(stream, createWriteStream(tempPath))
        const match = matchDownload(fileName, this.wanted(forArmed).filter((record) => !attached.includes(record.id)))
        if (match) {
          if (await this.place(match.id, tempPath, fileName, pageUrl)) attached.push(match.id)
        } else {
          await this.keep(tempPath, fileName)
          kept++
        }
      }
      try {
        await new Promise<void>((resolve, reject) => {
          zip.on('entry', (entry: yauzl.Entry) => void takeOut(entry).then(() => zip.readEntry(), reject))
          zip.on('end', resolve)
          zip.on('error', reject)
          zip.readEntry()
        })
      } finally {
        zip.close()
      }
    } catch {
      readable = false
    }
    if (kept > 0) {
      this.deps.notice(
        `${kept} track${kept === 1 ? '' : 's'} in "${zipName}" matched no record that is waiting for audio. ${kept === 1 ? 'It was' : 'They were'} saved to ${this.deps.downloadsDir()}; attach ${kept === 1 ? 'it' : 'them'} from there.`,
      )
    }
    return { readable, attached, kept }
  }

  private async finish(current: Armed, tempPath: string, fileName: string, pageUrl?: string): Promise<void> {
    if (isZipName(fileName)) {
      // The zip was downloaded for the armed record, so a track in it may well be that record's.
      const unpacked = await this.unpack(tempPath, fileName, pageUrl, true)
      if (unpacked.readable && unpacked.attached.length + unpacked.kept > 0) {
        await fs.rm(tempPath, { force: true }).catch(() => undefined)
        if (this.armed !== current) return
        if (unpacked.attached.includes(current.recordId)) {
          this.armed = null
        } else {
          // The zip held other purchases; the armed record is still waiting for its own.
          current.stage = 'awaiting-purchase'
          this.deps.emit({ recordId: current.recordId, stage: 'awaiting-purchase', message: AWAITING_MESSAGE })
        }
        return
      }
    }
    try {
      await this.place(current.recordId, tempPath, fileName, pageUrl)
    } finally {
      if (this.armed === current) this.armed = null
    }
  }

  /** Attaches a finished download to `recordId`, or keeps it for the human; true when it was attached. Never throws. */
  private async place(recordId: RecordId, tempPath: string, fileName: string, pageUrl?: string): Promise<boolean> {
    try {
      if (!isAudioFileName(fileName)) {
        const kept = await this.keep(tempPath, fileName)
        const kind = extname(fileName).toLowerCase() === '.zip' ? 'a zip archive' : 'not an audio file XJ Selector can play'
        const message = `Beatport delivered "${fileName}", which is ${kind}. It was saved to ${kept}. Extract or convert it, then attach the audio file to the record manually.`
        await this.remember(kept, recordId, message)
        this.deps.emit({ recordId, stage: 'error', message, filePath: kept })
        return false
      }
      const wanted = this.deps.describe(recordId)
      if (wanted && !downloadNameMatches(fileName, wanted)) {
        // Probably another purchase from the same cart or downloads page. Attaching would replace the record's
        // audio and reset its preparation on a guess, so the human confirms with one click instead.
        const kept = await this.keep(tempPath, fileName)
        const message = `Beatport delivered "${fileName}", whose name does not look like "${wanted.title}", so it was not attached. It was saved to ${kept}. Attach it if it is the right file after all, or use Find on Beatport again and download the right one.`
        await this.remember(kept, recordId, message)
        this.deps.emit({ recordId, stage: 'error', message, filePath: kept })
        return false
      }
      try {
        await this.deps.attach(recordId, tempPath, { origin: 'beatport', fileName, ...(pageUrl ? { beatportUrl: pageUrl } : {}) })
        this.deps.emit({ recordId, stage: 'imported', progress: 1, message: fileName })
        return true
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
    }
    return false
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

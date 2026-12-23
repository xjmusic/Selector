import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { MAX_IMPORT_FILES, artworkUrl } from '@shared/ipc'
import { isDemoCrateRecord, type ImportMode, type ImportProgress, type ImportResult, type ImportSkip, type PlaylistId, type RecordAudio, type RecordId, type SelectorRecord } from '@shared/types'
import { audioFormatOf, guessTagsFromFileName, sanitiseFileName } from './store/audioFiles'
import { audioKeyOf, contentKeyOf } from './store/audioKey'
import { isNetworkPath } from './store/audioLocation'
import { readAudioTags, sniffAudio, type AudioTags } from './store/audioTags'
import { scanSources, type ScannedFile } from './store/importScan'
import { downloadsDirOf } from './store/keptDownloads'
import type { ImportLink, LibraryStore, StagedImport } from './store/LibraryStore'
import { ValidationError } from './validate'

/** Loose files that were not inside a dropped folder go here when no playlist was named. */
export const DEFAULT_IMPORT_PLAYLIST = 'Imports'

/** Files worked on at once. Copying is disk-bound: more than a few only makes a spinning or USB disk seek. */
const CONCURRENCY = 3
/** Records entered in library.json per write… */
const COMMIT_BATCH = 25
/** …or whatever is ready after this long, so the first rows of a slow import are not kept waiting for the 25th. */
const COMMIT_INTERVAL_MS = 400
/** At most ten progress events a second reach the window, however fast the files go by. */
const PROGRESS_INTERVAL_MS = 100

const ALAC_MESSAGE = 'Apple Lossless (ALAC) cannot be played yet. Convert it to AIFF, FLAC or WAV.'

export { contentKeyOf }

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export interface ImportRequest {
  importId: string
  /** Everything goes into this local playlist. Without it: one playlist per top-level folder, "Imports" for loose files. */
  playlistId?: PlaylistId
  /** Leave each file where it is (the library only remembers it), or copy it into the library. Default: copy. */
  mode?: ImportMode
}

type Outcome =
  | { kind: 'staged'; staged: StagedImport; contentKey: string; copiedAnyway?: boolean }
  | { kind: 'link'; link: ImportLink; name: string }
  /** The same content as an earlier file of this batch, which may not be committed yet. */
  | { kind: 'repeat'; ofIndex: number; target: StagedImport['target']; name: string }
  | { kind: 'skip'; skip: ImportSkip }

/**
 * Imports the user's own files into the library (README 7c, by hand): scan
 * what was dropped or picked, then for each audio file check what it really
 * is, read its tags, copy it into a new record folder (or, when files are left
 * where they are, only remember where it is) and enter the records in
 * library.json a batch at a time.
 *
 * The promise an import returns never rejects because of a file. A file that
 * cannot be imported is listed in the result with the reason, and the rest of
 * the batch carries on. Imports run one after another: two at once would only
 * fight over the disk, and the window shows one progress line.
 *
 * The demo edition's library holds a limited number of tracks (the library's
 * `trackLimit`). The library is what enforces that, in `commitImports`. The
 * importer keeps a count of its own only so that a file there will be no room
 * for is not copied first: it is listed as skipped with the reason
 * `demo-limit`, in file order, so the files that do get in are the first ones.
 * A file that is already in the library is not a new track and still joins the
 * playlist it was dropped on.
 */
export class Importer {
  private readonly controllers = new Map<string, AbortController>()
  private chain: Promise<unknown> = Promise.resolve()
  /** Content keys computed for records imported before keys were stored, so each is hashed at most once per run of the app. */
  private readonly legacyKeys = new Map<RecordId, string>()

  constructor(
    private readonly library: LibraryStore,
    private readonly onProgress: (progress: ImportProgress) => void,
  ) {}

  /** Stops the import with this id, whether it is running or still waiting its turn. Unknown ids are ignored. */
  cancel(importId: string): void {
    this.controllers.get(importId)?.abort()
  }

  run(paths: readonly string[], request: ImportRequest): Promise<ImportResult> {
    for (const path of paths) {
      if (typeof path !== 'string' || path === '' || !isAbsolute(path)) throw new ValidationError('Import paths must be absolute paths')
    }
    if (this.controllers.has(request.importId)) throw new ValidationError(`An import with the id ${request.importId} is already running`)
    const controller = new AbortController()
    this.controllers.set(request.importId, controller)
    const result = this.chain.then(() => this.execute(paths, request, controller.signal)).finally(() => this.controllers.delete(request.importId))
    this.chain = result.catch(() => undefined)
    return result
  }

  private async execute(paths: readonly string[], request: ImportRequest, signal: AbortSignal): Promise<ImportResult> {
    const { importId } = request
    const mode: ImportMode = request.mode ?? 'copy'
    const result: ImportResult = { importId, playlistIds: [], imported: [], alreadyInLibrary: [], skipped: [], cancelled: false, mode }
    const libraryDir = this.library.libraryDir
    const workStage = mode === 'reference' ? 'adding' : 'copying'

    if (mode === 'reference') {
      // What the DJ pointed at is what this installation may read audio from afterwards: a folder they dropped or
      // picked, or the folder a loose file is in. Nothing else on the disk becomes readable by being named in a
      // library.json.
      const folders: string[] = []
      for (const path of paths) {
        const stat = await fs.stat(path).catch(() => null)
        if (stat) folders.push(stat.isDirectory() ? resolve(path) : dirname(resolve(path)))
      }
      await this.library.trust.add(folders)
    }

    let lastProgressAt = 0
    const progress = (update: Omit<ImportProgress, 'importId'>, force = false): void => {
      const now = Date.now()
      if (!force && now - lastProgressAt < PROGRESS_INTERVAL_MS) return
      lastProgressAt = now
      this.onProgress({ importId, ...update })
    }

    progress({ stage: 'scanning', found: 0, done: 0, total: 0 }, true)
    const scan = await scanSources(paths, {
      signal,
      maxFiles: MAX_IMPORT_FILES,
      // The library's own folders are never a source: importing them would duplicate the library into itself.
      exclude: [join(libraryDir, 'records'), downloadsDirOf(libraryDir)],
      onFound: (count) => progress({ stage: 'scanning', found: count, done: 0, total: 0 }),
    })
    result.skipped.push(...scan.skipped)
    const files = scan.files
    const total = files.length

    // --- what is already in the library --------------------------------------
    const index = this.library.importIndex()
    const known = index.byKey
    const knownAudio = index.byAudioKey
    const unkeyedBySize = new Map<number, { recordId: RecordId; path: string }[]>()
    for (const entry of index.unkeyed) {
      const cached = this.legacyKeys.get(entry.recordId)
      if (cached) known.set(cached, entry.recordId)
      else unkeyedBySize.set(entry.sizeBytes, [...(unkeyedBySize.get(entry.sizeBytes) ?? []), entry])
    }
    /** Content key (and audio key) → index of the first file of this batch that has it. */
    const firstInBatch = new Map<string, number>()
    /**
     * claimTurns[i] settles once files 0..i have all made (or given up) their claims on their content. Workers take
     * files in index order, so file i only ever waits on files already being worked on: no deadlock, and cancellation
     * cannot strand it.
     */
    const passClaimTurn: (() => void)[] = []
    const claimTurns: Promise<void>[] = Array.from({ length: total }, (_, i) => new Promise<void>((settle) => void (passClaimTurn[i] = settle)))

    const findExisting = async (key: string, sizeBytes: number): Promise<RecordId | undefined> => {
      const direct = known.get(key)
      if (direct) return direct
      // Records from before content keys: hash only those that could match, and remember the answer.
      const candidates = unkeyedBySize.get(sizeBytes)
      if (!candidates) return undefined
      unkeyedBySize.delete(sizeBytes)
      for (const candidate of candidates) {
        const theirs = await contentKeyOf(candidate.path, sizeBytes).catch(() => null)
        if (!theirs) continue
        this.legacyKeys.set(candidate.recordId, theirs)
        known.set(theirs, candidate.recordId)
      }
      return known.get(key)
    }

    const targetOf = (file: ScannedFile): StagedImport['target'] =>
      request.playlistId ? { playlistId: request.playlistId } : { playlistName: file.topFolder ?? DEFAULT_IMPORT_PLAYLIST }

    // --- the demo edition's limit --------------------------------------------------
    /** Places for new tracks still free in this import; null in an edition without a limit. */
    let roomLeft = this.library.trackRoom()
    // No detail: the reason says it, and the import's summary says it once for all of them.
    const limitSkip = (name: string): ImportSkip => ({ name, reason: 'demo-limit' })

    // --- one file --------------------------------------------------------------
    const importOne = async (file: ScannedFile, fileIndex: number): Promise<Outcome> => {
      const name = basename(file.path)
      const skip = (reason: ImportSkip['reason'], detail?: string): Outcome => ({ kind: 'skip', skip: { name, reason, ...(detail ? { detail } : {}) } })
      let dir: string | undefined
      let claimed: string | undefined
      let claimedAudio: string | undefined
      /** This file holds one of the demo edition's places (see `roomLeft`). */
      let tookRoom = false
      const settleTurn = passClaimTurn[fileIndex]
      const earlierTurns = fileIndex > 0 ? claimTurns[fileIndex - 1] : Promise.resolve()
      // A file passes its turn only once every file before it has passed theirs. A file that gives up early (damaged,
      // unsupported, already in the library) must not pass at once: the files after it would then claim content while a
      // file before it was still hashing, and a later copy of that file would become the record under its own name, in
      // the wrong place in the playlist. That is what the smoke test's crate (a damaged MP3 between a track and its copy
      // in a subfolder) ran into now and then on Windows.
      const passTurn = (): void => void earlierTurns.then(settleTurn)
      try {
        const format = audioFormatOf(file.path)
        const sniff = await sniffAudio(file.path)
        if (sniff.container === null) {
          return skip('damaged', `This file cannot be read as audio. It may be damaged, or not really ${articleFor(format)} ${format.toUpperCase()} file.`)
        }
        if (sniff.container === 'mp4' && sniff.codec === 'alac') return skip('unsupported', ALAC_MESSAGE)

        const contentKey = await contentKeyOf(file.path, file.sizeBytes)
        // The audio alone, tags left out: the original of a copy that was retagged since is the same record.
        const audioKey = await audioKeyOf(file.path)
        const target = targetOf(file)
        const existing = (await findExisting(contentKey, file.sizeBytes)) ?? (audioKey ? knownAudio.get(audioKey) : undefined)
        if (existing) {
          // The same audio is already in the library. Its Serato data is read here only when the record has none yet.
          const known = this.library.getRecord(existing)
          const serato = known && !known.serato ? (await readAudioTags(file.path).catch(() => undefined))?.serato : undefined
          // Its own file was left in place and cannot be found any more: this is where it is now.
          if (mode === 'reference' && known?.audio?.storage === 'referenced' && this.library.audioStatusOf(existing) !== undefined) {
            await this.library.relocate(existing, file.path).catch(() => undefined)
          }
          return { kind: 'link', link: { recordId: existing, target, ...(serato ? { serato } : {}) }, name }
        }
        // Claims are made in file order: without waiting, a later copy of the same content whose hash happened to finish
        // first would become the record, with its own name, and the folder's playlist would lose its order.
        await earlierTurns
        // Claimed synchronously after the last await above, so two workers cannot both take the same content as new.
        const earlier = firstInBatch.get(contentKey) ?? (audioKey ? firstInBatch.get(audioKey) : undefined)
        if (earlier !== undefined) return { kind: 'repeat', ofIndex: earlier, target, name }
        // A new track. In the demo edition it needs a place, taken here, in file order and before anything is
        // copied: without one the file is left out now rather than copied and removed again.
        if (roomLeft !== null) {
          if (roomLeft <= 0) return { kind: 'skip', skip: limitSkip(name) }
          roomLeft--
          tookRoom = true
        }
        firstInBatch.set(contentKey, fileIndex)
        if (audioKey) firstInBatch.set(audioKey, fileIndex)
        claimed = contentKey
        claimedAudio = audioKey ?? undefined
        passTurn()

        // Tags are a convenience: a reader that fails leaves the file name to go by.
        const tags: AudioTags = await readAudioTags(file.path).catch(() => ({ sources: [] }))
        const guess = guessTagsFromFileName(file.path)
        // A file tagged as one of the Demo Crate's records is not a track to the library's count
        // (`isLibraryTrack`), so it gives its place back; the importer stays in step with what the library will decide.
        if (tookRoom && roomLeft !== null && isDemoCrateRecord({ artists: tags.artists && tags.artists.length > 0 ? tags.artists : guess.artists })) {
          roomLeft++
          tookRoom = false
        }

        const id = randomUUID()
        dir = this.library.recordDirOf(id)
        // The record's folder is made either way: the cover, the analysis and the waveform live there.
        await fs.mkdir(dir, { recursive: true })
        // A file on another machine is copied even when files are left in place: the library is on local disk
        // (README 2), and a share that is slow or gone mid-set is not something to find out during a set.
        const inPlace = mode === 'reference' && !isNetworkPath(file.path)
        let fileName: string
        let placement: Pick<RecordAudio, 'storage' | 'reference'> = {}
        if (inPlace) {
          const stat = await fs.stat(file.path)
          fileName = basename(file.path)
          placement = { storage: 'referenced', reference: { path: resolve(file.path), mtimeMs: stat.mtimeMs, verifiedAt: new Date().toISOString() } }
        } else {
          fileName = sanitiseFileName(file.path)
          await fs.copyFile(file.path, join(dir, fileName))
        }
        let artworkFile: string | undefined
        if (tags.artwork) {
          artworkFile = `cover.${tags.artwork.extension}`
          // The audio is what matters; a cover that cannot be written is simply not there.
          await fs.writeFile(join(dir, artworkFile), tags.artwork.data).catch(() => {
            artworkFile = undefined
          })
        }
        const now = new Date().toISOString()
        const tagHints = { ...(tags.bpm !== undefined ? { bpm: tags.bpm } : {}), ...(tags.key ? { key: tags.key.slice(0, 32) } : {}) }
        const record: SelectorRecord = {
          id,
          title: tags.title ?? guess.title,
          artists: tags.artists && tags.artists.length > 0 ? tags.artists : guess.artists,
          ...(tags.album ? { album: tags.album } : {}),
          ...(tags.isrc ? { isrc: tags.isrc.slice(0, 32) } : {}),
          ...(artworkFile ? { artworkFile, artworkUrl: artworkUrl(id, now) } : {}),
          ...(Object.keys(tagHints).length > 0 ? { tagHints } : {}),
          ...(tags.serato ? { serato: tags.serato } : {}),
          sources: [{ provider: 'local', trackId: randomUUID(), playlistIds: [] }],
          audio: { fileName, format, sizeBytes: file.sizeBytes, importedAt: now, origin: 'manual', contentKey, ...(audioKey ? { audioKey } : {}), ...placement },
          prep: { markers: [], confirmed: false },
          createdAt: now,
          updatedAt: now,
        }
        return { kind: 'staged', staged: { record, target }, contentKey, ...(mode === 'reference' && !inPlace ? { copiedAnyway: true } : {}) }
      } catch (error) {
        if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
        // Let a later copy of the same content have its own try.
        if (claimed !== undefined && firstInBatch.get(claimed) === fileIndex) firstInBatch.delete(claimed)
        if (claimedAudio !== undefined && firstInBatch.get(claimedAudio) === fileIndex) firstInBatch.delete(claimedAudio)
        // And its place in the demo edition's library goes to a file still to come.
        if (tookRoom && roomLeft !== null) roomLeft++
        return skip('unreadable', messageOf(error))
      } finally {
        // A file that never reached its claim (damaged, unsupported, already in the library, failed) must not hold up
        // the files after it any longer than the files before it do. Passing twice is harmless.
        passTurn()
      }
    }

    // --- the batch ---------------------------------------------------------------
    const outcomes: (Outcome | undefined)[] = new Array<Outcome | undefined>(total)
    /** Record id each file of the batch ended up as, once committed; what a later repeat of it links to. */
    const recordOfIndex = new Map<number, RecordId>()
    let committedUpTo = 0
    let done = 0
    let lastCommitAt = Date.now()
    let committing: Promise<void> = Promise.resolve()
    /** Repeats whose first occurrence is not a record yet (it may sit later in file order, if its copy started first). */
    let pendingRepeats: { ofIndex: number; target: StagedImport['target'] }[] = []

    // Outcomes are committed strictly in file order (the contiguous finished prefix), so a playlist lists a folder's
    // tracks the way the folder does, whatever order the copies finish in.
    const commitReady = (force: boolean): Promise<void> => {
      committing = committing.then(async () => {
        let end = committedUpTo
        while (end < total && outcomes[end] !== undefined) end++
        const ready = end - committedUpTo
        if (ready === 0) return
        if (!force && ready < COMMIT_BATCH && Date.now() - lastCommitAt < COMMIT_INTERVAL_MS) return
        const staged: StagedImport[] = []
        const links: ImportLink[] = []
        for (let i = committedUpTo; i < end; i++) {
          const outcome = outcomes[i] as Outcome
          if (outcome.kind === 'staged') staged.push(outcome.staged)
          else if (outcome.kind === 'link') {
            links.push(outcome.link)
            // Saying which record it matched lets the DJ find it (a re-encode or a renamed copy is not obvious from the file name).
            const match = this.library.getRecord(outcome.link.recordId)
            result.skipped.push({ name: outcome.name, reason: 'duplicate', ...(match ? { detail: `Same audio as "${match.title}"${match.artists.length > 0 ? ` by ${match.artists.join(', ')}` : ''}, already in your library.` } : {}) })
          } else if (outcome.kind === 'repeat') {
            // Its first occurrence comes earlier in file order, so its outcome is known. If that copy failed, this file
            // shares its fate rather than being called a duplicate of a record that does not exist.
            const firstOutcome = outcomes[outcome.ofIndex]
            if (firstOutcome?.kind === 'skip') {
              result.skipped.push({ ...firstOutcome.skip, name: outcome.name })
              continue
            }
            pendingRepeats.push(outcome)
            result.skipped.push({ name: outcome.name, reason: 'duplicate', detail: 'The same file is in this import twice.' })
          } else result.skipped.push(outcome.skip)
        }
        const from = committedUpTo
        committedUpTo = end
        lastCommitAt = Date.now()
        try {
          const commit = await this.library.commitImports(staged, links)
          const entered = new Set(commit.committed)
          const overLimit = new Set(commit.overLimit)
          for (let i = from; i < end; i++) {
            const outcome = outcomes[i] as Outcome
            if (outcome.kind !== 'staged') continue
            const { record } = outcome.staged
            if (entered.has(record.id)) {
              recordOfIndex.set(i, record.id)
              result.imported.push(record.id)
              if (outcome.copiedAnyway) result.copiedAnyway = (result.copiedAnyway ?? 0) + 1
            } else if (overLimit.has(record.id)) {
              // The library filled up by another route while this file was being copied (audio attached to a
              // record, say). The library decides; its copy of the file is already removed.
              result.skipped.push(limitSkip(record.audio?.fileName ?? record.title))
              // What is still to come finds no room either.
              if (roomLeft !== null) roomLeft = 0
            } else {
              result.skipped.push({ name: record.audio?.fileName ?? record.title, reason: 'unreadable', detail: 'The playlist it was going into was deleted during the import.' })
            }
          }
          result.alreadyInLibrary.push(...commit.linked)
          for (const id of commit.playlistIds) if (!result.playlistIds.includes(id)) result.playlistIds.push(id)
          // A file that repeats an earlier one of this batch joins its playlist too, now that the first is a record.
          const repeatLinks: ImportLink[] = []
          pendingRepeats = pendingRepeats.filter(({ ofIndex, target }) => {
            const recordId = recordOfIndex.get(ofIndex)
            if (recordId) repeatLinks.push({ recordId, target })
            // Kept only while its first occurrence is still to be committed.
            return !recordId && ofIndex >= committedUpTo
          })
          if (repeatLinks.length > 0) {
            const linked = await this.library.commitImports([], repeatLinks)
            result.alreadyInLibrary.push(...linked.linked)
            for (const id of linked.playlistIds) if (!result.playlistIds.includes(id)) result.playlistIds.push(id)
          }
        } catch (error) {
          // library.json could not be written: the copies of this batch are not records and must not be left behind.
          for (const { record } of staged) {
            await fs.rm(this.library.recordDirOf(record.id), { recursive: true, force: true }).catch(() => undefined)
            result.skipped.push({ name: record.audio?.fileName ?? record.title, reason: 'unreadable', detail: `The library could not be updated: ${messageOf(error)}` })
          }
        }
      })
      return committing
    }

    let next = 0
    const worker = async (): Promise<void> => {
      for (;;) {
        if (signal.aborted) return
        const fileIndex = next++
        if (fileIndex >= total) return
        const file = files[fileIndex]
        progress({ stage: workStage, found: total, done, total, currentName: basename(file.path) })
        outcomes[fileIndex] = await importOne(file, fileIndex)
        done++
        void commitReady(false)
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, () => worker()))

    if (signal.aborted) {
      result.cancelled = true
      // Files a worker never reached. Those it did reach are finished and are committed below like any other.
      let untouched = 0
      for (let i = 0; i < total; i++) {
        if (outcomes[i] !== undefined) continue
        untouched++
        outcomes[i] = { kind: 'skip', skip: { name: '', reason: 'cancelled' } }
      }
      await commitReady(true)
      // One line for all of them rather than one per file.
      result.skipped = result.skipped.filter((skip) => skip.reason !== 'cancelled')
      if (untouched > 0) result.skipped.push({ name: `${untouched} file${untouched === 1 ? '' : 's'}`, reason: 'cancelled', count: untouched })
    } else {
      await commitReady(true)
    }

    progress({ stage: result.cancelled ? 'cancelled' : 'done', found: total, done, total }, true)
    return result
  }
}

/**
 * "a" or "an" before a format name as it is said aloud: MP3, M4A, AAC and AIFF
 * start with a vowel sound ("an em-pee-three"), FLAC and WAV do not.
 */
export function articleFor(format: string): 'a' | 'an' {
  const upper = format.toUpperCase()
  if (['FLAC', 'WAV', 'WAVE', 'WMA'].includes(upper)) return 'a'
  // Read letter by letter: A E F H I L M N O R S X are said with a leading vowel sound.
  return /^[AEFHILMNORSX]/.test(upper) ? 'an' : 'a'
}

/**
 * Selector — shared domain model.
 *
 * This file is the single source of truth for data shapes shared by the main
 * process, the preload bridge, the renderer, the pure `core` logic and `dsp`.
 * It must stay free of runtime dependencies (types + tiny constants only).
 *
 * Conventions
 * - A record's audio is described by a constant-tempo beat grid (README 8a).
 *   "Record beat" = integer index into that grid; beat 0 is the first grid beat.
 *   seconds(beat) = grid.firstBeatSec + beat * 60 / grid.bpm
 * - During playback every record is time-stretched to the session's target BPM
 *   (README 9a), so one record beat == one "master beat" on the session timeline.
 *   Master beat 0 is the instant playback of the session starts.
 */

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export type RecordId = string
export type PlaylistId = string
export type MarkerId = string

/** Streaming services whose playlists can be synced (README 4, 6). */
export type SyncProvider = 'spotify' | 'youtube'
/** Where a playlist lives. `local` playlists are created inside Selector. */
export type PlaylistProvider = SyncProvider | 'local'
/** Every external account the app can connect (README 4, 5). */
export type ConnectionProvider = SyncProvider | 'beatport'

// ---------------------------------------------------------------------------
// Records (README 7, 8)
// ---------------------------------------------------------------------------

/** A sighting of a track in a playlist (README 7a/7b). */
export interface RecordSource {
  provider: PlaylistProvider
  /** Provider's track/video id. For `local`, a generated id. */
  trackId: string
  /**
   * Selector playlist ids this record was seen in. May be empty: a record with
   * audio that has left every playlist keeps its source so a later sync can re-link it.
   */
  playlistIds: PlaylistId[]
  url?: string
}

export type AudioFormat = 'mp3' | 'wav' | 'aiff' | 'flac' | 'm4a' | 'ogg'
export const AUDIO_EXTENSIONS: readonly string[] = ['mp3', 'wav', 'aif', 'aiff', 'flac', 'm4a', 'aac', 'ogg']

/** Where a record's audio file lives: in the record's folder of the library, or wherever the DJ keeps it. */
export type AudioStorage = 'managed' | 'referenced'

/** A file left where the DJ keeps it (issue #13). The library remembers where, and what it looked like. */
export interface AudioReference {
  /** Absolute path where the file was last found, in the OS's own form. */
  path: string
  /** Modification time last seen: together with `RecordAudio.sizeBytes`, the cheap "unchanged?" test. */
  mtimeMs: number
  /** ISO 8601: when the file was last found and checked. */
  verifiedAt: string
}

/**
 * Why a referenced record's audio cannot be read right now. Never stored: it
 * changes when a drive is plugged in, so it travels in the snapshot.
 */
export type AudioUnavailable =
  /** Its drive is not connected. */
  | 'offline'
  /** The drive is there, the file is not (renamed, moved, deleted). */
  | 'missing'
  /** The path is outside every folder this installation has been allowed to read. */
  | 'untrusted'

/** When adding music: leave each file where it is, or copy it into the library folder. */
export type ImportMode = 'reference' | 'copy'
export const IMPORT_MODES: readonly ImportMode[] = ['reference', 'copy']

export interface RecordAudio {
  /**
   * managed: file name relative to the record's folder in the library.
   * referenced: the file's own name, for display only; never joined to a folder.
   */
  fileName: string
  format: AudioFormat
  sizeBytes: number
  importedAt: string
  /** How the file arrived (README 7c). */
  origin: 'beatport' | 'manual'
  beatportUrl?: string
  /** Filled by the renderer after the first decode. */
  durationSec?: number
  sampleRate?: number
  channels?: number
  /**
   * Fingerprint of the file's content taken at import (size + a hash of its
   * first and last 256 KiB), used only to recognise a file that is already in
   * the library. Absent on audio that arrived before v0.1.1 or by other routes.
   */
  contentKey?: string
  /** Absent = 'managed'. */
  storage?: AudioStorage
  /** Present exactly when `storage` is 'referenced'. */
  reference?: AudioReference
  /**
   * Fingerprint of the audio alone, tags left out (length of the audio plus a
   * hash of its first and last 256 KiB): the same after a retag, which is how a
   * title fixed in another program, or a cue set in Serato, is told from a
   * different recording. Absent where the container could not be parsed.
   */
  audioKey?: string
}

/** What a file's own tags say about its tempo and key: shown beside the detected values, never used instead of them. */
export interface TagHints {
  bpm?: number
  /** Verbatim, e.g. "8A", "Am", "F#m". */
  key?: string
}

/** A hot cue saved by Serato DJ in the file's tags. */
export interface SeratoCue {
  /** Serato's cue slot, 0-based (0..7). */
  index: number
  /** Position in seconds on Serato's timeline: for MP3 that can be some tens of milliseconds off ours. */
  sec: number
  name?: string
}

/** A saved loop from Serato DJ's tags. */
export interface SeratoLoop {
  index: number
  startSec: number
  endSec: number
  name?: string
}

/**
 * What Serato DJ wrote into the imported file's tags: the DJ's own beat grid,
 * hot cues and saved loops. Hints only, like `TagHints`: the tempo steers the
 * detector, the cues become suggested Drops and Breaks. Nothing here is ever
 * used unchecked: positions are snapped to our own beat grid.
 */
export interface SeratoHints {
  /** Tempo of Serato's beat grid (its last marker), else of Serato's analysis. */
  bpm?: number
  /** Where Serato's grid puts a beat, seconds (the last grid marker). */
  beatSec?: number
  /** Grid markers Serato holds: more than one means the DJ's grid changes tempo. */
  gridMarkers?: number
  cues: SeratoCue[]
  loops: SeratoLoop[]
}

/** Why the automatic analysis of a record's audio failed, remembered so the Library can say so after a restart. */
export interface AnalysisFailure {
  message: string
  /** `audio.importedAt` of the file that failed; a different file gets a fresh attempt. */
  audioImportedAt: string
}

/** Constant-tempo beat grid (README 8a). */
export interface BeatGrid {
  bpm: number
  /** Position in seconds of record beat 0. */
  firstBeatSec: number
}

/** Meter set by the human expert (README 8b). */
export interface Meter {
  /** Beats per bar, e.g. 4 for 4/4. */
  beatsPerBar: number
  /** Note value of one beat, e.g. 4 for 4/4. Informational. */
  beatUnit: number
  /**
   * Record beat index (0 <= x < beatsPerBar) of the first beat of a bar.
   * Bar starts are every beat b where (b - downbeatOffset) % beatsPerBar == 0.
   */
  downbeatOffset: number
}

export type MarkerKind = 'drop' | 'break'

/** A labelled beat (README 8c). */
export interface Marker {
  id: MarkerId
  /** Record beat index (integer >= 0). */
  beat: number
  kind: MarkerKind
  label?: string
  /**
   * Placed by the app as a suggestion and not yet touched by the human
   * (README 8c: the human expert labels). Cleared when the human moves,
   * relabels or designates the label, and on every label when the human
   * confirms the record. Display only: validation and playback ignore it.
   */
  suggested?: boolean
}

/** Everything the human expert sets while preparing a record (README 8). */
export interface Preparation {
  grid?: BeatGrid
  meter?: Meter
  markers: Marker[]
  /** Marker id of the drop designated the Prime Drop (README 8d). */
  primeDropMarkerId?: MarkerId
  /** The human has signed off: this record may be played. Requires a valid structure. */
  confirmed: boolean
  /**
   * Signed off from the suggestions in one go ("Accept suggestions" for a
   * whole crate) without the record being opened: the human chose to trust
   * the analysis, but has not checked it by ear. Only meaningful while
   * `confirmed`; a confirmation in Prepare clears it.
   */
  quick?: boolean
  notes?: string
}

/**
 * - `wanted`   seen in a playlist, no audio yet (7a/7b)
 * - `acquired` audio file present, metadata not confirmed (7c)
 * - `prepared` metadata valid + confirmed + analysis cached; playable (7d/8)
 */
export type RecordStatus = 'wanted' | 'acquired' | 'prepared'

export interface SelectorRecord {
  id: RecordId
  title: string
  artists: string[]
  album?: string
  /** Duration reported by the provider, ms. */
  providerDurationMs?: number
  isrc?: string
  artworkUrl?: string
  /**
   * File name, inside the record's folder, of cover art taken from the audio
   * file's tags at import. `artworkUrl` then points at it through the media protocol.
   */
  artworkFile?: string
  /** Tempo and key as tagged in the imported file (hints only). */
  tagHints?: TagHints
  /** Serato DJ's grid, cues and loops as found in the imported file's tags (hints only). */
  serato?: SeratoHints
  sources: RecordSource[]
  audio?: RecordAudio
  prep: Preparation
  /** `ANALYSIS_VERSION` + fingerprint of the grid the cached analysis was built for. */
  analysisKey?: string
  /** Musical key copied from the cached analysis by `library.saveAnalysis`, for list views. */
  key?: Pick<KeyEstimate, 'tonic' | 'mode' | 'camelot'>
  /** Tempo the analysis detected, copied by `library.saveAnalysis` so list views can show it before the record is prepared. */
  detectedBpm?: number
  /** Set while the automatic analysis of the current audio file has failed (see `library.setAnalysisFailure`). */
  analysisError?: AnalysisFailure
  createdAt: string
  updatedAt: string
}

// ---------------------------------------------------------------------------
// Playlists (README 6)
// ---------------------------------------------------------------------------

export interface Playlist {
  id: PlaylistId
  provider: PlaylistProvider
  /** Provider's playlist id (absent for local playlists). */
  remoteId?: string
  name: string
  owner?: string
  imageUrl?: string
  url?: string
  /** Ordered record ids. */
  recordIds: RecordId[]
  /** Whether "sync" re-fetches this playlist. Always false for local. */
  syncEnabled: boolean
  lastSyncedAt?: string
  lastSyncError?: string
}

/** A playlist on a connected account that the user may choose to sync. */
export interface RemotePlaylist {
  provider: SyncProvider
  remoteId: string
  name: string
  owner?: string
  trackCount?: number
  imageUrl?: string
  url?: string
  /** Selector playlist id if already synced. */
  playlistId?: PlaylistId
  syncEnabled: boolean
}

/** A track as reported by a provider, before it becomes a record. */
export interface RemoteTrack {
  provider: SyncProvider
  trackId: string
  title: string
  artists: string[]
  album?: string
  durationMs?: number
  isrc?: string
  artworkUrl?: string
  url?: string
}

// ---------------------------------------------------------------------------
// Library snapshot
// ---------------------------------------------------------------------------

export interface LibrarySnapshot {
  libraryDir: string
  records: SelectorRecord[]
  playlists: Playlist[]
  /** Referenced records whose file cannot be read right now, and why. Absent = every file is there. */
  audioStatus?: Record<RecordId, AudioUnavailable>
}

// ---------------------------------------------------------------------------
// Connections (README 4, 5)
// ---------------------------------------------------------------------------

export interface ProviderConfig {
  /** OAuth client id of the user's own developer app. */
  clientId: string
  /** Only Google (YouTube) desktop clients need this. */
  clientSecret?: string
}

export interface ConnectionState {
  provider: ConnectionProvider
  /** Spotify/YouTube: OAuth client configured. Beatport: always true. */
  configured: boolean
  connected: boolean
  accountName?: string
  /** Spotify/YouTube: signs in with XJ Music's own OAuth client, so there is nothing to set up. */
  builtIn?: boolean
  /** Client id currently configured by the user (never the secret; absent for the built-in client). */
  clientId?: string
  /** Redirect URI the user must register in their developer app. */
  redirectUri?: string
  error?: string
}

export type ConnectionsState = Record<ConnectionProvider, ConnectionState>

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface Settings {
  /** README 9a: the BPM every record is stretched to. */
  targetBpm: number
  /** A transition is "locked in" this many master beats before it starts (README 10). */
  lockLeadBeats: number
  /** Master output gain, linear 0..1. */
  masterGain: number
  /** Share of the collection (most recently played) excluded from selection (README 9c). */
  recentExclusionRatio: number
  /**
   * Largest time-stretch, in percent either way, at which the machine picks a
   * record (README 9a). Records further from the target tempo are left out of
   * automatic selection, with the reason; a human can still pick one by hand.
   */
  maxStretchPercent: number
  /**
   * Last playlist used for playback. Only a hint: the playlist may have been
   * deleted since, or belong to a library that is no longer the open one, so
   * every reader must look it up and carry on without it when it is not there.
   */
  lastPlaylistId?: PlaylistId
  /**
   * What adding music does with the files (issue #13). Absent until the DJ has
   * chosen: the first import asks, and the answer is kept here.
   */
  importMode?: ImportMode
  /**
   * The audio output chosen by the human; absent = follow the system default.
   * Device ids are only stable inside one profile (Chromium salts them), so
   * the label is kept as well and matched when the id is no longer known.
   */
  audioOutput?: AudioOutputChoice
  /**
   * A second output for listening on its own (headphones on another sound card): the Prepare audition plays
   * there, so a record can be checked while a set plays on `audioOutput`. Absent: the audition shares the
   * mix's output and stays silent during a set.
   */
  cueOutput?: AudioOutputChoice
}

export interface AudioOutputChoice {
  deviceId: string
  /** The device's name as the OS reported it when it was chosen. */
  label: string
}

export const DEFAULT_SETTINGS: Settings = {
  targetBpm: 126,
  lockLeadBeats: 32,
  masterGain: 0.9,
  recentExclusionRatio: 0.5,
  maxStretchPercent: 10,
}

// ---------------------------------------------------------------------------
// Onboarding — the welcome and the built-in tutorial
// ---------------------------------------------------------------------------

/**
 * Artist written on every synthesized demo record. Shared because both sides
 * tell demo records from the user's own: the tutorial only counts the user's
 * own music, and the main process uses it when it upgrades an old settings file.
 */
export const DEMO_ARTIST = 'XJ Selector Demo'

/**
 * One of the six synthesized records of the Demo Crate (content both editions of the app have). Not to be confused
 * with the demo EDITION of the app (./edition): the value above happens to read like its product name, and stays as
 * it is because libraries in the field carry it.
 */
export const isDemoCrateRecord = (record: Pick<SelectorRecord, 'artists'>): boolean => record.artists.includes(DEMO_ARTIST)

/**
 * A track, as the demo edition's library limit counts them (DEMO_TRACK_LIMIT in ./edition): a record that has audio
 * and is not one of the Demo Crate's. A record without audio (from a synced playlist) is not a track until audio is
 * attached to it. This is where the two meanings of "demo" meet: the Demo Crate is the app's own content, so it
 * never uses up the demo edition's room.
 */
export const isLibraryTrack = (record: Pick<SelectorRecord, 'artists' | 'audio'>): boolean => record.audio !== undefined && !isDemoCrateRecord(record)

/** Bump when the shape of OnboardingState changes; a file of another version starts over (keeping welcomeSeen). */
export const ONBOARDING_VERSION = 1

/**
 * What the tutorial has seen the user do. Every one is derived from real state
 * (library, session) or from a real command; never from a click on the tutorial.
 */
export const MILESTONE_IDS = ['imported', 'analysed', 'prepared1', 'prepared3', 'started', 'watched', 'touched', 'planEdited', 'demoWatched'] as const
export type MilestoneId = (typeof MILESTONE_IDS)[number]

/** All of these, and the user has had the full experience: imported, analysed, prepared one and three, started, heard a mix. */
export const REQUIRED_MILESTONES: readonly MilestoneId[] = ['imported', 'analysed', 'prepared1', 'prepared3', 'started', 'watched']

/**
 * Tutorial progress, kept per install in settings.json beside `settings` (not
 * inside it: progress written there would re-apply the engine settings on
 * every milestone).
 */
export interface OnboardingState {
  version: number
  welcomeSeen: boolean
  /** "Hide all tutorial tips": nothing of the tutorial is shown, milestones are still recorded. */
  tipsHidden: boolean
  /** ISO 8601 time each milestone was first reached; stamped by the main process, first write wins. */
  completed: Partial<Record<MilestoneId, string>>
  /** When every required milestone was first present. */
  completedAt?: string
  /** When the completion moment was dismissed (or outlived), so it is not shown again. */
  celebratedAt?: string
  /** When tips were last switched back on; later than completedAt = the quiet reference tips. */
  tipsShownAgainAt?: string
}

export const DEFAULT_ONBOARDING: OnboardingState = { version: ONBOARDING_VERSION, welcomeSeen: false, tipsHidden: false, completed: {} }

/** A change to OnboardingState. Times are never supplied by the renderer: the main process stamps them. */
export interface OnboardingPatch {
  welcomeSeen?: boolean
  tipsHidden?: boolean
  /** Milestones reached; ids already stamped keep their first time. */
  complete?: MilestoneId[]
  /** The completion moment has been seen. */
  celebrated?: true
  /** Restart the tutorial: progress is forgotten, `welcomeSeen` is kept, tips are shown. */
  reset?: true
}

// ---------------------------------------------------------------------------
// Analysis — precached post-processing of step 8 (README 8e, 9d, 9g)
// ---------------------------------------------------------------------------

/** Bump when the analysis algorithm or shape changes; stale caches are rebuilt. */
export const ANALYSIS_VERSION = 1

export type Band = 'low' | 'mid' | 'high'
export const BANDS: readonly Band[] = ['low', 'mid', 'high']

export interface KeyEstimate {
  /** Pitch class of the tonic, 0 = C … 11 = B. */
  tonic: number
  mode: 'major' | 'minor'
  /** Camelot wheel code, e.g. "8A". */
  camelot: string
  /** 0..1 */
  confidence: number
  /** Normalised 12-bin chroma (sums to 1), index 0 = C. */
  chroma: number[]
}

/** Per-record 3-band isolator calibration (README 9g). */
export interface BandCalibration {
  /** Crossover between Low and Mid, Hz. */
  lowMidHz: number
  /** Crossover between Mid and High, Hz. */
  midHighHz: number
  /** Share of total energy in each band, sums to 1. */
  energyShare: Record<Band, number>
}

export interface LoudnessEstimate {
  /** Integrated RMS level, dBFS. */
  rmsDb: number
  /** Sample peak, dBFS. */
  peakDb: number
  /** Gain (dB) to apply so all records play at the same perceived level. */
  gainDb: number
  /** Integrated loudness (BS.1770), LUFS, when measured. Display only: absent for silence and older analyses; levelling uses `gainDb`. */
  lufs?: number
}

export interface GridSuggestion {
  bpm: number
  firstBeatSec: number
  /** 0..1 */
  confidence: number
}

/** Steps per beat in `RecordAnalysis.lowPattern` (sixteenth notes in 4/4). */
export const PATTERN_STEPS_PER_BEAT = 4

export interface RecordAnalysis {
  version: number
  recordId: RecordId
  /** Fingerprint of the grid this analysis was computed against. */
  gridKey: string
  durationSec: number
  sampleRate: number
  /** Number of whole grid beats that fit in the audio. */
  beatCount: number
  loudness: LoudnessEstimate
  key: KeyEstimate
  bands: BandCalibration
  /**
   * Per-beat RMS level (amplitude domain) in each band, normalised so the
   * record's loudest beat in that band == 1. Length == beatCount.
   */
  beatEnergy: Record<Band, number[]>
  /**
   * Low-band onset/energy envelope at PATTERN_STEPS_PER_BEAT steps per beat,
   * normalised 0..1. Length == beatCount * PATTERN_STEPS_PER_BEAT.
   * Used to find low-frequency pattern similarity between records (README 9i).
   */
  lowPattern: number[]
  /** Auto-detected tempo/grid, offered to the human as a starting point. */
  suggestedGrid?: GridSuggestion
}

/**
 * Three-band waveform overview for drawing. Values are 0..255 amplitudes per
 * column on one linear scale shared by the three bands. All three arrays have
 * the same length.
 */
export interface WaveformData {
  /** Columns per second of source audio. */
  pointsPerSecond: number
  durationSec: number
  low: Uint8Array
  mid: Uint8Array
  high: Uint8Array
}

// ---------------------------------------------------------------------------
// Derived structure (README 8d, 8e) — computed by `core`, never stored
// ---------------------------------------------------------------------------

export type IssueSeverity = 'error' | 'warning'

export interface ValidationIssue {
  severity: IssueSeverity
  /** Stable machine code, e.g. `prime.missing`. */
  code: string
  message: string
  markerId?: MarkerId
}

export type SectionRole =
  | 'intro' // audio before the first marker
  | 'drop'
  | 'break'
  | 'preprime-break'
  | 'prime-drop'
  | 'postprime-break'

export interface Section {
  index: number
  role: SectionRole
  kind: MarkerKind | 'intro'
  markerId?: MarkerId
  /** Inclusive start, record beats. */
  startBeat: number
  /** Exclusive end, record beats. */
  endBeat: number
  beats: number
  /** Length in bars (may be fractional if not bar-aligned). */
  bars: number
  /** Starts on a bar line. */
  barAligned: boolean
  /** Length is a whole number of 4-bar phrases. */
  phraseAligned: boolean
  /** Mean per-beat energy per band over the section (needs analysis). */
  energy?: Record<Band, number>
}

export interface PrimeStructure {
  preprimeBreakBeat: number
  primeDropBeat: number
  postprimeBreakBeat: number
  /** Beats from preprime break to prime drop: the record's mix-in runway. */
  mixInBeats: number
  /** Beats from prime drop to postprime break: always played solo (README 9e). */
  primeBeats: number
  /** Beats of audio available after the postprime break: the mix-out runway. */
  mixOutBeats: number
  /**
   * Beats from the Postprime Break to the next Drop after it, when the human labelled one: the mix out of this
   * record is over by then, so the floor never hears that Drop under the next record's Preprime Break. Absent
   * when no Drop follows (the break runs to the end of the audio).
   */
  postprimeBreakBeats?: number
}

export interface RecordStructure {
  /** No `error` issues: the record satisfies README 8a–8d. */
  valid: boolean
  issues: ValidationIssue[]
  sections: Section[]
  prime?: PrimeStructure
  /** Total whole beats in the audio (0 if unknown). */
  beatCount: number
  /** Human-readable insights extrapolated from the labels (README 8e). */
  insights: string[]
}

// ---------------------------------------------------------------------------
// Session plan (README 9, 10, 11) — produced by `core`, executed by the engine
// ---------------------------------------------------------------------------

export type PlayId = string
export type TransitionId = string

export interface CandidateScore {
  recordId: RecordId
  /** Weighted total, 0..1, higher is better. */
  total: number
  /** Key compatibility (Camelot distance + chroma correlation), 0..1. */
  harmonic: number
  /** Similarity of low-frequency patterns in the overlap window, 0..1. */
  lowPattern: number
  /** Continuity of energy between outgoing and incoming, 0..1. */
  energy: number
  /** How well the two runways fit (mix-out vs mix-in length), 0..1. */
  fit: number
  /**
   * Rotation term, 0..1: 1 = never played this session, falling towards 0 the
   * more recently it was played. Keeps auto-selection from cycling through a
   * favourite subset of the collection.
   */
  freshness: number
  notes: string[]
}

export type SelectionMode = 'first-random' | 'auto' | 'reroll' | 'manual' | 'playlist-switch'

/** All decision-making laid bare (README 10). */
export interface SelectionDecision {
  mode: SelectionMode
  chosen: RecordId
  playlistId: PlaylistId
  /** Records excluded because they are in the most recently played 50% (README 9c). */
  excludedRecent: RecordId[]
  /** Records excluded for other reasons (not prepared, analysis missing…). */
  excludedOther: { recordId: RecordId; reason: string }[]
  /** Every candidate considered, best first. */
  candidates: CandidateScore[]
  rationale: string[]
}

/** One record's appearance on the session timeline. */
export interface Play {
  id: PlayId
  recordId: RecordId
  playlistId: PlaylistId
  /** Master beat at which this record's Preprime Break occurs (README 9f). */
  anchorMasterBeat: number
  /** Snapshot of the record's prime structure, in record beats. */
  prime: PrimeStructure
  /** Record beat where audio starts (normally the preprime break). */
  startRecordBeat: number
  /** Record beat where audio stops (exclusive). Set once the outgoing transition is known. */
  endRecordBeat: number
  selection: SelectionDecision
}

/**
 * Gain choreography of one band across a transition, in master beats.
 * The outgoing record's band gain goes 1→0 over [outStart, outEnd];
 * the incoming record's band gain goes 0→1 over [inStart, inEnd].
 * Outside those ranges gains hold their end values.
 */
export interface BandMove {
  outStart: number
  outEnd: number
  inStart: number
  inEnd: number
  /** True once a human has dragged this move; auto re-planning then leaves it alone. */
  edited?: boolean
}

export interface Transition {
  id: TransitionId
  fromPlayId: PlayId
  toPlayId: PlayId
  /** == incoming play's anchorMasterBeat == outgoing play's postprime break (README 9f). */
  startMasterBeat: number
  /**
   * Hard end: the incoming record's Prime Drop (README 9e) or the end of the
   * outgoing record's audio, whichever is first. All moves must finish by here.
   */
  endMasterBeat: number
  moves: Record<Band, BandMove>
  /** Master beat chosen for the low-frequency swap (README 9i). */
  lowSwapMasterBeat: number
  /** Beats per bar used to lay out the bars of this transition (bars count from startMasterBeat). */
  beatsPerBar: number
  /**
   * Low-pattern similarity of outgoing vs incoming for each bar of the
   * transition window (0..1), so the UI can show why the swap sits where it does.
   */
  barSimilarity: number[]
  rationale: string[]
  /**
   * Set when the incoming deck was not on by `startMasterBeat` and the moves
   * were re-timed into what was left (see core's `delayTransition`). The moves
   * all lie at or after `joinMasterBeat`, and `endMasterBeat` may then lie past
   * the incoming Prime Drop: a late record is blended in rather than cut in.
   */
  delayed?: TransitionDelay
}

export interface TransitionDelay {
  /** Master beat from which the incoming record could be heard. */
  joinMasterBeat: number
  /**
   * The latest the re-timed moves may end: where the audio of the record
   * being mixed out of really runs out (-Infinity if nothing was sounding),
   * and never later than the incoming Prime Drop, which plays solo (README 9e).
   */
  blendUntilMasterBeat: number
}

export type SessionStatus = 'idle' | 'preparing' | 'playing' | 'stopped'

export interface SessionState {
  status: SessionStatus
  targetBpm: number
  /** Playlist future selections are drawn from (README 11). */
  playlistId?: PlaylistId
  /** Chronological. The last entry is the upcoming record once one is planned. */
  plays: Play[]
  /** The play whose anchor the playhead has most recently passed. */
  currentPlayId?: PlayId
  /** transitions[i] joins plays[i] → plays[i+1]. */
  transitions: Transition[]
  /** Record ids in the order they were played, oldest first. */
  history: RecordId[]
  /** Free-form running log of decisions, newest last. */
  log: LogEntry[]
}

export interface LogEntry {
  /** Master beat when the entry was written. */
  masterBeat: number
  kind: 'selection' | 'transition' | 'lock' | 'user' | 'engine' | 'warning'
  message: string
}

// ---------------------------------------------------------------------------
// Acquisition (README 7c)
// ---------------------------------------------------------------------------

export type AcquireStage =
  | 'searching' // Beatport window opened on the search for this record
  | 'awaiting-purchase' // waiting for the human to buy the track and start its download
  | 'downloading'
  | 'imported'
  | 'cancelled'
  | 'error'

export interface AcquireStatus {
  recordId: RecordId
  stage: AcquireStage
  /** 0..1 while downloading. */
  progress?: number
  message?: string
  /**
   * A downloaded file kept in `<library>/downloads` that could not be attached
   * automatically. Not necessarily audio: Beatport may deliver a zip archive,
   * which the human has to extract before attaching.
   */
  filePath?: string
}

/**
 * A downloaded file kept in `<library>/downloads` for a record it could not be
 * attached to, as remembered on disk next to the file (so it survives a restart).
 */
export interface KeptDownloadInfo {
  recordId: RecordId
  filePath: string
  /** ISO 8601: when the file was kept. Audio the record received later supersedes it. */
  keptAt: string
  message?: string
}

// ---------------------------------------------------------------------------
// Import of the user's own files
// ---------------------------------------------------------------------------

/**
 * Why a file was not imported.
 * - `not-audio`    not one of AUDIO_EXTENSIONS
 * - `empty`        a zero-byte file
 * - `damaged`      has an audio extension but its content is not audio (a failed download, a renamed file)
 * - `unsupported`  real audio in a codec the app cannot decode (Apple Lossless)
 * - `duplicate`    the same file is already in the library; nothing was copied
 * - `too-large`    larger than the app will copy
 * - `too-many`     the batch limit was reached
 * - `unreadable`   the file or folder could not be read (permissions, a broken link, a failed copy)
 * - `cancelled`    not reached before the import was cancelled
 */
export type ImportSkipReason =
  | 'not-audio'
  | 'empty'
  | 'damaged'
  | 'unsupported'
  | 'duplicate'
  | 'too-large'
  | 'too-many'
  | 'unreadable'
  | 'cancelled'
  /** The demo edition's library is full (DEMO_TRACK_LIMIT in ./edition): the file was not copied or entered. */
  | 'demo-limit'

export interface ImportSkip {
  /** File (or folder) name, for display. */
  name: string
  reason: ImportSkipReason
  /** One human sentence, when there is more to say than the reason. */
  detail?: string
  /** How many files this entry stands for, when it is not one (the rest of a cancelled or oversized batch). */
  count?: number
}

export interface ImportProgress {
  importId: string
  /** 'adding': files are being entered where they are; 'copying': they are being copied into the library. */
  stage: 'scanning' | 'copying' | 'adding' | 'done' | 'cancelled'
  /** Audio files found so far while scanning. */
  found: number
  /** Files dealt with (imported or skipped) out of `total`. */
  done: number
  total: number
  currentName?: string
}

export interface ImportResult {
  importId: string
  /** Local playlists that received records, in the order they were first used. */
  playlistIds: PlaylistId[]
  imported: RecordId[]
  /** Records already in the library that the batch contained again (they were added to the target playlist, not copied). */
  alreadyInLibrary: RecordId[]
  skipped: ImportSkip[]
  cancelled: boolean
  /** What this import did with the files. */
  mode: ImportMode
  /** How many of `imported` were copied although the import left files in place (files on a network share). */
  copiedAnyway?: number
}

/** What looking for missing files found (`library.findMissingAudio`, `library.locateAudio`). */
export interface RelocateResult {
  /** Records whose file was found again. */
  found: RecordId[]
  /** Records still without their file. */
  stillMissing: RecordId[]
  /** Set when one file was offered for one record and it is different audio: nothing was changed. */
  differentAudio?: boolean
  /** One human sentence when something was refused. */
  message?: string
}

export interface SyncProgress {
  playlistId?: PlaylistId
  provider: SyncProvider
  stage: 'fetching' | 'merging' | 'done' | 'error'
  message?: string
  newRecords?: number
}

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

/**
 * Memory of one process of the app at one moment, from Electron's `app.getAppMetrics()` in the main process (the
 * renderer cannot ask for it). Bytes, not the kilobytes Electron reports, so nobody has to remember the unit.
 */
export interface ProcessMemorySample {
  /** `Date.now()` in the main process when the metrics were read. */
  atMs: number
  /** Chromium's process type: 'Browser' (the main process), 'Tab' (a window), 'GPU', 'Utility' (the audio service among others), … */
  type: string
  /** For a 'Utility' process, the service it runs (Electron's `serviceName`, e.g. 'audio.mojom.AudioService', else its `name`); absent otherwise. */
  name?: string
  pid: number
  /** True for the renderer of the app's own window, the process the audio engine lives in. */
  appWindow?: boolean
  /** True for a decode helper's renderer (issue #16, step 4b): the hidden window `decodeAudioData` runs in. */
  decoderHelper?: boolean
  workingSetBytes: number
  /**
   * Memory the process alone has. Windows: its private bytes (committed), what paging pressure is measured by there.
   * Linux: its resident anonymous memory (`RssAnon` in /proc, since #16 step 9), the closest figure Linux keeps.
   * macOS: only for the app window, its private footprint as the window itself reads it (the preload fills it in);
   * absent for every other process, where only the working set is known.
   */
  privateBytes?: number
}

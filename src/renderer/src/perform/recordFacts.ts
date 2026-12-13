/**
 * The stored fields of a record that the deck strip's headline does not carry
 * (README 10: "100% of the metadata for each record"): identifiers, where the
 * record was first seen, how its audio arrived, and the labels the human typed
 * on its Drops and Breaks while preparing it.
 *
 * Marker labels are looked up from the record's preparation by marker id
 * rather than carried in the core `Section`: they are display text and have no
 * part in the mix logic.
 */
import { formatClock } from '@core/format'
import { barNumberOf } from '@core/grid'
import { isUsableMeter } from '@core/structure'
import type { Marker, MarkerId, PlaylistId, Section, SectionRole, SelectorRecord } from '@shared/types'
import { PROVIDER_LABEL } from '../state/recordView'
import { ROLE_LABEL } from './mixModel'

export interface RecordFact {
  term: string
  value: string
  /** Opened in the system browser through the main process; never navigated to inside the app. */
  url?: string
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '–'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const CHANNELS: Record<number, string> = { 1: 'mono', 2: 'stereo' }

/** Dates are stored as ISO strings; one that does not parse is shown as stored rather than dropped. */
function formatDate(iso: string): string {
  const time = Date.parse(iso)
  return Number.isNaN(time) ? iso : new Date(time).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}

/** Marker id → the label the human typed on it (blank labels left out). */
export function markerLabels(markers: readonly Marker[] | undefined): Map<MarkerId, string> {
  const labels = new Map<MarkerId, string>()
  for (const marker of markers ?? []) {
    const label = marker.label?.trim()
    if (label) labels.set(marker.id, label)
  }
  return labels
}

/** The human's label of the marker that starts a section, if it has one. */
export function sectionLabel(section: Pick<Section, 'markerId'> | undefined, labels: ReadonlyMap<MarkerId, string>): string | undefined {
  return section?.markerId !== undefined ? labels.get(section.markerId) : undefined
}

/** A role name with the human's label after it, as the Prepare canvas writes its flags. */
export function withLabel(roleText: string, label: string | undefined): string {
  return label ? `${roleText} · ${label}` : roleText
}

export interface MarkerFact {
  id: MarkerId
  beat: number
  /** 1-based bar the marker sits in, when the record has a usable meter. */
  bar?: number
  /** The marker's role in the structure ("Prime Drop", "Preprime Break", …), or its plain kind. */
  role: string
  label?: string
}

const KIND_LABEL: Record<Marker['kind'], string> = { drop: 'Drop', break: 'Break' }

/** Every labelled beat of the record in playing order, with its role in the structure and the human's text. */
export function markerFacts(record: SelectorRecord, sections: readonly Pick<Section, 'markerId' | 'role'>[]): MarkerFact[] {
  const roles = new Map<MarkerId, SectionRole>()
  for (const section of sections) if (section.markerId !== undefined) roles.set(section.markerId, section.role)
  const meter = isUsableMeter(record.prep.meter) ? record.prep.meter : undefined
  return [...record.prep.markers]
    .sort((a, b) => a.beat - b.beat)
    .map((marker) => {
      const role = roles.get(marker.id)
      const label = marker.label?.trim()
      return {
        id: marker.id,
        beat: marker.beat,
        ...(meter ? { bar: barNumberOf(meter, marker.beat) } : {}),
        role: role ? ROLE_LABEL[role] : KIND_LABEL[marker.kind],
        ...(label ? { label } : {}),
      }
    })
}

/**
 * Identity, provenance and file facts of a record. Fields the record does not
 * carry produce no row; `playlistName` resolves the playlists a source was
 * seen in.
 */
export function recordFacts(record: SelectorRecord, playlistName: (id: PlaylistId) => string | undefined = () => undefined): RecordFact[] {
  const facts: RecordFact[] = []
  if (record.isrc) facts.push({ term: 'ISRC', value: record.isrc })
  if (record.providerDurationMs !== undefined) facts.push({ term: 'Listed length', value: formatClock(record.providerDurationMs / 1000) })
  for (const source of record.sources) {
    const seenIn = source.playlistIds.map(playlistName).filter((name): name is string => name !== undefined)
    facts.push({
      term: 'Source',
      value: `${PROVIDER_LABEL[source.provider]} · ${source.trackId}${seenIn.length > 0 ? ` · in ${seenIn.join(', ')}` : ''}`,
      ...(source.url ? { url: source.url } : {}),
    })
  }
  const audio = record.audio
  if (audio) {
    const channels = audio.channels !== undefined ? (CHANNELS[audio.channels] ?? `${audio.channels} channels`) : undefined
    facts.push({ term: 'File', value: [audio.fileName, formatBytes(audio.sizeBytes), channels].filter((part) => part !== undefined).join(' · ') })
    facts.push({
      term: 'Acquired',
      value: `${audio.origin === 'beatport' ? 'Bought on Beatport' : 'Imported by hand'} · ${formatDate(audio.importedAt)}`,
      ...(audio.beatportUrl ? { url: audio.beatportUrl } : {}),
    })
  }
  if (isUsableMeter(record.prep.meter)) {
    const { beatsPerBar, beatUnit, downbeatOffset } = record.prep.meter
    facts.push({ term: 'Downbeat', value: `${beatsPerBar}/${beatUnit} · bar lines start on record beat ${downbeatOffset}` })
  }
  if (record.artworkUrl) facts.push({ term: 'Artwork', value: record.artworkUrl, url: record.artworkUrl })
  facts.push({ term: 'Added', value: formatDate(record.createdAt) })
  facts.push({ term: 'Updated', value: formatDate(record.updatedAt) })
  facts.push({ term: 'Record id', value: record.id })
  return facts
}

/**
 * Text of a timeline flag: the role, then as much of the human's label as the
 * section has room for. A label that would not fit at least a few characters
 * is left off rather than reduced to an ellipsis; zooming in brings it back.
 */
export function flagText(roleText: string, label: string | undefined, roomChars: number): string {
  if (!label) return roleText
  const room = Math.floor(roomChars) - roleText.length - 3
  if (room < 4) return roleText
  return withLabel(roleText, label.length <= room ? label : `${label.slice(0, room - 1).trimEnd()}…`)
}

/**
 * Harmonic compatibility on the Camelot wheel (README 9d).
 *
 * The wheel arranges the 24 keys so that neighbours share all but one note:
 * moving one number, or switching letter on the same number, mixes cleanly.
 */
import type { KeyEstimate } from '@shared/types'
import { clamp01 } from './format'

export type KeyMode = KeyEstimate['mode']

/** Flat-leaning spellings (Db, Eb, Ab, Bb), as Serato, Rekordbox and Beatport show keys; the same as the key detector's. */
export const NOTE_NAMES: readonly string[] = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B']

export interface CamelotCode {
  /** 1..12 */
  number: number
  /** A = minor, B = major. */
  letter: 'A' | 'B'
}

function pitchClass(tonic: number): number {
  return ((Math.round(tonic) % 12) + 12) % 12
}

/** Wheel number of a major key: C = 8, and each fifth up is one step clockwise. */
function majorNumber(tonic: number): number {
  return ((pitchClass(tonic) * 7 + 7) % 12) + 1
}

export function camelotOf(tonic: number, mode: KeyMode): string {
  // A minor key shares its wheel number with its relative major, three semitones up.
  return mode === 'major' ? `${majorNumber(tonic)}B` : `${majorNumber(tonic + 3)}A`
}

export function parseCamelot(code: string): CamelotCode | undefined {
  const match = /^\s*(\d{1,2})\s*([ABab])\s*$/.exec(code)
  if (!match) return undefined
  const number = Number(match[1])
  if (number < 1 || number > 12) return undefined
  return { number, letter: match[2].toUpperCase() as 'A' | 'B' }
}

export function keyName(key: Pick<KeyEstimate, 'tonic' | 'mode'>): string {
  return `${NOTE_NAMES[pitchClass(key.tonic)]} ${key.mode}`
}

export interface CamelotRelation {
  /** Shortest way round the wheel between the two numbers, 0..6. */
  steps: number
  sameLetter: boolean
}

export function camelotRelation(a: string, b: string): CamelotRelation | undefined {
  const ca = parseCamelot(a)
  const cb = parseCamelot(b)
  if (!ca || !cb) return undefined
  const diff = Math.abs(ca.number - cb.number)
  return { steps: Math.min(diff, 12 - diff), sameLetter: ca.letter === cb.letter }
}

/**
 * Distance on the wheel: number steps (0..6) plus 1 for a letter change, so
 * 0 = same key, 1 = a classic compatible move, 7 = as far apart as possible.
 * Unparseable codes are treated as maximally distant.
 */
export function camelotDistance(a: string, b: string): number {
  const relation = camelotRelation(a, b)
  if (!relation) return 7
  return relation.steps + (relation.sameLetter ? 0 : 1)
}

/** How well two wheel positions mix, 0..1, before any confidence weighting. */
export function camelotCompatibility(a: string, b: string): number {
  const relation = camelotRelation(a, b)
  if (!relation) return 0.5
  const { steps, sameLetter } = relation
  if (sameLetter) {
    // Same key, one step (a fifth), two steps (a whole tone: the "energy boost"), then increasingly clashing.
    return [1, 0.9, 0.55, 0.3, 0.2, 0.12, 0.05][steps]
  }
  // Relative major/minor, the diagonal move, then clashes; the tritone-ish far side is the floor.
  return [0.85, 0.6, 0.35, 0.2, 0.12, 0.08, 0.03][steps]
}

export function describeCamelotMove(a: string, b: string): string {
  const relation = camelotRelation(a, b)
  if (!relation) return 'key unknown'
  const { steps, sameLetter } = relation
  if (steps === 0) return sameLetter ? 'same key' : 'relative major/minor'
  if (steps === 1) return sameLetter ? 'adjacent on the Camelot wheel' : 'diagonal on the Camelot wheel'
  if (steps === 2 && sameLetter) return 'two steps round the wheel (energy shift)'
  if (steps >= 5) return 'opposite side of the Camelot wheel (clash)'
  return `${steps} steps apart on the Camelot wheel`
}

function isUsableChroma(chroma: readonly number[] | undefined): chroma is readonly number[] {
  return Array.isArray(chroma) && chroma.length === 12 && chroma.every((v) => Number.isFinite(v))
}

/** Pearson correlation of two chroma vectors mapped to 0..1; undefined if either is flat or malformed. */
export function chromaSimilarity(a: readonly number[] | undefined, b: readonly number[] | undefined): number | undefined {
  if (!isUsableChroma(a) || !isUsableChroma(b)) return undefined
  let meanA = 0
  let meanB = 0
  for (let i = 0; i < 12; i++) {
    meanA += a[i] / 12
    meanB += b[i] / 12
  }
  let cov = 0
  let varA = 0
  let varB = 0
  for (let i = 0; i < 12; i++) {
    const da = a[i] - meanA
    const db = b[i] - meanB
    cov += da * db
    varA += da * da
    varB += db * db
  }
  if (varA <= 1e-12 || varB <= 1e-12) return undefined
  return clamp01((cov / Math.sqrt(varA * varB) + 1) / 2)
}

/** Share of the score decided by the wheel when both keys are certain; the rest is measured chroma. */
export const WHEEL_WEIGHT = 0.7
/** Score assumed for the wheel's share when a key estimate cannot be trusted. */
const NEUTRAL = 0.5

/**
 * Harmonic compatibility of two records, 0..1.
 *
 * The Camelot verdict is only as good as the key detection behind it, so its
 * share is scaled by the joint confidence and the remainder falls back to
 * neutral: an uncertain key neither condemns nor blesses a pairing. The chroma
 * correlation is measured directly from the audio and keeps its full share.
 */
export function harmonicCompatibility(a: KeyEstimate, b: KeyEstimate): number {
  const confidence = Math.sqrt(clamp01(finiteOr(a.confidence, 0)) * clamp01(finiteOr(b.confidence, 0)))
  const wheel = camelotCompatibility(camelotOf(a.tonic, a.mode), camelotOf(b.tonic, b.mode))
  const chroma = chromaSimilarity(a.chroma, b.chroma)
  const wheelShare = chroma === undefined ? 1 : WHEEL_WEIGHT
  const wheelPart = wheelShare * (confidence * wheel + (1 - confidence) * NEUTRAL)
  const chromaPart = chroma === undefined ? 0 : (1 - WHEEL_WEIGHT) * chroma
  return clamp01(wheelPart + chromaPart)
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback
}

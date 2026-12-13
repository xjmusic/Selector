import { ANALYSIS_VERSION, type BeatGrid } from './types'

/** Stable fingerprint of a beat grid; equal grids give equal keys. Used for `RecordAnalysis.gridKey`. */
export const gridKey = (grid: BeatGrid): string => `${grid.bpm.toFixed(4)}@${grid.firstBeatSec.toFixed(5)}`

/** Value of `SelectorRecord.analysisKey` for an up-to-date analysis of this grid. */
export const analysisKeyFor = (grid: BeatGrid): string => `v${ANALYSIS_VERSION}:${gridKey(grid)}`

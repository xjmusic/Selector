import { ANALYSIS_VERSION, type BeatGrid } from './types'

/** Stable fingerprint of a beat grid; equal grids give equal keys. Used for `RecordAnalysis.gridKey`. */
export const gridKey = (grid: BeatGrid): string => `${grid.bpm.toFixed(4)}@${grid.firstBeatSec.toFixed(5)}`

/** Value of `SelectorRecord.analysisKey` for an up-to-date analysis of this grid. */
export const analysisKeyFor = (grid: BeatGrid): string => `v${ANALYSIS_VERSION}:${gridKey(grid)}`

/**
 * `GridSuggestion.confidence` at or above which a detected grid is shown as steady ("locked"); below it the
 * human is asked to check the grid closely. Confidence says how well the tempo holds across the record,
 * not that the downbeat or the half/double-time choice is right: the human still checks by ear.
 */
export const STEADY_GRID_CONFIDENCE = 0.8

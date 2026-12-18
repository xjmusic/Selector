/**
 * Start-up entry of the audio side, imported once from the renderer's main
 * module: registers the engine's smoke checks and starts the background
 * analysis of newly acquired records.
 */
import { startBackgroundAnalysis } from '../audio/analysisService'
import '../audio/smokeChecks'
import './smokeChecks'
import '../audio/decoderSmokeChecks'

startBackgroundAnalysis()

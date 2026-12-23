/**
 * Types of `catalog.mjs`, written by hand: the generated module is JavaScript, and this lets TypeScript read it
 * without `allowJs` for the whole repository. Only the names the app uses are listed (src/main/usageReporting.ts);
 * `catalog.mjs` is generated from `.signal/` and is never edited, and this file is kept in step with it by
 * src/main/usageReporting.test.ts, which checks every name here against the generated module and against
 * `.signal/catalog.yaml`'s lists.
 *
 * `number`, not literal types: the values are the generator's to choose.
 */
export declare const DIGEST: string
export declare const STREAM: string

/** The catalog as the client takes it. Opaque here: the app hands it over and reads only what follows. */
export declare const CATALOG: Readonly<{
  digest: string
  stream: string
  name: string
  wire: { channels: string[]; languages: string[]; traits: string[]; nodes: string[]; metrics: { id: number; name: string; type: string; labels?: string[]; bits?: string[] }[] }
  consent: { mode: string; consent_version: number; policy_url: string | null }
  copy: Record<string, Record<string, string>>
}>

/** Metric ids. */
export declare const M: Readonly<{
  FEATURES: number
  SET_LENGTH: number
  TRANSITIONS: number
  DEMO_LIMIT: number
  FAILURES: number
}>

/** Label indexes, each under its metric's name. */
export declare const L: Readonly<{
  FEATURES_IMPORT: number
  FEATURES_DEMO_CRATE: number
  FEATURES_RECORD_CONFIRMED: number
  FEATURES_SUGGESTIONS_ACCEPTED: number
  FEATURES_SET_STARTED: number
  FEATURES_SET_STOPPED: number
  FEATURES_REROLL: number
  FEATURES_MANUAL_PICK: number
  DEMO_LIMIT_LIBRARY_FULL: number
  DEMO_LIMIT_FULL_VERSION_OPENED: number
  FAILURES_IMPORT: number
  FAILURES_ANALYSIS: number
  FAILURES_AUDIO_OUTPUT: number
}>

/** Milestones, as (metric << 6) | bit. */
export declare const MS: Readonly<{
  MENU: number
  CORE_LOOP_START: number
  CORE_LOOP_COMPLETE: number
  GETTING_STARTED_MUSIC_IMPORTED: number
  GETTING_STARTED_RECORD_PREPARED: number
  GETTING_STARTED_THREE_PREPARED: number
  GETTING_STARTED_SET_STARTED: number
  GETTING_STARTED_FIRST_TRANSITION: number
  GETTING_STARTED_DEMO_CRATE_ADDED: number
}>

/** Node indexes: the app's screens. */
export declare const N: Readonly<{
  WELCOME: number
  LIBRARY: number
  PREPARE: number
  PERFORM: number
  CONNECTIONS: number
  SETTINGS: number
}>

/** Trait bits. */
export declare const T: Readonly<{
  STARTED_WITH_DEMO_CRATE: number
}>

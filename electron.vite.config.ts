import { resolve } from 'node:path'
import { defineConfig, loadEnv } from 'electron-vite'
import type { Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { parseEdition, parseStore } from './src/shared/edition'

const alias = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@core': resolve(__dirname, 'src/core'),
  '@dsp': resolve(__dirname, 'src/dsp'),
}

// What kind of build this is, read once from the environment and fixed in the code (src/shared/edition.ts explains
// the editions). A value that is not one of the known ones stops the build here, with the message of parseEdition or
// parseStore: a typo must never quietly produce the full edition under the demo's name, or the other way round.
//
//   SELECTOR_EDITION     full (default) | demo
//   SELECTOR_STORE       empty (default: a direct build) | steam | microsoft-store | mac-app-store
//   SELECTOR_SIGNAL_KEY  empty (default): the build uses the usage stream's public key that is in the code
//                        (SIGNAL_STREAM_KEY in src/main/usage.ts, the one place either is read). Set, it takes that
//                        key's place, for a build that should report to another stream. Store builds do not set it.
const edition = parseEdition(process.env.SELECTOR_EDITION)
const store = parseStore(process.env.SELECTOR_STORE)
const signalKey = (process.env.SELECTOR_SIGNAL_KEY ?? '').trim()
if (signalKey.length > 200 || /\s/.test(signalKey)) throw new Error('SELECTOR_SIGNAL_KEY must be one word of at most 200 characters (or unset).')

// YouTube is offered to everyone, so a store build without XJ Music's client would ship a card that cannot connect.
if (store && !loadEnv('production', __dirname).MAIN_VITE_YOUTUBE_CLIENT_SECRET?.trim()) {
  console.warn(`\nWARNING: this ${store} build has no MAIN_VITE_YOUTUBE_CLIENT_SECRET, so YouTube cannot connect in it.\n`)
}

// The same three constants in the main process, the preload and the renderer.
const define = {
  __SELECTOR_EDITION__: JSON.stringify(edition),
  __SELECTOR_STORE__: JSON.stringify(store ?? ''),
  __SELECTOR_SIGNAL_KEY__: JSON.stringify(signalKey),
}

/**
 * Writes out/main/edition.json beside the main bundle: what this build was built as, readable without running it.
 * scripts/check-asar.mjs holds a package to it (a demo package must carry a demo build, and the other way round) and
 * scripts/smoke.mjs reads it to know which self-checks fit. The app itself never reads the file: its edition is in
 * its code.
 */
const editionManifest = (): Plugin => ({
  name: 'selector-edition-manifest',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'edition.json', source: `${JSON.stringify({ edition, store: store ?? '' })}\n` })
  },
})

export default defineConfig({
  main: {
    resolve: { alias },
    define,
    plugins: [editionManifest()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          // The decode helper's preload (issue #16, step 4b). Here rather than in the preload build, which must stay
          // one file (below); it imports only 'electron', so it comes out as one file of its own.
          decoderPreload: resolve(__dirname, 'src/preload/decoder.ts'),
        },
      },
    },
  },
  preload: {
    resolve: { alias },
    define,
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/preload/index.ts') },
        // The main window is sandboxed (src/main/window.ts), and a sandboxed preload cannot require() a chunk
        // beside it: whatever the preload comes to import, it must stay one file.
        output: { inlineDynamicImports: true },
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: { alias: { ...alias, '@renderer': resolve(__dirname, 'src/renderer/src') } },
    define,
    plugins: [react()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          // The decode helper's page (issue #16, step 4b): a hidden window that decodes and stretches, then goes.
          decoder: resolve(__dirname, 'src/renderer/decoder/index.html'),
        },
      },
    },
    worker: { format: 'es' },
  },
})

import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const alias = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@core': resolve(__dirname, 'src/core'),
  '@dsp': resolve(__dirname, 'src/dsp'),
}

export default defineConfig({
  main: {
    resolve: { alias },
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

import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@core': resolve(__dirname, 'src/core'),
      '@dsp': resolve(__dirname, 'src/dsp'),
      '@renderer': resolve(__dirname, 'src/renderer/src'),
    },
  },
  test: {
    environment: 'node',
    // scripts/*.test.mjs: the arithmetic of the measurement scripts (memory-report.mjs), which is logic like any other.
    include: ['src/**/*.test.ts', 'scripts/**/*.test.mjs'],
    testTimeout: 30000,
  },
})

import { defineConfig } from 'vitest/config'

// Mirrors the build-time defines in electron.vite.config.ts so renderer modules import cleanly under test.
export default defineConfig({
  define: { __DEV__: false },
  test: { include: ['tests/**/*.test.ts'] },
})

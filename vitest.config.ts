import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx'],
    setupFiles: ['tests/setup.ts'],
    testTimeout: 20_000,
    fileParallelism: false,
    // Vitest 4 REMOVED `environmentMatchGlobs`. Per-file environment is
    // selected with a `// @vitest-environment jsdom` docblock at the top of
    // each component test instead. Node stays the default here.
    environment: 'node',
  },
})

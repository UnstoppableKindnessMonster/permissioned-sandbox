import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      // TEST-ONLY. The root package.json deliberately does NOT depend on
      // @repo/db-core or @repo/db-readonly: Node resolution walks up the
      // directory tree, so a root dependency on either would make it
      // resolvable from every app and silently defeat Lock 1 (in either
      // direction — apps/experiment gaining db-core, or apps/core gaining
      // db-readonly it never declared). Tests legitimately need both
      // credentials to verify the boundary, so both aliases are scoped
      // here, where neither can affect either app's build.
      '@repo/db-core': resolve(__dirname, 'packages/db-core/src/index.ts'),
      '@repo/db-readonly': resolve(__dirname, 'packages/db-readonly/src/index.ts'),
    },
  },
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

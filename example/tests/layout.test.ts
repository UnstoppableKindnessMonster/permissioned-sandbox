import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const workspace = resolve(__dirname, '..')          // example/
const repoRoot = resolve(workspace, '..')           // repository root

describe('published layout', () => {
  it('keeps the explanation at the repository root', () => {
    for (const f of ['README.md', 'AGENTS.md', 'CLAUDE.md', 'docs/PROMOTION.md']) {
      expect(existsSync(resolve(repoRoot, f))).toBe(true)
    }
  })

  it('keeps the implementation under example/', () => {
    for (const f of ['package.json', 'docker-compose.yml', 'apps/core', 'apps/experiment',
                     'packages/ui', 'db/migrations', 'scripts/db-apply.sh']) {
      expect(existsSync(resolve(workspace, f))).toBe(true)
    }
  })

  it('does not leave a second workspace root at the top level', () => {
    expect(existsSync(resolve(repoRoot, 'package.json'))).toBe(false)
    expect(existsSync(resolve(repoRoot, 'pnpm-workspace.yaml'))).toBe(false)
  })

  it('tells the reader where the example lives and how to run it', () => {
    const readme = readFileSync(resolve(repoRoot, 'README.md'), 'utf8')
    expect(readme).toMatch(/cd example/)
  })
})

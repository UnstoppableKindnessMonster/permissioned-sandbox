import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '..')       // example/
const repoRoot = resolve(root, '..')        // repository root, where AGENTS.md, CLAUDE.md, .claude/ live
const read = (p: string) => readFileSync(resolve(root, p), 'utf8')
const readRepoRoot = (p: string) => readFileSync(resolve(repoRoot, p), 'utf8')

describe('agent context files', () => {
  it('ships a root AGENTS.md and a CLAUDE.md that defers to it', () => {
    expect(existsSync(resolve(repoRoot, 'AGENTS.md'))).toBe(true)
    expect(readRepoRoot('CLAUDE.md')).toContain('AGENTS.md')
  })

  it('scopes instructions per app', () => {
    expect(read('apps/core/AGENTS.md')).toContain('core_user')
    expect(read('apps/experiment/AGENTS.md')).toContain('experiment_user')
  })

  it('states plainly that these files are not the security boundary', () => {
    expect(readRepoRoot('AGENTS.md')).toMatch(/not (the )?(a )?security boundary/i)
    expect(read('apps/experiment/AGENTS.md')).toMatch(/not (the )?(a )?security boundary/i)
  })

  it('tells an agent in the sandbox which client to use and which is unavailable', () => {
    const doc = read('apps/experiment/AGENTS.md')
    expect(doc).toContain('@repo/db-readonly')
    expect(doc).toContain('@repo/db-core')
  })

  it('documents the silent-UPDATE semantics where an agent will hit them', () => {
    expect(read('apps/experiment/AGENTS.md')).toMatch(/0 rows|zero rows/i)
  })

  it('ships both skills with frontmatter', () => {
    for (const p of ['.claude/skills/experiment-feature/SKILL.md', '.claude/skills/promote-to-core/SKILL.md']) {
      const doc = readRepoRoot(p)
      expect(doc.startsWith('---')).toBe(true)
      expect(doc).toMatch(/^name:/m)
      expect(doc).toMatch(/^description:/m)
    }
  })
})

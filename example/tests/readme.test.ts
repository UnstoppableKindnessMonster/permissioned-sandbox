import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '..')       // example/
const repoRoot = resolve(root, '..')         // repository root, where README.md lives

const readme = readFileSync(resolve(repoRoot, 'README.md'), 'utf8')

describe('README', () => {
  it('covers every required section', () => {
    for (const heading of [
      'What this is', 'Prerequisites', 'Install and run', 'Verifying the boundary',
      'How the boundary works', 'Why not middleware', 'Adapting this to your stack',
      'Promotion', 'Limitations',
    ]) {
      expect(readme).toContain(heading)
    }
  })

  it('covers each deployment platform', () => {
    for (const platform of ['Vercel', 'AWS', 'Google Cloud', 'Kubernetes', 'Docker Compose']) {
      expect(readme).toContain(platform)
    }
  })

  it('states that the platform mechanisms are credential delivery, not the boundary', () => {
    expect(readme).toMatch(/not the security boundary/i)
  })

  it('documents the silent UPDATE semantics', () => {
    expect(readme).toMatch(/0 rows affected|zero rows affected/i)
  })

  it('does not claim the grants defend against credential disclosure', () => {
    expect(readme).toMatch(/credential disclosure|leaked credential/i)
  })
})

// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen } from '@testing-library/react'
import { ProjectHealthBadge, healthOf } from '@repo/ui'
import type { Project } from '@repo/types'

const root = resolve(__dirname, '..')       // example/
const repoRoot = resolve(root, '..')        // repository root, where docs/ lives

const project: Project = {
  id: 'p', name: 'Atlas', description: '',
  createdAt: new Date('2026-01-01').toISOString(),
  updatedAt: new Date(Date.now() - 60 * 86_400_000).toISOString(),
}

describe('promotion', () => {
  it('the component now lives in the shared package', () => {
    expect(existsSync(resolve(root, 'packages/ui/src/project-health.tsx'))).toBe(true)
    expect(existsSync(resolve(root, 'apps/experiment/components/project-health.tsx'))).toBe(false)
  })

  it('is exported from @repo/ui and behaves identically', () => {
    expect(healthOf(project)).toBe('stale')
    render(<ProjectHealthBadge project={project} />)
    expect(screen.getByText(/stale/i)).toBeTruthy()
  })

  it('both apps import it from @repo/ui', () => {
    const expPage = readFileSync(resolve(root, 'apps/experiment/app/page.tsx'), 'utf8')
    const corePage = readFileSync(resolve(root, 'apps/core/app/page.tsx'), 'utf8')
    expect(expPage).toContain('@repo/ui')
    expect(expPage).not.toContain('../components/project-health')
    expect(corePage).toContain('ProjectHealthBadge')
    expect(corePage).toContain('@repo/ui')
  })

  it('the promotion is documented with a real diffstat', () => {
    const doc = readFileSync(resolve(repoRoot, 'docs/PROMOTION.md'), 'utf8')
    // Assert the literal reported by the actual commit, not a loose pattern
    // that would pass on a fabricated number.
    expect(doc).toContain('7 files changed, 60 insertions(+), 5 deletions(-)')
  })
})

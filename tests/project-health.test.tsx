// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { healthOf, ProjectHealthBadge } from '../apps/experiment/components/project-health'
import type { Project } from '@repo/types'

const at = (daysAgo: number): Project => ({
  id: 'p', name: 'P', description: '',
  createdAt: new Date('2026-01-01').toISOString(),
  updatedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
})

describe('healthOf', () => {
  it('is fresh within 7 days', () => expect(healthOf(at(3))).toBe('fresh'))
  it('is aging between 7 and 30 days', () => expect(healthOf(at(14))).toBe('aging'))
  it('is stale beyond 30 days', () => expect(healthOf(at(60))).toBe('stale'))
  it('treats the boundaries as inclusive of the lower band', () => {
    expect(healthOf(at(7))).toBe('aging')
    expect(healthOf(at(30))).toBe('stale')
  })
})

describe('ProjectHealthBadge', () => {
  it('renders the health label', () => {
    render(<ProjectHealthBadge project={at(60)} />)
    expect(screen.getByText(/stale/i)).toBeTruthy()
  })
})

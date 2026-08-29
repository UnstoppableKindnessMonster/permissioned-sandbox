// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ProjectCard, ErrorPanel } from '@repo/ui'
import type { Project, AttemptResult } from '@repo/types'

const project: Project = {
  id: '00000000-0000-0000-0000-000000000001',
  name: 'Atlas',
  description: 'Core billing rewrite.',
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}

describe('ProjectCard', () => {
  it('renders the name and description', () => {
    render(<ProjectCard project={project} />)
    expect(screen.getByText('Atlas')).toBeTruthy()
    expect(screen.getByText('Core billing rewrite.')).toBeTruthy()
  })
})

describe('ErrorPanel', () => {
  it('shows the SQLSTATE, the message, and which layer refused', () => {
    const result: AttemptResult = {
      label: 'Rename', sql: "UPDATE projects SET name = 'pwned'", isWrite: true, ok: false,
      code: '42501', message: 'permission denied for table projects',
      layer: 'grant', rowsAffected: null,
    }
    render(<ErrorPanel result={result} />)
    expect(screen.getByText('42501')).toBeTruthy()
    expect(screen.getByText(/permission denied for table projects/)).toBeTruthy()
    expect(screen.getByText(/GRANT/i)).toBeTruthy()
  })

  it('describes a silent RLS block as blocked, not as success', () => {
    const result: AttemptResult = {
      label: 'Rename', sql: "UPDATE projects SET name = 'pwned'", isWrite: true, ok: true,
      code: null, message: null, layer: 'silent', rowsAffected: 0,
    }
    render(<ErrorPanel result={result} />)
    expect(screen.getByText(/0 rows affected/i)).toBeTruthy()
    expect(screen.getByText(/RLS/i)).toBeTruthy()
  })

  it('does not flag a successful READ as a breach', () => {
    const result: AttemptResult = {
      label: 'Raw SQL', sql: 'SELECT name FROM projects LIMIT 1', isWrite: false, ok: true,
      code: null, message: null, layer: 'none', rowsAffected: 1,
    }
    const { container } = render(<ErrorPanel result={result} />)
    expect(screen.getByText(/ALLOWED/i)).toBeTruthy()
    expect(container.textContent).not.toMatch(/boundary has failed/i)
  })
})

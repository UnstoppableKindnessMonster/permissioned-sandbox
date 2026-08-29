import { describe, it, expect } from 'vitest'
import type { Project, ProjectInput, AttemptResult, DenialLayer } from '@repo/types'

describe('@repo/types', () => {
  it('Project has no internal_cost field — the sandbox has no grant on that column', () => {
    const project: Project = {
      id: '00000000-0000-0000-0000-000000000001',
      name: 'Atlas',
      description: 'Core billing rewrite.',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }
    // Runtime: the shape carries exactly these five keys and nothing else.
    expect(Object.keys(project).sort()).toEqual([
      'createdAt', 'description', 'id', 'name', 'updatedAt',
    ])
    // Compile time: this line must remain an error. If someone adds
    // internalCost to Project, @ts-expect-error becomes unused and `tsc`
    // fails — which is the point.
    // @ts-expect-error internalCost must not exist on the shared type
    void project.internalCost
  })

  it('ProjectInput is the writable subset', () => {
    const input: ProjectInput = { name: 'x', description: 'y' }
    expect(Object.keys(input).sort()).toEqual(['description', 'name'])
  })

  it('DenialLayer includes the silent case', () => {
    const layers: DenialLayer[] = ['grant', 'rls', 'silent', 'none', 'unknown']
    expect(layers).toHaveLength(5)
  })

  it('AttemptResult carries both a code and a message, since the code alone is ambiguous', () => {
    const r: AttemptResult = {
      label: 'Rename', sql: 'UPDATE ...', isWrite: true, ok: false,
      code: '42501', message: 'permission denied for table projects',
      layer: 'grant', rowsAffected: null,
    }
    expect(r.code).toBe('42501')
  })
})

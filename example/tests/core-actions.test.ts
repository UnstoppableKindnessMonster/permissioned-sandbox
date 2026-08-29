import { describe, it, expect, afterAll, vi } from 'vitest'
import { listProjects, createProject, renameProject, deleteProject } from '../apps/core/app/actions'
import { coreDb } from '@repo/db-core'

// The actions are exercised here against the real database, without a Next
// runtime. revalidatePath needs a request context that does not exist in a
// plain Vitest process, so it is stubbed. The database calls underneath —
// which are what this test is actually about — are entirely real.
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

afterAll(() => coreDb.end())

describe('core app data actions', () => {
  it('lists seeded projects', async () => {
    const projects = await listProjects()
    expect(projects.length).toBeGreaterThanOrEqual(3)
    expect(projects[0]).toHaveProperty('name')
  })

  it('creates, renames, and deletes', async () => {
    const created = await createProject({ name: 'Core Probe', description: 'temp' })
    expect(created.name).toBe('Core Probe')

    const renamed = await renameProject(created.id, 'Core Probe Renamed')
    expect(renamed).toBe(1)

    const removed = await deleteProject(created.id)
    expect(removed).toBe(1)

    const after = await listProjects()
    expect(after.find(p => p.id === created.id)).toBeUndefined()
  })
})

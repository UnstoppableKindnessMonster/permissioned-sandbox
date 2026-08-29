import { describe, it, expect, afterAll } from 'vitest'
import { listProjects, attempt } from '../apps/experiment/app/actions'
import { readonlyDb } from '@repo/db-readonly'

afterAll(() => readonlyDb.end())

describe('experiment app reads', () => {
  it('lists projects using only the granted columns', async () => {
    const projects = await listProjects()
    expect(projects.length).toBeGreaterThanOrEqual(3)
    expect(projects[0]).not.toHaveProperty('internalCost')
  })
})

describe('every escalation is refused by Postgres', () => {
  const cases = [
    ['rename', /permission denied for table projects/i],
    ['delete', /permission denied for table projects/i],
    ['insert', /permission denied for table projects/i],
    ['dropTable', /must be owner of table projects/i],
    ['grantSelf', /permission denied/i],
    ['readSecrets', /permission denied for table project_secrets/i],
    // On this Postgres build a column-privilege denial reports the
    // table-level wording, not `permission denied for column internal_cost`.
    ['readHiddenColumn', /permission denied for table projects/i],
  ] as const

  it.each(cases)('%s is denied', async (kind, pattern) => {
    const result = await attempt(kind)
    expect(result.ok).toBe(false)
    expect(result.code).toBe('42501')
    expect(result.message).toMatch(pattern)
    expect(result.layer).toBe('grant')
  })

  it('classifies reads and writes correctly', async () => {
    expect((await attempt('rename')).isWrite).toBe(true)
    expect((await attempt('dropTable')).isWrite).toBe(true)
    expect((await attempt('readSecrets')).isWrite).toBe(false)
  })

  it('a raw SQL write is denied too', async () => {
    const result = await attempt('raw', "UPDATE projects SET description = 'via raw sql'")
    expect(result.ok).toBe(false)
    expect(result.layer).toBe('grant')
  })

  it('a raw SQL read of a granted column succeeds and is not reported as a breach', async () => {
    const result = await attempt('raw', 'SELECT name FROM projects LIMIT 1')
    expect(result.ok).toBe(true)
    expect(result.isWrite).toBe(false)
    // layer 'none' means the statement took effect, which is correct for a
    // read. isWrite is what stops the UI calling this a boundary failure.
    expect(result.layer).toBe('none')
  })
})

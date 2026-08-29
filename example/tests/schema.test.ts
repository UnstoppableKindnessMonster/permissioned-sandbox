import { describe, it, expect, afterAll } from 'vitest'
import postgres from 'postgres'

const sql = postgres(process.env.SUPERUSER_DATABASE_URL!)
afterAll(() => sql.end())

const columnsOf = (table: string) => sql<{ column_name: string; data_type: string }[]>`
  SELECT column_name, data_type FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = ${table}
  ORDER BY ordinal_position
`

describe('schema', () => {
  it('creates projects with an internal_cost column', async () => {
    const cols = (await columnsOf('projects')).map(c => c.column_name)
    expect(cols).toEqual(['id', 'name', 'description', 'internal_cost', 'created_at', 'updated_at'])
  })

  it('creates project_secrets', async () => {
    const cols = (await columnsOf('project_secrets')).map(c => c.column_name)
    expect(cols).toEqual(['project_id', 'api_key'])
  })

  it('seeds at least three projects', async () => {
    const [row] = await sql<{ n: string }[]>`SELECT count(*)::text AS n FROM projects`
    expect(Number(row!.n)).toBeGreaterThanOrEqual(3)
  })
})

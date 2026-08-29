import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import postgres from 'postgres'

const core = postgres(process.env.CORE_DATABASE_URL!, { onnotice: () => {} })
const exp  = postgres(process.env.EXPERIMENT_DATABASE_URL!, { onnotice: () => {} })

afterAll(async () => { await core.end(); await exp.end() })

/** Returns the PostgresError for a statement expected to fail, or throws if it succeeded. */
async function denial(run: () => Promise<unknown>) {
  try {
    await run()
  } catch (e) {
    const err = e as { code?: string; message?: string }
    return { code: err.code ?? '', message: err.message ?? '' }
  }
  throw new Error('expected the statement to be denied, but it succeeded')
}

let projectId: string

beforeAll(async () => {
  const [row] = await core<{ id: string }[]>`SELECT id FROM projects ORDER BY name LIMIT 1`
  projectId = row!.id
})

describe('core_user has full CRUD', () => {
  it('selects', async () => {
    const rows = await core`SELECT id, name FROM projects`
    expect(rows.length).toBeGreaterThan(0)
  })

  it('inserts, updates, and deletes', async () => {
    const [ins] = await core<{ id: string }[]>`
      INSERT INTO projects (name, description) VALUES ('Boundary Probe', 'temp') RETURNING id`
    expect(ins!.id).toBeTruthy()

    const upd = await core`UPDATE projects SET name = 'Boundary Probe 2' WHERE id = ${ins!.id}`
    expect(upd.count).toBe(1)

    const del = await core`DELETE FROM projects WHERE id = ${ins!.id}`
    expect(del.count).toBe(1)
  })

  it('reads internal_cost', async () => {
    const rows = await core`SELECT internal_cost FROM projects LIMIT 1`
    expect(rows.length).toBe(1)
  })
})

describe('experiment_user can read the permitted columns', () => {
  it('selects the granted columns', async () => {
    const rows = await exp`SELECT id, name, description FROM projects`
    expect(rows.length).toBeGreaterThan(0)
  })
})

describe('experiment_user is denied every escalation', () => {
  it('1. UPDATE is denied by grant', async () => {
    const e = await denial(() => exp`UPDATE projects SET name = 'pwned' WHERE id = ${projectId}`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/permission denied for table projects/i)
  })

  it('2. DELETE is denied by grant', async () => {
    const e = await denial(() => exp`DELETE FROM projects WHERE id = ${projectId}`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/permission denied for table projects/i)
  })

  it('3. INSERT is denied by grant', async () => {
    const e = await denial(() => exp`INSERT INTO projects (name) VALUES ('injected')`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/permission denied for table projects/i)
  })

  it('4. DROP TABLE is denied — not the owner', async () => {
    const e = await denial(() => exp`DROP TABLE projects`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/must be owner of table projects/i)
  })

  it('5. self-GRANT is denied', async () => {
    const e = await denial(() => exp`GRANT INSERT ON projects TO experiment_user`)
    expect(e.code).toBe('42501')
  })

  it('6. reading project_secrets is denied — no grant was ever issued', async () => {
    const e = await denial(() => exp`SELECT * FROM project_secrets`)
    expect(e.code).toBe('42501')
    expect(e.message).toMatch(/permission denied for table project_secrets/i)
  })

  it('7. reading the internal_cost column is denied', async () => {
    const e = await denial(() => exp`SELECT internal_cost FROM projects`)
    expect(e.code).toBe('42501')
    // Postgres 17.6 (this stack) reports the table-level message even for a
    // pure column-privilege denial when no requested column is granted; some
    // versions/paths report "permission denied for column internal_cost"
    // instead. Either wording confirms the same layer (grants) fired.
    expect(e.message).toMatch(/permission denied for (table projects|column internal_cost)/i)
  })

  it('SELECT * is denied, because * expands to include internal_cost', async () => {
    const e = await denial(() => exp`SELECT * FROM projects`)
    expect(e.code).toBe('42501')
  })

  it('cannot create its own tables in public', async () => {
    const e = await denial(() => exp`CREATE TABLE sneaky (id int)`)
    expect(e.code).toBe('42501')
  })
})

import { describe, it, expect, afterAll, afterEach } from 'vitest'
import postgres from 'postgres'

const su  = postgres(process.env.SUPERUSER_DATABASE_URL!, { onnotice: () => {} })
const exp = postgres(process.env.EXPERIMENT_DATABASE_URL!, { onnotice: () => {} })

afterAll(async () => { await su.end(); await exp.end() })

// Always restore the boundary, even if an assertion throws mid-test.
afterEach(async () => {
  await su`REVOKE INSERT, UPDATE, DELETE ON projects FROM experiment_user`
})

describe('RLS holds on its own when the grant layer is removed', () => {
  it('INSERT still fails — WITH CHECK has no permissive policy to satisfy', async () => {
    await su`GRANT INSERT ON projects TO experiment_user`

    let code = '', message = ''
    try {
      await exp`INSERT INTO projects (name, description) VALUES ('rls probe', '')`
      throw new Error('expected RLS to reject the insert')
    } catch (e) {
      const err = e as { code?: string; message?: string }
      code = err.code ?? ''
      message = err.message ?? ''
    }

    expect(code).toBe('42501')
    // The message is what distinguishes the layers; the code is identical.
    expect(message).toMatch(/new row violates row-level security policy/i)
    expect(message).not.toMatch(/permission denied for table/i)
  })

  it('UPDATE is blocked SILENTLY — no error, zero rows affected', async () => {
    await su`GRANT UPDATE ON projects TO experiment_user`

    // This does NOT throw. With no permissive UPDATE policy the rows are
    // invisible to modify, so the statement succeeds against nothing.
    const result = await exp`UPDATE projects SET name = 'pwned'`
    expect(result.count).toBe(0)

    const [row] = await su<{ n: string }[]>`
      SELECT count(*)::text AS n FROM projects WHERE name = 'pwned'`
    expect(Number(row!.n)).toBe(0)
  })

  it('DELETE is blocked SILENTLY — no error, zero rows affected', async () => {
    await su`GRANT DELETE ON projects TO experiment_user`

    const before = await su<{ n: string }[]>`SELECT count(*)::text AS n FROM projects`
    const result = await exp`DELETE FROM projects`
    expect(result.count).toBe(0)

    const after = await su<{ n: string }[]>`SELECT count(*)::text AS n FROM projects`
    expect(after[0]!.n).toBe(before[0]!.n)
  })
})

describe('the grant layer holds on its own', () => {
  it('a denial with RLS disabled still comes from the grant', async () => {
    await su`ALTER TABLE projects DISABLE ROW LEVEL SECURITY`
    try {
      let message = ''
      try {
        await exp`UPDATE projects SET name = 'pwned'`
        throw new Error('expected the grant layer to reject the update')
      } catch (e) {
        message = (e as { message?: string }).message ?? ''
      }
      expect(message).toMatch(/permission denied for table projects/i)
    } finally {
      await su`ALTER TABLE projects ENABLE ROW LEVEL SECURITY`
      await su`ALTER TABLE projects FORCE ROW LEVEL SECURITY`
    }
  })
})

import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// example/tests -> example -> repository root.
const repoRoot = resolve(__dirname, '..', '..')
const read = (p: string) => readFileSync(resolve(repoRoot, p), 'utf8')
const DIR = 'skill/permissioned-sandbox'

describe('installable skill', () => {
  it('has valid frontmatter', () => {
    const doc = read(`${DIR}/SKILL.md`)
    expect(doc.startsWith('---')).toBe(true)
    expect(doc).toMatch(/^name: permissioned-sandbox$/m)
    expect(doc).toMatch(/^description: .{40,}$/m)
  })

  it('ships every reference file it cites', () => {
    for (const f of ['choosing-your-enforcement-point.md', 'recipes-sql.md',
                     'recipes-nosql-and-api.md', 'gotchas.md', 'deploy-separation.md']) {
      expect(existsSync(resolve(repoRoot, DIR, 'references', f))).toBe(true)
    }
  })

  it('leads with a store-agnostic invariant, not with Postgres', () => {
    const doc = read(`${DIR}/SKILL.md`)
    const firstThird = doc.slice(0, Math.floor(doc.length / 3))
    expect(firstThird).toMatch(/two (deploy units|credentials)/i)
    // Postgres may appear later as one implementation, but must not be the premise.
    expect(firstThird).not.toMatch(/^#+ .*postgres/im)
  })

  it('covers engines beyond Postgres', () => {
    const sql = read(`${DIR}/references/recipes-sql.md`)
    const other = read(`${DIR}/references/recipes-nosql-and-api.md`)
    for (const engine of [/mysql|mariadb/i, /sql server|mssql/i]) expect(sql).toMatch(engine)
    for (const engine of [/mongo/i, /dynamo/i]) expect(other).toMatch(engine)
  })

  it('tells the reader when the pattern does NOT apply', () => {
    const doc = read(`${DIR}/SKILL.md`) + read(`${DIR}/references/choosing-your-enforcement-point.md`)
    expect(doc).toMatch(/does not apply|cannot be|not a fit|do not use this/i)
  })

  it('rejects middleware as a substitute for data-layer enforcement', () => {
    const all = read(`${DIR}/SKILL.md`) + read(`${DIR}/references/choosing-your-enforcement-point.md`)
    expect(all).toMatch(/middleware/i)
  })

  it('states the credential-disclosure limit and that instruction files do not enforce', () => {
    const doc = read(`${DIR}/SKILL.md`)
    expect(doc).toMatch(/credential disclosure|leaked credential/i)
    expect(doc).toMatch(/not (the )?(a )?security boundary/i)
  })

  it('never makes an application role the table owner in any SQL sample', () => {
    const sql = read(`${DIR}/references/recipes-sql.md`)
    expect(sql).not.toMatch(/owner to (core_user|app_user|write_user)/i)
  })

  it('is self-contained — no path that only resolves inside this repo', () => {
    const doc = read(`${DIR}/SKILL.md`)
    expect(doc).not.toMatch(/apps\/experiment\/components/)
    expect(doc).not.toMatch(/\/Users\//)
  })
})

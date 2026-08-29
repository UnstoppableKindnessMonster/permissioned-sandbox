import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '..')
const read = (p: string) => readFileSync(resolve(root, p), 'utf8')

describe('database tooling is vendor-neutral', () => {
  it('ships a docker-compose file and no supabase directory', () => {
    expect(existsSync(resolve(root, 'docker-compose.yml'))).toBe(true)
    expect(existsSync(resolve(root, 'supabase'))).toBe(false)
  })

  it('keeps migrations as plain SQL under db/migrations', () => {
    for (const f of ['0001_projects.sql', '0002_project_secrets.sql', '0003_roles_grants_rls.sql']) {
      expect(existsSync(resolve(root, 'db/migrations', f))).toBe(true)
    }
    expect(existsSync(resolve(root, 'db/seed.sql'))).toBe(true)
  })

  it('has no Supabase reference left in scripts, compose, or SQL', () => {
    const pkg = read('package.json')
    expect(pkg).not.toMatch(/supabase/i)
    expect(read('docker-compose.yml')).not.toMatch(/supabase/i)
    for (const f of ['db/migrations/0003_roles_grants_rls.sql', 'db/seed.sql']) {
      expect(read(f)).not.toMatch(/supabase/i)
    }
  })

  it('pins Postgres to a major version rather than latest', () => {
    expect(read('docker-compose.yml')).toMatch(/image:\s*postgres:\d+/)
  })

  it('exposes the same db script contract later tasks rely on', () => {
    const scripts = JSON.parse(read('package.json')).scripts
    for (const s of ['db:start', 'db:stop', 'db:reset', 'db:apply']) {
      expect(scripts).toHaveProperty(s)
    }
  })

  it('does not use docker-entrypoint-initdb.d, which only runs on first boot', () => {
    expect(read('docker-compose.yml')).not.toMatch(/docker-entrypoint-initdb\.d/)
  })
})

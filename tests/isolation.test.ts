import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { execSync } from 'node:child_process'
import { classifyDenial } from '@repo/db'

const root = resolve(__dirname, '..')
const pkg = (p: string) => JSON.parse(readFileSync(resolve(root, p, 'package.json'), 'utf8'))

describe('Lock 1: package resolution', () => {
  it('the experiment app does not declare the privileged client', () => {
    const deps = { ...pkg('apps/experiment').dependencies }
    expect(deps).not.toHaveProperty('@repo/db-core')
    expect(deps).toHaveProperty('@repo/db-readonly')
  })

  it('the core app declares the privileged client and not the read-only one', () => {
    const deps = { ...pkg('apps/core').dependencies }
    expect(deps).toHaveProperty('@repo/db-core')
    expect(deps).not.toHaveProperty('@repo/db-readonly')
  })

  it('no file under apps/experiment imports @repo/db-core', () => {
    const hits = execSync(
      `grep -rn "@repo/db-core" apps/experiment || true`,
      { cwd: root, encoding: 'utf8' },
    ).trim()
    expect(hits).toBe('')
  })
})

describe('classifyDenial', () => {
  it('reads a grant denial from the message, not the code', () => {
    expect(classifyDenial('permission denied for table projects', null)).toBe('grant')
    expect(classifyDenial('must be owner of table projects', null)).toBe('grant')
    expect(classifyDenial('permission denied for column internal_cost', null)).toBe('grant')
  })

  it('reads an RLS denial from the message', () => {
    expect(classifyDenial('new row violates row-level security policy for table "projects"', null))
      .toBe('rls')
  })

  it('classifies a successful statement affecting zero rows as a silent RLS block', () => {
    expect(classifyDenial(null, 0)).toBe('silent')
  })

  it('classifies a successful statement affecting rows as no denial', () => {
    expect(classifyDenial(null, 1)).toBe('none')
  })

  it('falls back to unknown rather than guessing', () => {
    expect(classifyDenial('deadlock detected', null)).toBe('unknown')
  })
})

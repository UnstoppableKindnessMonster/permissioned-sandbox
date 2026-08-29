import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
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
    // The directory must exist, or this test would pass vacuously.
    expect(existsSync(resolve(root, 'apps/experiment'))).toBe(true)

    // grep exits 0 with matches, 1 with none, >1 on a real error. Only
    // exit 1 means "clean" — anything else must fail loudly rather than
    // be swallowed into an empty string.
    let stdout = ''
    let status = 0
    try {
      stdout = execSync(
        // Source files only. A Markdown file NAMING this package is not an
        // import — apps/experiment/AGENTS.md has to name it to tell agents
        // it is unavailable. package.json stays in scope so a stray
        // dependency declaration is still caught.
        'grep -rn --include=*.ts --include=*.tsx --include=*.js --include=*.jsx --include=*.json "@repo/db-core" apps/experiment',
        { cwd: root, encoding: 'utf8' },
      )
    } catch (e) {
      const err = e as { status?: number; stdout?: string; message?: string }
      status = err.status ?? -1
      stdout = err.stdout ?? ''
      if (status > 1) throw new Error(`grep failed (exit ${status}): ${err.message}`)
    }
    expect(stdout.trim()).toBe('')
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

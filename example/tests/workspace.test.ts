import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '..')
const readJson = (p: string) => JSON.parse(readFileSync(resolve(root, p), 'utf8'))

describe('workspace', () => {
  it('declares apps and packages as workspace globs', () => {
    const yaml = readFileSync(resolve(root, 'pnpm-workspace.yaml'), 'utf8')
    expect(yaml).toContain('apps/*')
    expect(yaml).toContain('packages/*')
  })

  it('pins the package manager and requires node >= 24', () => {
    const pkg = readJson('package.json')
    expect(pkg.packageManager).toMatch(/^pnpm@11\./)
    expect(pkg.engines.node).toBe('>=24')
  })

  it('has a turbo task graph with build and test', () => {
    const turbo = readJson('turbo.json')
    expect(Object.keys(turbo.tasks)).toEqual(expect.arrayContaining(['build', 'dev', 'test']))
  })

  it('exposes a strict shared tsconfig', () => {
    expect(existsSync(resolve(root, 'tsconfig.base.json'))).toBe(true)
    const ts = readJson('tsconfig.base.json')
    expect(ts.compilerOptions.strict).toBe(true)
  })
})

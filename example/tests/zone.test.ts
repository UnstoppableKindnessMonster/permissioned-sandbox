import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(__dirname, '..')

describe('multi-zone configuration', () => {
  it('the core app rewrites the experiment zone', () => {
    const config = readFileSync(resolve(root, 'apps/core/next.config.ts'), 'utf8')
    expect(config).toContain('rewrites')
    expect(config).toContain('EXPERIMENT_ZONE_URL')
    // The bare rule forwards the prefix rather than stripping it — the
    // experiment app's basePath expects to receive it.
    expect(config).toContain("{ source: '/experiment', destination: `${experimentZone}/experiment` }")
    expect(config).toContain(
      "{ source: '/experiment/:path*', destination: `${experimentZone}/experiment/:path*` }",
    )
  })

  it('the experiment app sets a basePath so its assets resolve under the prefix', () => {
    const config = readFileSync(resolve(root, 'apps/experiment/next.config.ts'), 'utf8')
    expect(config).toContain("basePath: '/experiment'")
  })

  it('does not depend on a host-specific microfrontend package', () => {
    const core = JSON.parse(readFileSync(resolve(root, 'apps/core/package.json'), 'utf8'))
    const all = { ...core.dependencies, ...core.devDependencies }
    expect(Object.keys(all).some(k => k.includes('microfrontends'))).toBe(false)
  })
})

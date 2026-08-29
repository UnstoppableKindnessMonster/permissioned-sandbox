import type { NextConfig } from 'next'

const experimentZone = process.env.EXPERIMENT_ZONE_URL ?? 'http://127.0.0.1:3001'

const config: NextConfig = {
  transpilePackages: ['@repo/ui', '@repo/db', '@repo/db-core', '@repo/types'],
  async rewrites() {
    return [
      // The experiment app sets basePath: '/experiment', so it expects to
      // receive the prefix. Forward it rather than stripping it.
      { source: '/experiment', destination: `${experimentZone}/experiment` },
      { source: '/experiment/:path*', destination: `${experimentZone}/experiment/:path*` },
    ]
  },
}

export default config

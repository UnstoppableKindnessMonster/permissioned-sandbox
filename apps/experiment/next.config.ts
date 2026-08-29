import type { NextConfig } from 'next'

const config: NextConfig = {
  basePath: '/experiment',
  transpilePackages: ['@repo/ui', '@repo/db', '@repo/db-readonly', '@repo/types'],
}

export default config

import type { NextConfig } from 'next'

const config: NextConfig = {
  transpilePackages: ['@repo/ui', '@repo/db', '@repo/db-core', '@repo/types'],
}

export default config

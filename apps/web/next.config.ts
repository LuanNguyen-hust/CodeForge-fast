import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@codeforge/shared-types'],
};

export default nextConfig;

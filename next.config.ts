import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  ...(process.env.VERCEL ? {} : { output: 'standalone' }),
  serverExternalPackages: ['pg'],
};

export default nextConfig;

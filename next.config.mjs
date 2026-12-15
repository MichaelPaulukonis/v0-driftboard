/** @type {import('next').NextConfig} */
const nextConfig = {
  images: {
    unoptimized: true,
  },
  // Enable standalone mode for Docker optimization
  output: 'standalone',
}

export default nextConfig
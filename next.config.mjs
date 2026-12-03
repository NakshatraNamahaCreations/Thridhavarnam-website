/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false,
  images: {
    formats: ['image/avif', 'image/webp'],
    // Custom loader — Bunny-hosted admin uploads are served via
    // Bunny Optimizer's URL query transforms (?width=&format=auto)
    // instead of being pulled through Next's /_next/image optimiser.
    // Cloudinary-hosted legacy URLs still get their own f_auto/q_auto
    // segment added by the loader so nothing breaks mid-migration.
    // Local /public assets fall through to the default loader.
    loader: 'custom',
    loaderFile: './lib/image-loader.ts',
    // Product images live on Bunny once uploaded from the admin panel;
    // older uploads may still point at Cloudinary until the migration
    // script finishes. Whitelist both so Next <Image> accepts either.
    remotePatterns: [
      { protocol: 'https', hostname: '*.b-cdn.net', pathname: '/**' },
      { protocol: 'https', hostname: 'res.cloudinary.com', pathname: '/**' },
    ],
    // Cache each optimised variant for a year. Cloudinary urls are
    // content-addressed and local webp assets are versioned by the build,
    // so repeat visits should hit the on-disk cache instead of re-running
    // the optimiser. Default was 60s, which forced a re-fetch per visit.
    minimumCacheTTL: 31536000,
    // Trimmed from Next's defaults — a saree card never renders at 3840px
    // and the extra variants slow the first `/_next/image?...` request
    // because the optimiser generates them lazily on demand.
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
  },
};

export default nextConfig;

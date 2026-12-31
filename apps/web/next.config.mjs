import path from 'path'
import withBundleAnalyzer from '@next/bundle-analyzer'
import withPWAInit from '@ducanh2912/next-pwa'
import remarkGfm from 'remark-gfm'
import remarkHeadingId from 'remark-heading-id'
import createMDX from '@next/mdx'
import remarkFrontmatter from 'remark-frontmatter'
import remarkMdxFrontmatter from 'remark-mdx-frontmatter'
import { readFile } from 'fs/promises'
import { fileURLToPath } from 'url'
import { execSync } from 'child_process'
import { SriManifestWebpackPlugin } from './plugins/sri-manifest-webpack-plugin.mjs'

let withRspack = null
if (process.env.USE_RSPACK === '1') {
  process.env.NEXT_RSPACK = 'true'
  // Disable rspack config validation to avoid warnings, use 'loose' to log errors.
  process.env.RSPACK_CONFIG_VALIDATE = 'loose-silent'
  delete process.env.TURBOPACK
  try {
    withRspack = (await import('next-rspack')).default
  } catch {}
}

const SERVICE_WORKERS_PATH = './src/service-workers'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pkgPath = path.join(__dirname, 'package.json')
const data = await readFile(pkgPath, 'utf-8')
const pkg = JSON.parse(data)

let commitHash = process.env.NEXT_PUBLIC_COMMIT_HASH
if (!commitHash) {
  try {
    commitHash = execSync('git rev-parse --short HEAD').toString().trim()
  } catch {
    commitHash = ''
  }
}

const withPWA = withPWAInit({
  dest: 'public',
  workboxOptions: {
    mode: 'production',
    // Static export never emits this Next route; precaching it throws bad-precaching-response.
    exclude: [/dynamic-css-manifest\.json$/, /middleware-manifest\.json$/],
  },
  reloadOnOnline: false,
  // We register the SW ourselves in `useRegisterServiceWorker` so registration
  // failures are caught and logged instead of thrown uncaught. See WA-2949.
  register: false,
  publicExcludes: [],
  buildExcludes: [/./, /dynamic-css-manifest\.json$/, /middleware-manifest\.json$/],
  customWorkerSrc: SERVICE_WORKERS_PATH,
  // Prefer InjectManifest for Web Push
  swSrc: `${SERVICE_WORKERS_PATH}/index.ts`,

  runtimeCaching: [
    {
      urlPattern: /\.(js|css|png|jpg|jpeg|gif|webp|svg|ico|ttf|woff|woff2|eot)$/,
      handler: 'CacheFirst',
      options: {
        cacheName: 'static-assets',
        expiration: {
          maxEntries: 1000,
          maxAgeSeconds: 60 * 60 * 24 * 365, // 1 year
        },
      },
    },
  ],

  cacheId: pkg.version,
})

const isProd = process.env.NODE_ENV === 'production'
const enableExperimentalOptimizations = process.env.ENABLE_EXPERIMENTAL_OPTIMIZATIONS === '1'

let appVersion = pkg.version

// Pin volatile values for visual regression builds to avoid Chromatic diffs
if (process.env.VISUAL_REGRESSION_BUILD === 'true') {
  commitHash = 'vistest'
  appVersion = 'istest' // UI prepends 'v' → displays 'vistest'
}

const isDev = process.env.NODE_ENV !== 'production'
const bubbleProxyUrl = (
  process.env.NEXT_PUBLIC_BUBBLE_PROXY_URL || 'https://proxy.testnet.bubble.sodalabs.xyz'
).replace(/\/+$/, '')

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep static export for production builds. In `next dev`, skip it so `/bubble-proxy`
  // rewrites can reach the Bubble MPC proxy (it does not send CORS headers).
  ...(isDev ? {} : { output: 'export' }),

  transpilePackages: ['@safe-global/store', '@safe-global/theme', 'soda-sdk', 'node-forge'],
  images: {
    unoptimized: true,
  },

  env: {
    NEXT_PUBLIC_COMMIT_HASH: commitHash,
    NEXT_PUBLIC_APP_VERSION: process.env.VISUAL_REGRESSION_BUILD === 'true' ? 'vistest' : pkg.version,
    NEXT_PUBLIC_APP_HOMEPAGE: pkg.homepage,
    VISUAL_REGRESSION_BUILD: process.env.VISUAL_REGRESSION_BUILD || '',
  },

  ...(isDev
    ? {
        async rewrites() {
          return [
            {
              source: '/bubble-proxy/:path*',
              destination: `${bubbleProxyUrl}/:path*`,
            },
          ]
        },
      }
    : {}),

  pageExtensions: ['js', 'jsx', 'md', 'mdx', 'ts', 'tsx'],
  reactStrictMode: false,
  // Source maps blow past the 8 GB Vercel build machine during static export of this app.
  productionBrowserSourceMaps: !process.env.VERCEL,
  eslint: {
    dirs: ['src', 'cypress'],
    // Vercel build machines choke on full-repo lint during `next build`; CI/local verify covers it.
    ignoreDuringBuilds: Boolean(process.env.VERCEL),
  },
  typescript: {
    // Same rationale — type-check via `yarn type-check` / verify, not inside the static export build.
    ignoreBuildErrors: Boolean(process.env.VERCEL),
  },
  ...(isProd || enableExperimentalOptimizations
    ? {
        experimental: {
          optimizePackageImports: ['lodash', 'date-fns', '@gnosis.pm/zodiac'],
          // Keep static-export workers serial on Vercel to avoid OOM hangs around ~50/68 pages.
          ...(process.env.VERCEL
            ? {
                cpus: 1,
                staticGenerationMaxConcurrency: 1,
                staticGenerationMinPagesPerWorker: 1,
              }
            : {}),
        },
      }
    : {}),
  webpack(config, { dev }) {
    config.module.rules.push({
      test: /\.svg$/i,
      issuer: { and: [/\.(js|ts|md)x?$/] },
      use: [
        {
          loader: '@svgr/webpack',
          options: {
            prettier: false,
            svgo: false,
            svgoConfig: {
              plugins: [
                {
                  name: 'preset-default',
                  params: {
                    overrides: { removeViewBox: false },
                  },
                },
              ],
            },
            titleProp: true,
          },
        },
      ],
    })

    config.resolve.alias = {
      ...config.resolve.alias,
      'bn.js': path.resolve('../../node_modules/bn.js/lib/bn.js'),
      'mainnet.json': path.resolve('../..node_modules/@ethereumjs/common/dist.browser/genesisStates/mainnet.json'),
    }

    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      net: false,
      tls: false,
    }

    if (dev) {
      config.optimization.splitChunks = {
        ...config.optimization.splitChunks,
        cacheGroups: {
          ...config.optimization.splitChunks.cacheGroups,
          customModule: {
            test: /[\\/]..[\\/]..[\\/]node_modules[\\/](@safe-global|ethers)[\\/]/,
            name: 'protocol-kit-ethers',
            chunks: 'all',
          },
        },
      }
      config.optimization.minimize = false
    }

    // Add SRI manifest plugin (production only, skip for Cypress tests)
    if (!dev && process.env.NODE_ENV !== 'cypress') {
      config.plugins.push(new SriManifestWebpackPlugin())
    }

    return config
  },
}

const isRspack = process.env.USE_RSPACK === '1'
const enablePWA = process.env.ENABLE_PWA === '1'

const withMDX = isRspack
  ? createMDX({ extension: /\.(md|mdx)?$/, jsx: true, options: {} })
  : createMDX({
      extension: /\.(md|mdx)?$/,
      jsx: true,
      options: {
        remarkPlugins: [remarkFrontmatter, [remarkMdxFrontmatter, { name: 'metadata' }], remarkHeadingId, remarkGfm],
        rehypePlugins: [],
      },
    })

const shouldEnablePWA = (isProd || enablePWA) && !process.env.VERCEL
// Stale public/sw.js from a prior PWA build is still copied into `out/` when PWA is off.
if (!shouldEnablePWA) {
  const { unlinkSync, readdirSync, existsSync } = await import('fs')
  const publicDir = path.join(__dirname, 'public')
  if (existsSync(publicDir)) {
    for (const name of readdirSync(publicDir)) {
      if (/^(sw\.js|work.*\.js|fallback-.*\.js)$/.test(name) || (/^work/i.test(name) && name.endsWith('.map'))) {
        try {
          unlinkSync(path.join(publicDir, name))
        } catch {}
      }
    }
  }
}
let config = shouldEnablePWA ? withPWA(withMDX(nextConfig)) : withMDX(nextConfig)
if (withRspack) config = withRspack(config)
export default withBundleAnalyzer({ enabled: process.env.ANALYZE === 'true' })(config)

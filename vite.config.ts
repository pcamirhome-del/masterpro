import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => {
  const isProd = mode === 'production';
  const buildTime = String(Date.now());

  return {
    define: {
      __BUILD_TIME__: JSON.stringify(buildTime),
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        injectRegister: 'auto',
        includeAssets: ['icon.svg', 'apple-touch-icon.png', 'pwa-192x192.png', 'pwa-512x512.png', 'pwa-maskable-512x512.png'],
        manifest: {
          id: '/',
          name: 'QasCut Studio — مونتاج الفيديو المحلي',
          short_name: 'QasCut',
          description: 'مونتاج فيديو محلي بالكامل أوفلاين: تقطيع الصمت التلقائي، تفريغ الكلام بالعربية بالذكاء الاصطناعي، وتصدير حتى 4K.',
          theme_color: '#060d1f',
          background_color: '#060d1f',
          display: 'standalone',
          orientation: 'portrait-primary',
          dir: 'rtl',
          lang: 'ar',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          skipWaiting: true,
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//, /\/version\.json$/],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          // Keep upfront precache ultra-lean (<400KB): lazy-cache heavy .wasm files via runtimeCaching below
          globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff2}'],
          ...(isProd
            ? {
                runtimeCaching: [
                  {
                    urlPattern: /\.wasm(\?.*)?$/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'lazy-wasm-engines-cache',
                      expiration: {
                        maxEntries: 12,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [200],
                      },
                    },
                  },
                  {
                    urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'google-fonts-stylesheets',
                      expiration: {
                        maxEntries: 10,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [200],
                      },
                    },
                  },
                  {
                    urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'google-fonts-webfonts',
                      expiration: {
                        maxEntries: 20,
                        maxAgeSeconds: 60 * 60 * 24 * 365,
                      },
                      cacheableResponse: {
                        statuses: [200],
                      },
                    },
                  },
                  {
                    urlPattern: /^https:\/\/(cdn\.jsdelivr\.net|unpkg\.com|huggingface\.co|cdn-lfs\.huggingface\.co|cdn-lfs-us-1\.huggingface\.co)\/.*/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'offline-media-models-cache',
                      expiration: {
                        maxEntries: 60,
                        maxAgeSeconds: 60 * 60 * 24 * 180,
                      },
                      cacheableResponse: {
                        statuses: [200],
                      },
                    },
                  },
                  {
                    urlPattern: /^https?:\/\/.*\.(?:png|jpe?g|webp|gif|svg|avif)(\?.*)?$/i,
                    handler: 'CacheFirst',
                    options: {
                      cacheName: 'external-images-cache',
                      expiration: {
                        maxEntries: 60,
                        maxAgeSeconds: 60 * 60 * 24 * 90,
                      },
                      cacheableResponse: {
                        statuses: [200],
                      },
                    },
                  },
                ],
              }
            : {}),
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      {
        name: 'emit-version-json',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          if (fs.existsSync(distDir)) {
            fs.writeFileSync(
              path.resolve(distDir, 'version.json'),
              JSON.stringify({ version: buildTime }, null, 2) + '\n',
              'utf-8'
            );
          }
        },
      },
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    optimizeDeps: {
      exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util'],
    },
    worker: {
      format: 'es',
    },
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
      },
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
    preview: {
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'credentialless',
      },
    },
  };
});

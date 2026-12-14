import { defineConfig } from 'vite';
import { imagetools } from 'vite-imagetools';
import { VitePWA } from 'vite-plugin-pwa';
import { mockMode } from './src/auth/config';
import { mockAuthPlugin } from './server/auth/mock';
import { tripContent } from './src/content/md-plugin';

export default defineConfig(({ command, isPreview, mode }) => {
  const authMock = mode === mockMode;
  if (authMock && (command !== 'serve' || isPreview)) throw new Error('模拟身份验证只能在本机开发服务中运行');
  const base = command === 'build' || isPreview ? '/trip-guide/' : '/';
  return {
    base,
    server: authMock ? { host: '127.0.0.1', port: 5174, strictPort: true } : undefined,
    plugins: [
      authMock && mockAuthPlugin(),
      tripContent(),
      imagetools(),
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src/offline',
        filename: 'sw.ts',
        registerType: 'prompt',
        injectRegister: false,
        includeManifestIcons: false,
        injectManifest: {
          globPatterns: ['**/*.{js,css,woff2}', '{index.html,manifest.webmanifest}', 'icons/*.png'],
          maximumFileSizeToCacheInBytes: 20 * 1024 * 1024,
        },
        manifest: {
          id: base,
          name: '旅行指南',
          short_name: '旅行指南',
          description: '阅读并离线保存旅行攻略',
          lang: 'zh-CN',
          scope: base,
          start_url: base,
          display: 'standalone',
          background_color: '#FBF8F3',
          theme_color: '#FBF8F3',
          icons: [
            { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
      }),
    ],
    build: { assetsInlineLimit: 0 },
  };
});

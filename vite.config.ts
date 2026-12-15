import { dirname, resolve } from 'node:path';
import { defineConfig } from 'vite';
import { imagetools } from 'vite-imagetools';
import { VitePWA } from 'vite-plugin-pwa';
import { mockMode } from './src/auth/config';
import { mockAuthPlugin } from './server/auth/mock';
import { tripContent } from './src/content/md-plugin';
import { offlineBuild } from './scripts/support/offline-build';

export default defineConfig(({ command, isPreview, mode }) => {
  const authMock = mode === mockMode;
  const webTest = mode === 'web-test' || mode === 'web-test-auth' || mode === 'web-test-candidate';
  if (webTest && command !== 'build') throw new Error('测试前端只允许通过独立构建生成');
  if (command === 'build' && mode === 'test') throw new Error('请使用 npm run build:web-test');
  const title = webTest ? '旅行指南测试版' : '旅行指南';
  if (authMock && (command !== 'serve' || isPreview)) throw new Error('模拟身份验证只能在本机开发服务中运行');
  const base = command === 'build' || isPreview ? '/trip-guide/' : '/';
  const offline = offlineBuild(!webTest);
  return {
    base,
    server: authMock ? { host: '127.0.0.1', port: 5174, strictPort: true } : undefined,
    plugins: [
      authMock && mockAuthPlugin(),
      webTest && {
        name: 'test-installation-title',
        configResolved(config) {
          const stage = dirname(config.publicDir);
          if (!config.isProduction || config.base !== '/trip-guide/' ||
              dirname(stage) !== resolve(config.root, '.local-build') ||
              resolve(config.build.outDir) !== resolve(stage, 'assets-root/trip-guide')) {
            throw new Error('测试版必须使用独立打包流程 npm run build:web-test');
          }
          if (mode === 'web-test-candidate' && !config.define?.__TRIP_GUIDE_CANDIDATE_ORIGIN__) {
            throw new Error('候选站必须在打包时指定 HTTPS 来源');
          }
        },
        transformIndexHtml: html => html.replace('content="旅行指南"', 'content="' + title + '"')
          .replace('<title>我的旅行</title>', '<title>' + title + '</title>'),
      },
      tripContent(),
      imagetools(),
      offline.buildPlugin,
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src/offline',
        filename: 'sw.ts',
        registerType: 'prompt',
        injectRegister: false,
        includeManifestIcons: false,
        integration: { beforeBuildServiceWorker(options) { options.injectManifest.additionalManifestEntries = []; } },
        injectManifest: {
          globPatterns: ['index.html'],
          manifestTransforms: [offline.coreOnly],
          buildPlugins: { vite: [offline.workerPlugin] },
        },
        manifest: {
          id: base,
          name: title,
          short_name: title,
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
    build: { manifest: offline.viteManifest, assetsInlineLimit: 0, outDir: webTest ? '.local-build/' + mode + '/trip-guide' : 'dist' },
  };
});

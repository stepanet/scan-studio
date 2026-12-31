import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

function walkFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

// Генерирует precache-манифест для Service Worker: после сборки в dist/sw.js
// подставляется точный список файлов (включая хешированные бандлы и воркер).
function swPrecacheManifest() {
  let outDir = '';
  return {
    name: 'sw-precache-manifest',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = path.join(outDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;
      const urls = walkFiles(outDir)
        .map((file) => path.relative(outDir, file).split(path.sep).join('/'))
        .filter((rel) => rel !== 'sw.js' && !rel.endsWith('.map'))
        .sort();
      const marker = '/*__PRECACHE_URLS__*/[]';
      let sw = fs.readFileSync(swPath, 'utf8');
      if (!sw.includes(marker)) {
        throw new Error('sw.js: не найден маркер для precache-манифеста');
      }
      sw = sw.replace(marker, JSON.stringify(urls));
      fs.writeFileSync(swPath, sw);
    },
  };
}

// base: './' — чтобы собранный dist/ можно было положить на любой статический хостинг
// (в т.ч. в подпапку) без настройки путей.
export default defineConfig({
  base: './',
  plugins: [swPrecacheManifest()],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        help: fileURLToPath(new URL('./help.html', import.meta.url)),
      },
    },
  },
  server: {
    port: 5173,
    host: '127.0.0.1',
  },
});

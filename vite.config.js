import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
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
// подставляется точный список файлов (включая хешированные бандлы и воркер)
// и версия кэша по хешу содержимого сборки. При изменении любого файла
// версия меняется, и старый кэш удаляется при активации нового SW.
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
      const files = walkFiles(outDir)
        .map((file) => ({
          file,
          rel: path.relative(outDir, file).split(path.sep).join('/'),
        }))
        .filter(({ rel }) => rel !== 'sw.js' && !rel.endsWith('.map'))
        .sort((a, b) => a.rel.localeCompare(b.rel));
      const urls = files.map(({ rel }) => rel);
      const hash = crypto.createHash('sha256');
      for (const { file, rel } of files) {
        hash.update(rel);
        hash.update('\0');
        hash.update(fs.readFileSync(file));
        hash.update('\0');
      }
      const version = `scan-studio-${hash.digest('hex').slice(0, 12)}`;
      let sw = fs.readFileSync(swPath, 'utf8');
      const marker = '/*__PRECACHE_URLS__*/[]';
      const cacheMarker = "/*__CACHE_VERSION__*/'scan-studio-v3'";
      if (!sw.includes(marker)) {
        throw new Error('sw.js: не найден маркер для precache-манифеста');
      }
      if (!sw.includes(cacheMarker)) {
        throw new Error('sw.js: не найден маркер версии кэша');
      }
      sw = sw.replace(marker, JSON.stringify(urls));
      sw = sw.replace(cacheMarker, JSON.stringify(version));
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

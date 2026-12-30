import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// base: './' — чтобы собранный dist/ можно было положить на любой статический хостинг
// (в т.ч. в подпапку) без настройки путей.
export default defineConfig({
  base: './',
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

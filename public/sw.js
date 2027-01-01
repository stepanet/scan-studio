// Service Worker Scan Studio: при установке кэширует оболочку и все
// хешированные ассеты из манифеста, сгенерированного при сборке
// (vite.config.js), чтобы приложение открывалось офлайн.
// Версия кэша подставляется сборкой по содержимому dist/ — после обновления
// приложения старый кэш автоматически удаляется при активации нового SW.
const CACHE_NAME = /*__CACHE_VERSION__*/'scan-studio-v3';
// Подставляется Vite-плагином при сборке списком файлов из dist/.
const PRECACHE_URLS = /*__PRECACHE_URLS__*/[];

function scopeUrl(path) {
  return new URL(path, self.registration.scope).href;
}

async function cacheUrl(cache, url) {
  try {
    const res = await fetch(url, { cache: 'reload' });
    if (res && res.ok) await cache.put(url, res.clone());
    return res;
  } catch {
    return null;
  }
}

self.addEventListener('install', (event) => {
  // Не вызываем skipWaiting() автоматически: новая версия ждёт, пока
  // пользователь нажмёт «Обновить» в баннере, чтобы не подменить ассеты
  // у уже открытой вкладки.
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const urls = new Set(PRECACHE_URLS.map((p) => scopeUrl(p)));
      urls.add(scopeUrl(''));
      await Promise.all([...urls].map((u) => cacheUrl(cache, u)));
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Запросы с Range (например, большие файлы) не кэшируем.
  if (req.headers.has('range')) return;

  // Навигация: сначала сеть, при офлайне — сохранённая страница.
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        try {
          const fresh = await fetch(req);
          if (fresh && fresh.ok) cache.put(req, fresh.clone());
          return fresh;
        } catch {
          const cached =
            (await cache.match(req)) ||
            (await cache.match(scopeUrl('index.html'))) ||
            (await cache.match(scopeUrl('')));
          return cached || new Response('Scan Studio недоступен офлайн', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        }
      })(),
    );
    return;
  }

  // Статика: cache-first с дозаписью в кэш.
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req);
      if (cached) return cached;
      try {
        const fresh = await fetch(req);
        if (fresh && fresh.ok) cache.put(req, fresh.clone());
        return fresh;
      } catch {
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })(),
  );
});

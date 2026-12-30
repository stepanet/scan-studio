// Service Worker Scan Studio: кэширует оболочку приложения и все загруженные
// ассеты (включая хешированные бандлы Vite), чтобы приложение открывалось офлайн.
const CACHE_NAME = 'scan-studio-v2';
const CORE_FILES = ['', 'index.html', 'help.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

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

async function precacheHtml(cache, path) {
  const htmlUrl = scopeUrl(path);
  const res = await cacheUrl(cache, htmlUrl);
  if (!res || !res.ok) return;
  let html = '';
  try {
    html = await res.clone().text();
  } catch {
    return;
  }
  const urls = new Set();
  for (const m of html.matchAll(/(?:src|href)="(\.\/[^"#]+)"/g)) {
    try {
      urls.add(new URL(m[1], htmlUrl).href);
    } catch {
      // некорректный URL — пропускаем
    }
  }
  await Promise.all([...urls].map((u) => cacheUrl(cache, u)));
}

// Воркер обработки геометрии подключается из основного JS-бандла, поэтому
// его хешированное имя ищем в тексте бандла и тоже кладём в офлайн-кэш.
async function precacheWorkers(cache) {
  try {
    const indexUrl = scopeUrl('index.html');
    const res = (await cache.match(indexUrl)) || (await fetch(indexUrl));
    if (!res || !res.ok) return;
    const html = await res.clone().text();
    const scriptUrls = [];
    for (const m of html.matchAll(/src="(\.\/[^"]+\.js)"/g)) {
      try {
        scriptUrls.push(new URL(m[1], indexUrl).href);
      } catch {
        // некорректный URL — пропускаем
      }
    }
    for (const scriptUrl of scriptUrls) {
      const cached = await cache.match(scriptUrl);
      const scriptRes = cached || (await fetch(scriptUrl));
      if (!scriptRes || !scriptRes.ok) continue;
      const text = await scriptRes.clone().text();
      for (const m of text.matchAll(/geometry\.worker-[A-Za-z0-9_-]+\.js/g)) {
        try {
          await cacheUrl(cache, new URL(m[0], scriptUrl).href);
        } catch {
          // пропускаем
        }
      }
    }
  } catch {
    // офлайн-кэш воркера не критичен для установки
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.all([
        precacheHtml(cache, 'index.html'),
        precacheHtml(cache, 'help.html'),
        ...CORE_FILES.filter((p) => p !== 'index.html' && p !== 'help.html').map((p) =>
          cacheUrl(cache, scopeUrl(p)),
        ),
      ]);
      await precacheWorkers(cache);
      await self.skipWaiting();
    })(),
  );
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

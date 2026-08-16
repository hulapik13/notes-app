// Service worker: оболочка приложения работает без сети.
//
// Кэшируется только сам код. Заметки в кэш не попадают — они лежат в IndexedDB,
// а запросы к api.github.com проходят мимо кэша всегда, иначе синхронизация
// начала бы видеть устаревшие sha и ломаться.

const CACHE = 'cryptonotes-v2';
const SHELL = [
  './',
  './index.html',
  './app.css',
  './manifest.webmanifest',
  './icon.svg',
  './js/app.js',
  './js/crypto.js',
  './js/store.js',
  './js/sync.js',
  './js/markdown.js',
  './js/zip.js',
  './js/qr.js',
  './js/providers/base.js',
  './js/providers/github.js',
  './js/providers/yandex.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // Переходы (включая приём «Поделиться» с параметрами) всегда отдают оболочку.
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request).catch(() => caches.match('./index.html', { ignoreSearch: true }))
    );
    return;
  }

  e.respondWith(
    caches.match(e.request).then((hit) => {
      if (hit) {
        // Обновляем кэш в фоне, чтобы новая версия приезжала со следующим запуском.
        fetch(e.request)
          .then((res) => res.ok && caches.open(CACHE).then((c) => c.put(e.request, res.clone())))
          .catch(() => {});
        return hit;
      }
      return fetch(e.request);
    })
  );
});

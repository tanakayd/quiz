// オフラインで動かすための仕組み。
// questions.csv 以外のファイルを書き換えたときは、VERSION の数字を1つ増やすこと。
const VERSION = 1;
const PREFIX = 'shonin-quiz-';
const CACHE = PREFIX + VERSION;
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest',
  'questions.csv', 'icon-180.png', 'icon-192.png', 'icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // 同じ github.io にある他のアプリのキャッシュは消さない
    for (const key of await caches.keys()) {
      if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.registration.scope)) return;
  if (new URL(req.url).pathname.endsWith('/questions.csv')) {
    event.respondWith(latestCsv(event));
  } else {
    event.respondWith(cacheFirst(req));
  }
});

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = req.mode === 'navigate'
    ? await cache.match('index.html')
    : await cache.match(req, { ignoreSearch: true });
  return hit || fetch(req);
}

// 問題は新しいものを優先し、圏外や電波が弱いとき(3秒)は保存済みを使う
async function latestCsv(event) {
  const cache = await caches.open(CACHE);
  const network = fetch('questions.csv', { cache: 'no-cache' }).then(async (res) => {
    if (!res.ok) throw new Error('HTTP ' + res.status);
    await cache.put('questions.csv', res.clone());
    return res;
  });
  event.waitUntil(network.catch(() => {}));
  const saved = await cache.match('questions.csv');
  if (!saved) return network;
  const timeout = new Promise((resolve) => setTimeout(() => resolve(saved), 3000));
  return Promise.race([network.catch(() => saved), timeout]);
}

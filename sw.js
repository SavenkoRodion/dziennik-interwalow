'use strict';

// tools/stamp_release.mjs owns these two lines.
const RELEASE = 'fe6544a14e6fa138';
const OFFLINE_INTEGRITY = {"index.html": "sha256-FQTvtCzzhKbPQbJ+tlO8B9a2XGP6oTjpjm/R76cxfEk=", "manifest.webmanifest": "sha256-/Y6AZjzj8V9APXYtA7Hy65l49W5QWjggxF0DojYhYog=", "styles.css": "sha256-X6ZFvdMiCOmTILa9nCPArOlEdk+bXCIKlkbNmFwfRPU=", "icons/icon-192.png": "sha256-1bF/NceCm17VrSqD4K1krKsPrQvxsP2zlc4iphOcmKc=", "icons/icon-512.png": "sha256-uFcbbVpMplhx5XznwBIEidVtR+2+l13npjlTpuvl1J8=", "icons/maskable-512.png": "sha256-0SID54QHlZ3js4BrIjsAKjTqD8OCdXCz9LhLkyWJbqM=", "js/analysis-export.js": "sha256-6kKnpuP+/CRPDZfJYqs9KL1OmQmzxNMQmdhGqSDszNk=", "js/analysis-ui.js": "sha256-9Wcp2YlLBegFThKkFVQMmITuePFPbO5UAQCDzUgu4ZA=", "js/app.js": "sha256-ZRYsoRig96fV2Zqbl0SAT8XQ5AeIoNI65X4I/iNL+zM=", "js/cluster-ai.js": "sha256-cBQYGnnSf8K3Bg/Wf/nAdI9hTz70k2YM3+pL7OkP7ks=", "js/collections.js": "sha256-ZS5JNGpEGNTFcZ1m30qFA5MaMtVQ0xcXBZDSoelP0Go=", "js/day-axis.js": "sha256-PuVbav2E1PBsug7HlENCpRmsC/ak3lfJJ5RzxjU0a0I=", "js/device.js": "sha256-hVTowFiHce6dIZecJr1zHVQZvQsR1qdgg6ME4KuegJE=", "js/exchange.js": "sha256-tmTQTTftlZL9Uwno7Ew1Eu5gWII1GffCNn+46cLx18E=", "js/metrics.js": "sha256-ml38uB7cwK9BLF9+qJ2CPuCrx7ZrzSoobZwuJQLCk0o=", "js/migration.js": "sha256-0Psiv/rBZXqryg808fAxcW9mdRXa1UpdEYvZm+qOjW8=", "js/presentation.js": "sha256-4mQ/vTnlBPI61wgOlx4hyzVHC/I2Ow0Qy8nRrjvcaXs=", "js/recovery.js": "sha256-hDIpsNFGKR/Kf6J9tSysWgv4pzPa1jhbO9Fw1kKytMo=", "js/storage.js": "sha256-CHOtKsV1yrYy46mXivN20XQLoAYhD40MP9h1OYdB6FM=", "js/time.js": "sha256-GnDSbkR0HrrX3uWHurEYcYaBuxWWjwihM9FKeWQBn5U=", "js/transfer-ui.js": "sha256-XvtJV7MW2P8TmT7ZDTgqs16epi/cCV+p4yE1G76Rekk=", "js/update.js": "sha256-9TENwBsOWaagtgjAmYWleuHCyD+Njad1cBGU2s0BG0E="};

const scope = new URL(self.registration.scope);
const cachePrefix = 'dziennik-interwalow:' + scope.pathname + ':';
const cacheName = cachePrefix + RELEASE;
const index = new URL('index.html', scope);
const assets = new Map(Object.entries(OFFLINE_INTEGRITY).map(([path, integrity]) =>
  [new URL(path, scope).href, integrity]
));

function releaseRequest(url) {
  return new Request(url, {cache: 'reload', redirect: 'error', integrity: assets.get(url)});
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    if (!assets.has(index.href)) throw new Error('Offline files have not been stamped.');
    const requests = Array.from(assets.keys(), releaseRequest);
    const cache = await caches.open(cacheName);
    await cache.addAll(requests);
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(cachePrefix) && name !== cacheName)
      .map(name => caches.delete(name)));
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});

self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const isAppPage = request.mode === 'navigate' && url.origin === scope.origin &&
    (url.pathname === scope.pathname || url.pathname === index.pathname);
  if (!isAppPage && !assets.has(url.href)) return;

  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const assetUrl = isAppPage ? index.href : url.href;
    return await cache.match(assetUrl) || fetch(releaseRequest(assetUrl));
  })());
});

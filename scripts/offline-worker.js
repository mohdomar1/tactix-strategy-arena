// Let existing tabs close before a new worker activates.
const cacheName = __CACHE__,
  shell = __FILES__;
self.addEventListener("install", (event) =>
  event.waitUntil(caches.open(cacheName).then((cache) => cache.addAll(shell))),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith("tactix-shell-") && key !== cacheName)
          await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    url.origin !== location.origin ||
    url.search
  )
    return;
  const path = url.pathname === "/" ? "/index.html" : url.pathname;
  if (!shell.includes(path)) return;
  event.respondWith(
    caches
      .open(cacheName)
      .then(async (cache) => (await cache.match(path)) ?? fetch(event.request)),
  );
});

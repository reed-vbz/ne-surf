/*
 * Nor’easter’s service worker (registered by components/app/AppShell.tsx). Small on purpose: the app and its data always come from
 * the network. The forecast, the radar and the tiles change by the minute, and a deploy has to reach every phone at once
 * (AppShell moves open copies onto it), so nothing here keeps a copy of a page or of any data. It does two things:
 *  - an offline screen (offline.html) when a page can't load, in place of the browser's error page; in the installed app that
 *    page would be all the viewer sees;
 *  - a fetch handler, which Chromium's install dialog asks for.
 * A change to this file reaches everyone on their next visit (served no-cache, next.config.ts; it takes over at once). To take
 * the worker away for good, ship a version whose "activate" calls self.registration.unregister().
 */
const OFFLINE_CACHE = "nesurf-offline-1";
const OFFLINE_URL = "/offline.html?v=breakline";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(OFFLINE_CACHE);
    await cache.add(new Request(OFFLINE_URL, { cache: "reload" }));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("nesurf-offline-") && key !== OFFLINE_CACHE) await caches.delete(key);
    // the page's request starts while the worker wakes up, not after it: the worker adds no wait to a load
    if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;   // scripts, data, tiles, images: straight to the network, as with no worker
  event.respondWith((async () => {
    try {
      return (await event.preloadResponse) || (await fetch(event.request));
    } catch {
      return (await caches.match(OFFLINE_URL)) || Response.error();
    }
  })());
});

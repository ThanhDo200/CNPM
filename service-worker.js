const CACHE_NAME = "hubly-static-v11";
const APP_SHELL = [
  "/",
  "/index.html",
  "/app.js",
  "/manifest.json",
  "/icon.svg",
  "/shared/data/demo-state.js",
  "/shared/data/campus-road-graph.json",
  "/shared/services/state.service.js",
  "/shared/services/api.client.js",
  "/shared/services/auth.service.js",
  "/shared/services/location.service.js",
  "/shared/services/road-map-ui.service.js",
  "/shared/services/business.client.js",
  "/shared/ui/icons.js",
  "/shared/ui/format.js",
  "/shared/ui/hub-card.js",
  "/shared/ui/road-map.js",
  "/shared/vendor/leaflet/leaflet.js",
  "/shared/vendor/leaflet/leaflet.css",
  "/shared/vendor/leaflet/marker-icon.png",
  "/shared/vendor/leaflet/marker-icon-2x.png",
  "/shared/vendor/leaflet/marker-shadow.png",
  "/shared/styles/base.css",
  "/shared/styles/responsive.css",
  "/mobile-app/src/screens/home.screen.js",
  "/mobile-app/src/screens/auth.screen.js",
  "/mobile-app/src/screens/hubs.screen.js",
  "/mobile-app/src/screens/trip.screen.js",
  "/mobile-app/src/screens/wallet.screen.js",
  "/mobile-app/src/services/student.service.js",
  "/mobile-app/src/styles/mobile.css",
  "/admin-web/src/pages/overview.page.js",
  "/admin-web/src/pages/dispatch.page.js",
  "/admin-web/src/pages/incidents.page.js",
  "/admin-web/src/pages/sandbox.page.js",
  "/admin-web/src/context/sandbox.context.js",
  "/admin-web/src/services/operator.service.js",
  "/admin-web/src/styles/admin.css",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
    ),
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || new URL(event.request.url).origin !== self.location.origin) return;
  if (new URL(event.request.url).pathname.startsWith("/api/")) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request)),
  );
});

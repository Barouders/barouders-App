/* Barouders & Co – service worker
   - précache de l'interface (HTML, scripts, icônes) et des bibliothèques CDN
   - tuiles de carte : lues depuis le cache des zones téléchargées (jamais écrites ici)
   - page de secours hors-ligne
   Changer VERSION à chaque déploiement pour forcer la mise à jour.                       */
const VERSION = "ba-v1.6.38";
const SHELL_CACHE = "ba-shell-" + VERSION;
const TILE_CACHE = "ba-tiles-v1";           // rempli par offline.js (zones téléchargées)
try { importScripts("config.js"); } catch (e) {}
const CFG = self.BA_CFG || {};

const SHELL = [
  "./", "index.html", "offline.html", "offline.js", "config.js", "ocr.js", "manifest.json", "logo.svg",
  "icons/icon-192.png?v=2", "icons/icon-512.png?v=2", "icons/icon-maskable-512.png?v=2"
];
/* Bibliothèques chargées depuis des CDN : mises en cache pour fonctionner sans réseau
   (réponses opaques acceptées). À auto-héberger en production (voir README). */
const CDN = [
  "https://cdn.tailwindcss.com/3.4.17",
  "https://cdnjs.cloudflare.com/ajax/libs/react/18.3.1/umd/react.production.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.3.1/umd/react-dom.production.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/babel-standalone/7.23.5/babel.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js"
];
const PNG_1PX = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), c => c.charCodeAt(0));

function tileHosts() {
  const h = ["tile.openstreetmap.org", "tiles.stadiamaps.com", "api.maptiler.com", "basemaps.cartocdn.com"];
  try { h.push(new URL(CFG.tileUrl.replace(/\{[a-z]\}/g, "a")).hostname); } catch (e) {}
  return h;
}
const isTile = (url) => tileHosts().some((h) => url.hostname === h || url.hostname.endsWith("." + h)) && /\.(png|jpg|jpeg|webp|pbf|pmtiles)(\?|$)|\/\d+\/\d+\/\d+/.test(url.pathname + url.search);

/* CORS d'abord (réponse transparente pour le quota), sinon "no-cors" (réponse opaque acceptée) */
function getLib(u) { return fetch(u, { mode: "cors", credentials: "omit" }).then((r) => { if (!r.ok) throw 0; return r; }).catch(() => fetch(u, { mode: "no-cors" })); }

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(SHELL.map((u) => cache.add(new Request(u, { cache: "reload" })).catch(() => {})));
    await Promise.all(CDN.map((u) => getLib(u).then((r) => cache.put(u, r)).catch(() => {})));
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith("ba-shell-") && k !== SHELL_CACHE).map((k) => caches.delete(k)));
    if (self.registration.navigationPreload) { try { await self.registration.navigationPreload.enable(); } catch (e) {} }
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (/\.(mp4|webm)$/.test(url.pathname)) return;   // vidéo : laisser le navigateur gérer (lecture par morceaux)

  /* 0. API d'échange (signalements, demandes d'aide, réponses, push) : réseau seulement, JAMAIS de cache.
        Les réponses privées (jeton de l'auteur) ne doivent pas être conservées sur l'appareil par le service worker. */
  if (req.headers.has("x-token") || req.headers.has("x-device") || req.headers.has("authorization") ||
      /^\/(help|reports|travellers|push|admin|health)(\/|$)/.test(url.pathname) ||
      (self.BA_CFG && self.BA_CFG.reportsApi && req.url.indexOf(self.BA_CFG.reportsApi) === 0)) return;

  /* 1. Tuiles de carte : cache des zones téléchargées, sinon réseau, sinon tuile vide */
  if (isTile(url)) {
    event.respondWith((async () => {
      const cache = await caches.open(TILE_CACHE);
      const hit = await cache.match(req.url);
      if (hit) return hit;
      try { return await fetch(req); }
      catch (e) { return new Response(PNG_1PX, { headers: { "Content-Type": "image/png", "X-BA-Offline": "1" } }); }
    })());
    return;
  }

  /* 2. Navigation : réseau (3 s max) puis cache, puis page hors-ligne */
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      try {
        const pre = await event.preloadResponse;
        const net = pre || await Promise.race([fetch(req), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 3000))]);
        if (net && net.ok && (url.pathname.endsWith("/") || url.pathname.endsWith("/index.html"))) cache.put("index.html", net.clone()).catch(() => {});
        return net;
      } catch (e) {
        return (await cache.match("index.html")) || (await cache.match("./")) || (await cache.match("offline.html")) ||
          new Response("Hors ligne", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
    })());
    return;
  }

  /* 3. Bibliothèques CDN : cache d'abord */
  if (CDN.indexOf(req.url) >= 0) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const hit = await cache.match(req.url);
      if (hit) return hit;
      const r = await getLib(req.url);
      cache.put(req.url, r.clone()).catch(() => {});
      return r;
    })());
    return;
  }

  /* 4. Fichiers du site : cache d'abord, mise à jour en arrière-plan */
  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      const net = fetch(req).then((r) => { if (r && r.ok) cache.put(req, r.clone()).catch(() => {}); return r; }).catch(() => null);
      if (hit) { event.waitUntil(net); return hit; }
      return (await net) || Response.error();
    })());
  }
  /* Le reste (API météo, Overpass…) passe par le réseau : offline.js gère le repli IndexedDB. */
});

/* ---- Notifications push (v1.4.0) : signalements sur les road-books suivis, demandes d'aide dans la région déclarée ---- */
self.addEventListener("push", (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (_) { d = { t: "Barouders & Co", b: event.data ? event.data.text() : "" }; }
  event.waitUntil(self.registration.showNotification(String(d.t || "Barouders & Co"), {
    body: String(d.b || ""), tag: d.tag ? String(d.tag) : undefined, icon: "icons/icon-192.png?v=2", badge: "icons/icon-192.png?v=2",
    data: { k: d.k === "xh" ? "xh" : d.k === "rb" ? "rb" : "" },
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const k = (event.notification.data && event.notification.data.k) || "";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { if ("focus" in c) { c.postMessage({ baPush: k }); return c.focus(); } }
    return self.clients.openWindow("./" + (k ? "?push=" + k : ""));
  }));
});

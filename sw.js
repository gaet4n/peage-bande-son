// Hors ligne : l'appli et ses polices sont gardées sur le téléphone. Les fichiers audio sont dans IndexedDB ; YouTube passe par Internet (jamais mis en cache ici).
const VERSION = "peage-bs-v2";
const COQUILLE = ["./", "index.html", "style.css", "app.js", "cues.json", "manifest.webmanifest", "icon-192.png", "icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(COQUILLE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.protocol === "blob:") return;
  const police = url.hostname.endsWith("fonts.googleapis.com") || url.hostname.endsWith("fonts.gstatic.com");
  if (url.origin !== location.origin && !police) return;
  // réseau d'abord (pour les mises à jour), cache si hors ligne
  e.respondWith(
    fetch(req, police ? undefined : { cache: "no-cache" }).then((r) => {
      if (r && (r.ok || r.type === "opaque")) {
        const copie = r.clone();
        caches.open(VERSION).then((c) => c.put(req, copie));
      }
      return r;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((m) => m || caches.match("index.html")))
  );
});

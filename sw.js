/* Audiolivros — service worker.
   Shell precacheado item a item (um arquivo falhando não derruba o
   precache inteiro nem o offline); amostras de voz (novas ~2,5 MB
   e Piper ~292 KB) NÃO entram no precache: carregam sob demanda
   no clique/tela de Vozes e ficam em cache runtime versionado.
   Motor das vozes (jsDelivr pinado) e fontes ganham cache runtime
   para a
   voz baixada funcionar em modo avião de verdade. */
const CACHE = "audiolivros-shell-v24";
const MOTOR_CACHE = "audiolivros-motor-v2";
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icon.svg",
  "./icon-192.png", "./icon-512.png",
  "./css/styles.css?v=22", "./js/config-conta.js?v=12", "./js/data.js?v=22",
  "./js/secoes.js?v=1", "./js/importer.js?v=14",
  "./js/tts-piper.js?v=22", "./js/tts-kokoro.js?v=13", "./js/player.js?v=31",
  "./js/conta.js?v=14", "./js/drive.js?v=14", "./js/catalogo-vozes.js?v=18",
  "./js/pwa.js?v=3", "./js/app.js?v=34",
  "./js/tts-worker.js?v=20", "./js/tts-kokoro-worker.js?v=10"];
const MOTOR_PERMITIDO = [
  /^https:\/\/cdn\.jsdelivr\.net\/npm\/onnxruntime-web@1\.22\.0\/dist\//,
  /^https:\/\/cdn\.jsdelivr\.net\/npm\/@diffusionstudio\/piper-wasm@1\.0\.0\/build\//,
  /^https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2\.86\.0\/dist\//,
  /^https:\/\/fonts\.googleapis\.com\//,
  /^https:\/\/fonts\.gstatic\.com\//
];
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) =>
      Promise.all(SHELL.map((url) => c.add(url).catch(() => null)))
    ).then(() => self.skipWaiting())
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(
      ks.filter((k) => (k.startsWith("audiolivros-shell-") && k !== CACHE) ||
        (k.startsWith("audiolivros-motor-") && k !== MOTOR_CACHE))
        .map((k) => caches.delete(k))
    )).then(() => self.clients.claim())
  );
});
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  if (u.origin !== self.location.origin) {
    if (!MOTOR_PERMITIDO.some((re) => re.test(u.href))) return;
    e.respondWith(
      caches.open(MOTOR_CACHE).then((c) =>
        c.match(e.request).then((guardado) => guardado ||
          fetch(e.request).then((r) => {
            if (r.ok) { /* opaque sem status já congelou erro de fonte p/ sempre */
              const copia = r.clone();
              e.waitUntil(c.put(e.request, copia).catch(() => {}));
            }
            return r;
          }))
      )
    );
    return;
  }
  const shell = SHELL.some((p) => new URL(p, self.location.href).href === u.href);
  if (e.request.mode === "navigate" || u.pathname.endsWith("/") ||
      u.pathname.endsWith("/index.html")) {
    e.respondWith(
      fetch(e.request).then((r) => {
        if (r.ok) {
          const copia = r.clone();
          e.waitUntil(caches.open(CACHE).then((x) => x.put("./index.html", copia)));
        }
        return r;
      }).catch(() => caches.match("./index.html"))
    );
  } else if (shell || u.pathname.endsWith("/js/amostras-novas.js") ||
      u.pathname.endsWith("/js/amostras-vozes.js")) {
    e.respondWith(
      caches.match(e.request).then((r) => r ||
        fetch(e.request).then((n) => {
          if (n.ok) {
            const copia = n.clone();
            e.waitUntil(caches.open(CACHE).then((x) => x.put(e.request, copia)));
          }
          return n;
        }))
    );
  }
});

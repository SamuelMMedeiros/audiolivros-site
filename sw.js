/* Audiolivros — service worker mínimo e seguro.
   Só guarda o shell same-origin. NUNCA intercepta cross-origin
   (fontes, jsDelivr, Hugging Face, Supabase) e NUNCA apaga cache
   do motor das vozes, áudio gerado, OPFS ou IndexedDB.
   A versão anterior apagou motor+fontes ao trocar motor-v1->v2:
   voz "baixada" ficou sem motor e ícone sumiu no aparelho. */
const CACHE = "audiolivros-shell-v31";
/* PNG 192/512 fora do precache: ainda não estão no repo
   (snapshot só texto) e 404 aqui derruba a instalação inteira. */
const SHELL = ["./", "./index.html", "./manifest.webmanifest", "./icon.svg",
  "./css/styles.css?v=25", "./js/icones.js?v=1", "./js/config-conta.js?v=12",
  "./js/data.js?v=22", "./js/secoes.js?v=1", "./js/importer.js?v=15",
  "./js/tts-piper.js?v=24", "./js/tts-kokoro.js?v=15", "./js/player.js?v=37",
  "./js/conta.js?v=14", "./js/drive.js?v=14", "./js/catalogo-vozes.js?v=18",
  "./js/pwa.js?v=4", "./js/app.js?v=39",
  "./js/tts-worker.js?v=22", "./js/tts-kokoro-worker.js?v=12",
  "./js/vendor/pdf.min.mjs?v=1", "./js/vendor/pdf.worker.min.mjs?v=1"];
const SHELL_URLS = new Set(SHELL.map((p) => new URL(p, self.location.href).href));

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    try {
      /* Tudo ou nada: shell parcial nunca ativa nem apaga o bom. */
      await Promise.all(SHELL.map((u) => c.add(new Request(u, { cache: "reload" }))));
    } catch (err) {
      await caches.delete(CACHE);
      throw err;
    }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    /* Allowlist estrita: só shells antigos. Motor, áudio e meta
       são intocáveis; OPFS/IndexedDB nem passam por aqui. */
    for (const k of await caches.keys()) {
      if (/^audiolivros-shell-v\d+$/.test(k) && k !== CACHE)
        await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const u = new URL(req.url);
  if (u.origin !== self.location.origin) return;
  if (req.headers.has("range")) return;
  if (req.mode === "navigate" || u.pathname.endsWith("/") ||
      u.pathname.endsWith("/index.html")) {
    e.respondWith((async () => {
      try {
        const r = await fetch(req);
        if (r.status === 200) {
          const copia = r.clone();
          e.waitUntil(caches.open(CACHE)
            .then((c) => c.put("./index.html", copia)).catch(() => {}));
        }
        return r;
      } catch (err) {
        return (await caches.match("./index.html", { cacheName: CACHE })) ||
          Response.error();
      }
    })());
    return;
  }
  if (!SHELL_URLS.has(u.href)) return;
  e.respondWith((async () => {
    try {
      const c = await caches.open(CACHE);
      return (await c.match(req)) || fetch(req);
    } catch (err) {
      return fetch(req);
    }
  })());
});

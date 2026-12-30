const CACHE="audiolivros-shell-v17";
const SHELL=["./","./index.html","./manifest.webmanifest","./icon.svg","./css/styles.css?v=18","./js/config-conta.js?v=12","./js/data.js?v=19","./js/importer.js?v=11","./js/amostras-vozes.js?v=12","./js/tts-piper.js?v=20","./js/tts-kokoro.js?v=10","./js/player.js?v=24","./js/conta.js?v=13","./js/drive.js?v=12","./js/catalogo-vozes.js?v=17","./js/pwa.js?v=1","./js/app.js?v=28","./js/tts-worker.js?v=18","./js/tts-kokoro-worker.js?v=8","./js/amostras-novas.js?v=14"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k.startsWith("audiolivros-shell-")&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener("fetch",e=>{
 const u=new URL(e.request.url);
 if(e.request.method!=="GET"||u.origin!==self.location.origin)return;
 const shell=SHELL.some(p=>new URL(p,self.location.href).href===u.href);
 if(e.request.mode==="navigate"||u.pathname.endsWith("/")||u.pathname.endsWith("/index.html")){
  e.respondWith(fetch(e.request).then(r=>{if(r.ok){const c=r.clone();e.waitUntil(caches.open(CACHE).then(x=>x.put("./index.html",c)))}return r}).catch(()=>caches.match("./index.html")));
 }else if(shell){
  e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request).then(n=>{if(n.ok){const c=n.clone();e.waitUntil(caches.open(CACHE).then(x=>x.put(e.request,c)))}return n})));
 }
});
